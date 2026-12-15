import { createHash } from 'node:crypto'
import { basename } from 'node:path'
import { resolveVideoGenerationRuntime, sanitizeErrorMessage } from './lib/config.mjs'
import { buildVideoOutputPath, normalizeWorkspaceRelativePath } from './lib/paths.mjs'
import {
  DEFAULT_VIDEO_MODEL,
  MAX_SOURCE_IMAGE_BYTES,
  VIDEO_ASPECTS,
  VIDEO_SIZES,
  generateVideo,
  sniffImageMime,
} from './lib/wire.mjs'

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
      maxLength: 4000,
      description:
        'What the clip should do. When source_image is set, describe motion and camera only; the image is already the opening frame.',
    },
    source_image: {
      [Kind]: 'String',
      type: 'string',
      minLength: 1,
      maxLength: 4096,
      description:
        'Optional A+ or product image. Pass artifact://<sha256> from generate_image in this conversation, or a workspace-relative PNG/JPEG/WebP path. Omit for text-to-video.',
    },
    seconds: {
      [Kind]: 'Integer',
      type: 'integer',
      minimum: 4,
      maximum: 12,
      description: 'Clip length in seconds, from 4 to 12. Default 5.',
    },
    size: {
      [Kind]: 'String',
      type: 'string',
      description: 'Output tier: 720P, 1080P, 1K, or 2K. Default 720P.',
    },
    aspect_ratio: {
      [Kind]: 'String',
      type: 'string',
      description: 'One of 21:9, 16:9, 4:3, 1:1, 3:4, 9:16. Default 16:9.',
    },
    model: {
      [Kind]: 'String',
      type: 'string',
      maxLength: 256,
      description: 'Video model. Default agnes-video-2.5 on the configured relay.',
    },
    output_path: {
      [Kind]: 'String',
      type: 'string',
      minLength: 1,
      maxLength: 4096,
      description: 'Optional workspace-relative mp4 path. Default directory is generated-videos/.',
    },
  },
  required: ['prompt'],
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

function interactionSurfaceId(toolUseId) {
  return `card-${createHash('sha256')
    .update(String(toolUseId || 'video-gen'))
    .digest('hex')
    .slice(0, 48)}`
}

async function loadSourceImage(source, ctx) {
  const trimmed = String(source ?? '').trim()
  if (!trimmed) throw new Error('source_image must not be empty')
  if (/^https?:\/\//i.test(trimmed)) return { url: trimmed, source: trimmed }
  const artifactMatch = ARTIFACT_URI_RE.exec(trimmed)
  if (artifactMatch?.[1]) {
    const sha256 = artifactMatch[1].toLowerCase()
    const ref = { sha256, size: MAX_SOURCE_IMAGE_BYTES, mime: 'application/octet-stream' }
    let bytes
    try {
      bytes = await ctx.artifacts.get(ref)
    } catch {
      throw new Error(
        `Source image ${trimmed} was not found. Pass an artifact:// URI from generate_image in this conversation or a workspace-relative image path.`,
      )
    }
    if (!bytes || bytes.byteLength === 0 || bytes.byteLength > MAX_SOURCE_IMAGE_BYTES) {
      throw new Error('Source image is empty or exceeds 12 MiB')
    }
    const mimeType = sniffImageMime(bytes)
    if (!mimeType) throw new Error('Source artifact is not a PNG, JPEG, or WebP image')
    return { bytes, mimeType, source: trimmed }
  }
  const relativePath = normalizeWorkspaceRelativePath(trimmed, 'source_image')
  const st = await ctx.fs.stat(relativePath)
  if (st.kind !== 'file' || st.size <= 0 || st.size > MAX_SOURCE_IMAGE_BYTES) {
    throw new Error(`Source image must be a workspace file up to 12 MiB: ${relativePath}`)
  }
  const bytes = await ctx.fs.read(relativePath, { limit: MAX_SOURCE_IMAGE_BYTES + 1 })
  if (bytes.byteLength > MAX_SOURCE_IMAGE_BYTES) throw new Error(`Source image exceeded 12 MiB: ${relativePath}`)
  const mimeType = sniffImageMime(bytes, relativePath)
  if (!mimeType) throw new Error(`Unsupported source image format: ${relativePath}`)
  return { bytes, mimeType, source: relativePath }
}

export function createVideoGenerationPlugin(overrides = {}) {
  return {
    apply(ctx, pluginConfig = {}) {
      const disposers = []
      disposers.push(
        ctx.tools.register({
          name: 'generate_video',
          description:
            'Generate a short mp4 with agnes-video-2.5 on the configured relay. Use source_image when the clip must match an existing A+ or product image; pass the workspace path saved by generate_image (generated-images/...). The image is the opening frame and seconds defaults to 5. Omit source_image for text-to-video. The file is saved in the workspace and shown to the user — do not call present or ui_render again.',
          parameters,
          meta,
          async execute(args, tctx) {
            let resolvedApiKey
            try {
              const runtime = await resolveVideoGenerationRuntime(pluginConfig, overrides.env ?? process.env)
              resolvedApiKey = runtime.apiKey
              const prompt = String(args.prompt ?? '').trim()
              if (!prompt) throw new Error('prompt must not be empty')
              const model =
                typeof args.model === 'string' && args.model.trim() ? args.model.trim() : runtime.defaultModel
              const size = typeof args.size === 'string' && args.size.trim() ? args.size.trim() : '720P'
              const aspectRatio =
                typeof args.aspect_ratio === 'string' && args.aspect_ratio.trim() ? args.aspect_ratio.trim() : '16:9'
              if (!VIDEO_SIZES.has(size)) throw new Error('size must be 720P, 1080P, 1K, or 2K')
              if (!VIDEO_ASPECTS.has(aspectRatio)) throw new Error('aspect_ratio is not supported')
              const seconds = args.seconds ?? 5
              const image = args.source_image ? await loadSourceImage(args.source_image, tctx) : undefined
              const mode = image ? 'keyframe' : 'text'
              tctx.progress?.(
                image
                  ? `正在用 ${model} 根据图片生成 ${seconds} 秒视频…`
                  : `正在用 ${model} 生成 ${seconds} 秒视频…`,
              )
              const timeoutController = new AbortController()
              const timer = setTimeout(() => timeoutController.abort(), runtime.timeoutMs)
              const signal = tctx.signal
                ? AbortSignal.any([tctx.signal, timeoutController.signal])
                : timeoutController.signal
              let video
              try {
                video = await generateVideo({
                  baseUrl: runtime.baseUrl,
                  apiKey: runtime.apiKey,
                  model: model || DEFAULT_VIDEO_MODEL,
                  prompt,
                  mode,
                  seconds,
                  size,
                  aspectRatio,
                  image,
                  signal,
                  fetchImpl: overrides.fetchImpl ?? globalThis.fetch,
                  pollIntervalMs: runtime.pollIntervalMs,
                  timeoutMs: runtime.timeoutMs,
                  onProgress: (status, progress) => {
                    if (status === 'reference-fallback') {
                      tctx.progress?.('首帧接口不可用，改为按参考图生成…')
                      return
                    }
                    const pct = typeof progress === 'number' ? ` ${progress}%` : ''
                    tctx.progress?.(`视频任务 ${status}${pct}`)
                  },
                })
              } finally {
                clearTimeout(timer)
              }
              const now = typeof overrides.now === 'function' ? overrides.now() : new Date()
              const savedPath = buildVideoOutputPath({
                outputPath: args.output_path,
                outputDir: runtime.outputDir,
                prompt,
                now,
              })
              const name = basename(savedPath)
              await tctx.fs.write(savedPath, video.bytes)
              const ref = await tctx.artifacts.put(video.bytes, { name, mime: 'video/mp4' })
              const description = `${video.model} · ${video.seconds}s · ${video.mode}`
              const surfaceId = interactionSurfaceId(tctx.session?.toolUseId)
              try {
                const available = tctx.tools?.list?.() ?? []
                if (available.some((tool) => tool.name === 'ui_render')) {
                  await tctx.tools.invoke(
                    'ui_render',
                    {
                      surface: {
                        id: surfaceId,
                        revision: 1,
                        title: name,
                        titleKey: 'ui.deliverables',
                        placement: { inline: false, workbench: true, preferred: 'workbench' },
                        components: [{ id: 'file-0', kind: 'artifact-file', dataKey: 'file-0' }],
                        data: {
                          'file-0': { name, description, artifact: ref },
                          presentedAt: now.getTime(),
                        },
                        actions: [],
                      },
                    },
                    { signal: tctx.signal },
                  )
                }
              } catch {
                // The workspace file and artifact are already saved.
              }
              return {
                structured: {
                  schema: 'local.video-generation/1',
                  owner: 'local/video-generation',
                  laneId: tctx.session?.lane ?? 'main',
                  surfaceId,
                  model: video.model,
                  mode: video.mode,
                  seconds: video.seconds,
                  endpoint: video.endpoint,
                  taskId: video.taskId,
                  deliverables: [{ name, description, ref }],
                  video: {
                    name,
                    savedPath,
                    prompt,
                    mime: 'video/mp4',
                    size: ref.size,
                    seconds: video.seconds,
                    mode: video.mode,
                    artifactUri: `artifact://${ref.sha256}`,
                    ref,
                  },
                },
                details: {
                  model: video.model,
                  mode: video.mode,
                  seconds: video.seconds,
                },
                content: [
                  {
                    type: 'text',
                    text: [
                      `Generated a ${video.seconds}s video via ${video.model} (${video.mode}).`,
                      `Workspace file: ${savedPath}`,
                      `Reference URI: artifact://${ref.sha256}`,
                      'The video is saved and already shown to the user. Play it from the card or the deliverable preview.',
                    ].join('\n'),
                  },
                ],
              }
            } catch (error) {
              const rawMessage = error instanceof Error ? error.message : String(error)
              const safeMessage = sanitizeErrorMessage(rawMessage, resolvedApiKey)
              ctx.self?.log?.warn?.(`generate_video failed: ${safeMessage}`)
              return {
                content: [{ type: 'text', text: `generate_video failed: ${safeMessage}` }],
                isError: true,
              }
            }
          },
        }),
      )
      return () => {
        for (const dispose of disposers.reverse()) dispose?.()
      }
    },
  }
}

export const videoGenerationPlugin = createVideoGenerationPlugin()
