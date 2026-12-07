import { createHash } from 'node:crypto'
import { basename } from 'node:path'
import { resolveImageGenerationRuntime, sanitizeErrorMessage } from './lib/config.mjs'
import { buildOutputRelativePath, normalizeWorkspaceRelativePath } from './lib/paths.mjs'
import { generateImagesForPrompt, MAX_REFERENCE_IMAGE_BYTES, sniffImageMime } from './lib/wire.mjs'

const Kind = Symbol.for('TypeBox.Kind')
const ARTIFACT_URI_RE = /^artifact:\/\/([0-9a-f]{64})$/i

const parameters = {
  [Kind]: 'Object',
  type: 'object',
  properties: {
    prompt: {
      [Kind]: 'String',
      type: 'string',
      minLength: 1,
      maxLength: 8192,
      description:
        'Detailed description of the image to generate, or editing instructions when reference_images are provided. Omit only when using prompts for multi-prompt batch generation.',
    },
    prompts: {
      [Kind]: 'Array',
      type: 'array',
      minItems: 1,
      maxItems: 4,
      items: {
        [Kind]: 'String',
        type: 'string',
        minLength: 1,
        maxLength: 8192,
      },
      description:
        'Batch generation with 1 to 4 distinct prompts (e.g. multiple e-commerce angles or scenes in one call). Do not combine with count > 1.',
    },
    reference_images: {
      [Kind]: 'Array',
      type: 'array',
      minItems: 1,
      maxItems: 4,
      items: {
        [Kind]: 'String',
        type: 'string',
        minLength: 1,
        maxLength: 4096,
      },
      description:
        'Optional 1 to 4 reference images for image-to-image editing or style/product consistency. Each entry may be an artifact://<sha256> URI from an earlier generation in this conversation or a workspace-relative image path (PNG, JPEG, or WebP, max 10 MiB each).',
    },
    count: {
      [Kind]: 'Integer',
      type: 'integer',
      minimum: 1,
      maximum: 4,
      description:
        'Number of image variations to generate for a single prompt (1 to 4, default 1). Cannot be greater than 1 when prompts array is provided.',
    },
    aspect_ratio: {
      [Kind]: 'String',
      type: 'string',
      maxLength: 32,
      description: 'Optional aspect ratio such as "1:1", "16:9", "9:16", "4:3", or "3:4".',
    },
    size: {
      [Kind]: 'String',
      type: 'string',
      maxLength: 32,
      description: 'Optional explicit pixel dimensions such as "1024x1024", "1536x1024", or "1024x1536".',
    },
    quality: {
      [Kind]: 'String',
      type: 'string',
      maxLength: 32,
      description: 'Optional quality hint supported by the upstream model (e.g. "standard", "hd", "high").',
    },
    seed: {
      [Kind]: 'Integer',
      type: 'integer',
      description:
        'Optional integer random seed for reproducible output when supported by the upstream model.',
    },
    model: {
      [Kind]: 'String',
      type: 'string',
      maxLength: 256,
      description:
        'Optional image model override (defaults to configured model, e.g. gemini-nano-banana-2.1).',
    },
    response_mode: {
      [Kind]: 'Union',
      anyOf: [
        { [Kind]: 'Literal', const: 'image_only', type: 'string' },
        { [Kind]: 'Literal', const: 'with_text', type: 'string' },
      ],
      description:
        'Explicitly classify the user request before generating: set "image_only" ONLY when the user purely asks to generate, restyle, or edit images with no extra text question; set "with_text" whenever the user also asks for description, analysis, comparison, review, or multi-step explanation (default: "with_text").',
    },
    output_path: {
      [Kind]: 'String',
      type: 'string',
      minLength: 1,
      maxLength: 4096,
      description:
        'Optional workspace-relative file path to save the generated image (e.g. "generated-images/hero.png"). For batches, "-1", "-2", etc. are appended automatically.',
    },
    output_dir: {
      [Kind]: 'String',
      type: 'string',
      minLength: 1,
      maxLength: 256,
      description:
        'Optional workspace-relative output directory when output_path is omitted (defaults to "generated-images").',
    },
  },
  additionalProperties: false,
}

const meta = {
  isReadOnly: false,
  isDestructive: false,
  isConcurrencySafe: true,
  isOpenWorld: true,
  replay: 'never',
  costHint: {},
  deferLoading: false,
  requiresApproval: 'never',
}

export function createGeneratedImagesProjection(extId = 'plugin/image-generation') {
  const eventType = `x/${extId}/generated`
  return {
    name: 'generated',
    inputEventTypes: [eventType],
    maxStateBytes: 245_760,
    stateVersion: 1,
    stateSchema: {
      type: 'object',
      required: ['refs'],
      properties: {
        refs: { type: 'object', additionalProperties: { type: 'object' } },
      },
      additionalProperties: false,
    },
    init: () => ({ refs: {} }),
    apply(state, event) {
      if (!event || typeof event.type !== 'string' || !event.type.endsWith('/generated')) {
        return state
      }
      const data = event.data
      if (!data || !Array.isArray(data.refs)) return state
      const refs = { ...(state?.refs ?? {}) }
      for (const ref of data.refs) {
        if (ref && typeof ref.sha256 === 'string') {
          refs[ref.sha256.toLowerCase()] = ref
        }
      }
      const keys = Object.keys(refs)
      while (keys.length > 1 && new TextEncoder().encode(JSON.stringify({ refs })).length > 220_000) {
        const oldest = keys.shift()
        if (oldest) delete refs[oldest]
      }
      return { refs }
    },
  }
}

export const generatedImagesProjection = createGeneratedImagesProjection()

function interactionSurfaceId(toolUseId) {
  return `card-${createHash('sha256')
    .update(String(toolUseId || 'image-gen'))
    .digest('hex')
    .slice(0, 48)}`
}

function summarizePrompt(prompt, model) {
  const oneLine = String(prompt ?? '')
    .replace(/\s+/g, ' ')
    .trim()
  const clipped = oneLine.length > 120 ? `${oneLine.slice(0, 120)}…` : oneLine
  return `${model} · ${clipped}`
}

async function loadReferenceImage(source, ctx, refCache) {
  const trimmed = String(source ?? '').trim()
  if (!trimmed) {
    throw new Error('Reference image source must not be empty.')
  }

  const artifactMatch = ARTIFACT_URI_RE.exec(trimmed)
  if (artifactMatch?.[1]) {
    const sha256 = artifactMatch[1].toLowerCase()
    let ref = refCache.get(sha256)
    if (!ref && ctx.projections?.readOwn) {
      try {
        const snap = await ctx.projections.readOwn('generated')
        if (snap?.status === 'available' && snap.value?.refs) {
          ref = snap.value.refs[sha256]
        }
      } catch {
        // Fall through to missing ref error below.
      }
    }
    if (!ref) {
      throw new Error(
        `Reference artifact ${trimmed} was not found in this session. Pass an artifact://<sha256> URI from an image generated in this conversation or a workspace-relative image path.`,
      )
    }
    const bytes = await ctx.artifacts.get(ref)
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_REFERENCE_IMAGE_BYTES) {
      throw new Error(`Reference artifact ${trimmed} is empty or exceeds the 10 MiB limit.`)
    }
    const mimeType =
      sniffImageMime(bytes) ??
      (ref.mime === 'image/png' || ref.mime === 'image/jpeg' || ref.mime === 'image/webp'
        ? ref.mime
        : undefined)
    if (!mimeType) {
      throw new Error(`Reference artifact ${trimmed} is not a supported PNG, JPEG, or WebP image.`)
    }
    return { bytes, mimeType, source: trimmed }
  }

  const relativePath = normalizeWorkspaceRelativePath(trimmed, 'reference_images[]')
  const st = await ctx.fs.stat(relativePath)
  if (st.kind !== 'file' || st.size <= 0 || st.size > MAX_REFERENCE_IMAGE_BYTES) {
    throw new Error(`Reference image must be a regular workspace file up to 10 MiB: ${relativePath}`)
  }
  const bytes = await ctx.fs.read(relativePath, { limit: MAX_REFERENCE_IMAGE_BYTES + 1 })
  if (bytes.byteLength > MAX_REFERENCE_IMAGE_BYTES) {
    throw new Error(`Reference image exceeded 10 MiB: ${relativePath}`)
  }
  const mimeType = sniffImageMime(bytes, relativePath)
  if (!mimeType) {
    throw new Error(`Unsupported reference image format (expected PNG, JPEG, or WebP): ${relativePath}`)
  }
  return { bytes, mimeType, source: relativePath }
}

function normalizeGenerationPlan(args, maxImagesPerCall) {
  const hasPrompt = typeof args.prompt === 'string' && args.prompt.trim().length > 0
  const hasPrompts = Array.isArray(args.prompts) && args.prompts.length > 0
  const count = args.count ?? 1

  if (!hasPrompt && !hasPrompts) {
    throw new Error('Provide either "prompt" (single/multi-variation) or "prompts" (batch prompts array).')
  }
  if (hasPrompt && hasPrompts) {
    throw new Error('Provide either "prompt" or "prompts", not both in the same call.')
  }
  if (hasPrompts && count > 1) {
    throw new Error('Do not set count > 1 when using "prompts"; each entry in prompts generates one image.')
  }

  if (hasPrompts) {
    const cleaned = args.prompts.map((item) => String(item).trim()).filter(Boolean)
    if (cleaned.length === 0) {
      throw new Error('"prompts" must contain at least one non-empty prompt.')
    }
    if (cleaned.length > maxImagesPerCall) {
      throw new Error(`Requested ${cleaned.length} images, exceeding maxImagesPerCall (${maxImagesPerCall}).`)
    }
    return {
      tasks: cleaned.map((text) => ({ prompt: text, count: 1 })),
      totalImages: cleaned.length,
    }
  }

  if (count < 1 || count > maxImagesPerCall) {
    throw new Error(`Requested count (${count}) must be between 1 and ${maxImagesPerCall}.`)
  }
  return {
    tasks: [{ prompt: args.prompt.trim(), count }],
    totalImages: count,
  }
}

export function createImageGenerationPlugin(overrides = {}) {
  return {
    apply(ctx, pluginConfig = {}) {
      const refCache = new Map()
      const disposers = []

      if (ctx.projections?.register) {
        const extId =
          typeof ctx.self?.extId === 'string' && ctx.self.extId.trim()
            ? ctx.self.extId.trim()
            : 'plugin/image-generation'
        disposers.push(ctx.projections.register(createGeneratedImagesProjection(extId)))
      }

      disposers.push(
        ctx.tools.register({
          name: 'generate_image',
          description:
            'Generate or edit images using the configured image generation model (default: gemini-nano-banana-2.1). Supports three workflows: (1) text-to-image with `prompt`, (2) image-to-image / reference editing by passing 1-4 `reference_images` (artifact://<sha256> URIs from earlier turns or workspace-relative file paths), and (3) batch multi-image generation using either `count` (2-4 variations of one prompt) or `prompts` (2-4 distinct prompts in one batch). Priority rules: always fulfill all of the user\'s text requests first (description, analysis, comparison, review, or multi-step explanation); set `response_mode: "image_only"` ONLY when the user purely wants image generation, restyling, or editing with no additional text task. Every generated image is automatically saved inside the workspace (`generated-images/` by default), displayed inline directly in the conversation stream, and collected in the Deliverables workbench — do NOT call `present` or `ui_render` again, do NOT proactively call extra image-reading tools to inspect results unless the user explicitly asks for visual review/QA, and do NOT recite technical metadata (byte size, endpoint, or full prompt). When `response_mode` is `"image_only"`, finish immediately with a minimal one-sentence confirmation.',
          parameters,
          meta,
          async execute(args, tctx) {
            let resolvedApiKey
            try {
              const runtime = await resolveImageGenerationRuntime(pluginConfig, overrides.env ?? process.env)
              resolvedApiKey = runtime.apiKey
              const model =
                typeof args.model === 'string' && args.model.trim() ? args.model.trim() : runtime.defaultModel
              const responseMode = args.response_mode === 'image_only' ? 'image_only' : 'with_text'
              const plan = normalizeGenerationPlan(args, runtime.maxImagesPerCall)

              const referenceImages = []
              for (const source of args.reference_images ?? []) {
                referenceImages.push(await loadReferenceImage(source, tctx, refCache))
              }

              const mode =
                referenceImages.length > 0
                  ? plan.totalImages > 1
                    ? 'image-to-image-batch'
                    : 'image-to-image'
                  : plan.totalImages > 1
                    ? 'batch'
                    : 'text-to-image'

              const modeLabel =
                mode === 'image-to-image'
                  ? '图生图'
                  : mode === 'image-to-image-batch'
                    ? '图生图批量'
                    : mode === 'batch'
                      ? '批量生图'
                      : '文生图'

              tctx.progress?.(`正在调用 ${model}（${modeLabel}，计划生成 ${plan.totalImages} 张）…`)

              const timeoutController = new AbortController()
              const timer = setTimeout(() => timeoutController.abort(), runtime.timeoutMs)
              const combinedSignal = tctx.signal
                ? AbortSignal.any([tctx.signal, timeoutController.signal])
                : timeoutController.signal

              const generatedOutputs = []
              let endpointUsed = ''
              try {
                let completedCount = 0
                for (const task of plan.tasks) {
                  const res = await generateImagesForPrompt({
                    baseUrl: runtime.baseUrl,
                    apiKey: runtime.apiKey,
                    model,
                    prompt: task.prompt,
                    referenceImages,
                    count: task.count,
                    aspectRatio: args.aspect_ratio,
                    size: args.size,
                    quality: args.quality,
                    seed: args.seed,
                    signal: combinedSignal,
                    fetchImpl: overrides.fetchImpl ?? globalThis.fetch,
                  })
                  endpointUsed = res.endpoint
                  for (const item of res.images) {
                    generatedOutputs.push(item)
                    completedCount += 1
                    tctx.progress?.(`已生成 ${completedCount}/${plan.totalImages} 张图片…`)
                  }
                }
              } finally {
                clearTimeout(timer)
              }

              if (generatedOutputs.length === 0) {
                return {
                  content: [{ type: 'text', text: 'generate_image failed: provider returned no images.' }],
                  isError: true,
                }
              }

              const now = typeof overrides.now === 'function' ? overrides.now() : new Date()
              const savedItems = []

              for (let i = 0; i < generatedOutputs.length; i += 1) {
                const item = generatedOutputs[i]
                const savedPath = buildOutputRelativePath({
                  outputPath: args.output_path,
                  outputDir: args.output_dir ?? runtime.outputDir,
                  prompt: item.prompt,
                  mimeType: item.mimeType,
                  index: i,
                  total: generatedOutputs.length,
                  now,
                })
                const name = basename(savedPath)
                await tctx.fs.write(savedPath, item.bytes)
                const ref = await tctx.artifacts.put(item.bytes, { name, mime: item.mimeType })
                refCache.set(ref.sha256.toLowerCase(), ref)

                savedItems.push({
                  index: i + 1,
                  name,
                  savedPath,
                  prompt: item.prompt,
                  description: summarizePrompt(item.prompt, model),
                  ...(item.revisedPrompt ? { revisedPrompt: item.revisedPrompt } : {}),
                  mime: ref.mime,
                  size: ref.size,
                  ref,
                })
              }

              if (ctx.eventLog?.append) {
                try {
                  await ctx.eventLog.append('generated', { refs: savedItems.map((item) => item.ref) })
                } catch {
                  // In-memory refCache remains available for the active session.
                }
              }

              const surfaceId = interactionSurfaceId(tctx.session?.toolUseId)
              try {
                const availableTools = tctx.tools?.list?.() ?? []
                if (availableTools.some((tool) => tool.name === 'ui_render')) {
                  await tctx.tools.invoke(
                    'ui_render',
                    {
                      surface: {
                        id: surfaceId,
                        revision: 1,
                        title: `Generated images (${savedItems.length})`,
                        titleKey: 'ui.deliverables',
                        placement: { inline: false, workbench: true, preferred: 'workbench' },
                        components: savedItems.map((_, index) => ({
                          id: `file-${index}`,
                          kind: 'artifact-file',
                          dataKey: `file-${index}`,
                        })),
                        data: {
                          ...Object.fromEntries(
                            savedItems.map((item, index) => [
                              `file-${index}`,
                              { name: item.name, description: item.description, artifact: item.ref },
                            ]),
                          ),
                          presentedAt: now.getTime(),
                        },
                        actions: [],
                      },
                    },
                    { signal: tctx.signal },
                  )
                }
              } catch {
                // Workspace files and session artifacts are already persisted; optional UI surface must not abort success.
              }

              const deliverables = savedItems.map(({ name, description, ref }) => ({
                name,
                description,
                ref,
              }))
              const imageRecords = savedItems.map(
                ({ index, name, savedPath, prompt, revisedPrompt, mime, size, ref }) => ({
                  index,
                  name,
                  savedPath,
                  prompt,
                  ...(revisedPrompt ? { revisedPrompt } : {}),
                  mime,
                  size,
                  artifactUri: `artifact://${ref.sha256}`,
                  ref,
                }),
              )

              const summaryLines = [
                `Generated ${savedItems.length} image(s) via ${model} (${mode}).`,
                ...savedItems.map((item) => {
                  const parts = [
                    `${item.index}. "${item.name}"`,
                    `   - Workspace file: ${item.savedPath}`,
                    `   - Reference URI: artifact://${item.ref.sha256}`,
                  ]
                  if (item.revisedPrompt && responseMode !== 'image_only')
                    parts.push(`   - Model notes: ${item.revisedPrompt}`)
                  return parts.join('\n')
                }),
                'Images are saved in the workspace and already displayed to the user (no need to call present or ui_render).',
              ]

              return {
                structured: {
                  schema: 'agnes-examples.image-generation/1',
                  owner: 'agnes-examples/image-generation',
                  laneId: tctx.session?.lane ?? 'main',
                  surfaceId,
                  model,
                  mode,
                  responseMode,
                  endpoint: endpointUsed,
                  referenceSources: referenceImages.map((ref) => ref.source),
                  deliverables,
                  images: imageRecords,
                },
                details: {
                  model,
                  mode,
                  responseMode,
                  deliverables,
                  images: imageRecords,
                },
                content: [{ type: 'text', text: summaryLines.join('\n') }],
              }
            } catch (error) {
              const rawMessage = error instanceof Error ? error.message : String(error)
              const safeMessage = sanitizeErrorMessage(rawMessage, resolvedApiKey)
              ctx.self?.log?.warn?.(`generate_image failed: ${safeMessage}`)
              return {
                content: [{ type: 'text', text: `generate_image failed: ${safeMessage}` }],
                isError: true,
              }
            }
          },
        }),
      )

      if (ctx.hooks?.register) {
        disposers.push(
          ctx.hooks.register('session_start', () => {
            ctx.self?.log?.info?.('generate_image plugin is active for this session')
          }),
        )
      }

      return () => {
        for (const dispose of disposers) {
          if (typeof dispose === 'function') dispose()
        }
      }
    },
  }
}

export const imageGenerationPlugin = createImageGenerationPlugin()
