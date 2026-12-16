import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { downloadRemoteFile, pollVideoJob, submitVideoJob } from './lib/engine/jobs.mjs'
import { resolveVideoGenerationRuntime, sanitizeErrorMessage } from './lib/engine/config.mjs'
import { resolveInside, resolveWorkspaceRoot } from './lib/engine/paths.mjs'
import { acceptUpload, newId, publicLibrary, readLibrary, readMediaSlice, writeLibrary } from './lib/store.mjs'

const effectPolicy = {
  isDestructive: false,
  isOpenWorld: true,
  replay: 'never',
  requiresApproval: 'never',
  approvalScopes: [],
}
const localEffect = { ...effectPolicy, isOpenWorld: false }

function versionFromJob(input, submitted) {
  return {
    id: newId('ver'),
    createdAt: new Date().toISOString(),
    status: 'running',
    prompt: input.prompt || '',
    model: submitted.request.model.id,
    modelLabel: submitted.request.model.label,
    mode: submitted.request.mode,
    duration: submitted.request.body.duration,
    resolution: submitted.request.body.resolution,
    ratio: submitted.request.body.ratio,
    generateAudio: submitted.request.body.generate_audio,
    outputFormat: submitted.request.body.output_format,
    watermark: submitted.request.body.watermark,
    seed: submitted.request.body.seed ?? null,
    taskId: submitted.taskId,
    transport: submitted.request.transport,
    queryModel: submitted.request.queryModel,
    references: (input.references || []).map((item) => ({ name: item.name, role: item.role, path: item.path })),
    path: null,
    posterPath: null,
    lastFramePath: null,
    bytes: 0,
    error: null,
  }
}

async function submitIntoLibrary(root, input, runtime, signal) {
  const library = await readLibrary(root)
  if (input.draft) library.draft = { ...library.draft, ...input.draft, references: input.references || library.draft.references }
  const count = Math.max(1, Math.min(4, Number(input.count) || 1))
  const created = []
  for (let n = 0; n < count; n += 1) {
    const referenceImages = (input.references || []).filter((item) => item.role === 'reference').map((item) => item.path)
    const firstFrame = input.references?.find((item) => item.role === 'first_frame')?.path
    const lastFrame = input.references?.find((item) => item.role === 'last_frame')?.path
    let mode = input.mode
    if (mode === 'reference' && referenceImages.length === 0) mode = firstFrame ? 'frames' : 'text'
    if (mode === 'frames' && !firstFrame) mode = referenceImages.length ? 'reference' : 'text'
    const submitted = await submitVideoJob(
      {
        prompt: input.prompt,
        model: input.model,
        mode,
        duration: input.duration,
        resolution: input.resolution,
        ratio: input.ratio,
        generateAudio: input.generateAudio,
        outputFormat: input.outputFormat,
        watermark: input.watermark,
        returnLastFrame: input.returnLastFrame,
        seed: input.seed === '' || input.seed === undefined ? undefined : Number(input.seed),
        firstFrame,
        lastFrame,
        referenceImages,
      },
      runtime,
      { signal },
    )
    const version = versionFromJob(input, submitted)
    let asset = input.assetId ? library.assets.find((item) => item.id === input.assetId) : null
    if (!asset || n > 0) {
      asset = {
        id: newId('asset'),
        name: (input.prompt || '未命名视频').trim().slice(0, 42) || '未命名视频',
        createdAt: version.createdAt,
        favorite: false,
        trashed: false,
        currentVersionId: version.id,
        versions: [],
      }
      library.assets.unshift(asset)
    }
    asset.versions.push(version)
    asset.currentVersionId = version.id
    created.push({ assetId: asset.id, versionId: version.id, taskId: version.taskId, transport: version.transport, queryModel: version.queryModel })
  }
  await writeLibrary(root, library)
  return { ...publicLibrary(library), jobs: created }
}

async function pollIntoLibrary(root, input, runtime, signal) {
  const library = await readLibrary(root)
  let version
  let asset
  for (const item of library.assets) {
    version = item.versions.find((row) => row.taskId === input.taskId)
    if (version) {
      asset = item
      break
    }
  }
  if (!version) throw new Error('video task was not found')
  if (version.status === 'succeeded' || version.status === 'failed') return publicLibrary(library)
  const polled = await pollVideoJob(
    { taskId: version.taskId, transport: version.transport, queryModel: version.queryModel },
    runtime,
    { signal },
  )
  if (!polled.done) {
    version.status = 'running'
    await writeLibrary(root, library)
    return publicLibrary(library)
  }
  if (!polled.ok || !polled.videoUrl) {
    version.status = 'failed'
    version.error = polled.status || 'failed'
    await writeLibrary(root, library)
    return publicLibrary(library)
  }
  const ext = version.outputFormat === 'mov' ? 'mov' : 'mp4'
  const relativePath = `generated-videos/${version.taskId}.${ext}`
  const bytes = await downloadRemoteFile(polled.videoUrl, join(root, relativePath), { signal })
  version.path = relativePath
  version.bytes = bytes.length
  version.status = 'succeeded'
  if (typeof polled.duration === 'number') version.duration = polled.duration
  if (polled.resolution) version.resolution = polled.resolution
  if (polled.ratio) version.ratio = polled.ratio
  if (polled.lastFrameUrl) {
    const framePath = `generated-videos/${version.taskId}-last.jpg`
    await downloadRemoteFile(polled.lastFrameUrl, join(root, framePath), { signal })
    version.lastFramePath = framePath
  }
  asset.currentVersionId = version.id
  await writeLibrary(root, library)
  return publicLibrary(library)
}

async function attachFrames(root, input) {
  const library = await readLibrary(root)
  let version
  for (const asset of library.assets) {
    version = asset.versions.find((item) => item.id === input.versionId)
    if (version) break
  }
  if (!version) throw new Error('video version was not found')
  const imagePath = async (value) => {
    const relativePath = String(value || '')
    if (!/\.(jpe?g|png|webp)$/i.test(relativePath)) throw new Error('frame must be an image')
    await stat(resolveInside(root, relativePath))
    return relativePath
  }
  if (input.posterPath) version.posterPath = await imagePath(input.posterPath)
  if (input.lastFramePath && !version.lastFramePath) version.lastFramePath = await imagePath(input.lastFramePath)
  await writeLibrary(root, library)
  return publicLibrary(library)
}

export function createAiVideoPlugin() {
  return {
    apply(ctx) {
      if (!ctx.services?.register) return () => {}
      const rootOf = (sctx) => resolveWorkspaceRoot(sctx)
      const disposers = []
      disposers.push(
        ctx.services.register({
          name: 'aivideo.library',
          kind: 'query',
          scope: 'profile',
          inputSchema: { type: 'object', additionalProperties: false, properties: {} },
          outputSchema: {},
          timeoutMs: 10000,
          maxResultBytes: 1048576,
          async handler(_input, sctx) {
            return publicLibrary(await readLibrary(rootOf(sctx)))
          },
        }),
      )
      disposers.push(
        ctx.services.register({
          name: 'aivideo.media',
          kind: 'query',
          scope: 'profile',
          inputSchema: {
            type: 'object',
            additionalProperties: false,
            required: ['path'],
            properties: {
              path: { type: 'string' },
              offset: { type: 'integer' },
            },
          },
          outputSchema: {},
          timeoutMs: 15000,
          maxResultBytes: 65536,
          async handler(input, sctx) {
            return readMediaSlice(rootOf(sctx), input.path, input.offset || 0, 36000)
          },
        }),
      )
      disposers.push(
        ctx.services.register({
          name: 'aivideo.upload',
          kind: 'effect',
          scope: 'profile',
          inputSchema: {
            type: 'object',
            additionalProperties: false,
            required: ['uploadId', 'index', 'count', 'data'],
            properties: {
              uploadId: { type: 'string' },
              index: { type: 'integer' },
              count: { type: 'integer' },
              name: { type: 'string' },
              mime: { type: 'string' },
              data: { type: 'string' },
            },
          },
          outputSchema: {},
          timeoutMs: 20000,
          maxResultBytes: 65536,
          effectPolicy: localEffect,
          async handler(input, sctx) {
            return acceptUpload(rootOf(sctx), input)
          },
        }),
      )
      disposers.push(
        ctx.services.register({
          name: 'aivideo.submit',
          kind: 'effect',
          scope: 'profile',
          inputSchema: {
            type: 'object',
            additionalProperties: false,
            properties: {
              prompt: { type: 'string' },
              model: { type: 'string' },
              mode: { type: 'string' },
              duration: { type: 'integer' },
              resolution: { type: 'string' },
              ratio: { type: 'string' },
              generateAudio: { type: 'boolean' },
              outputFormat: { type: 'string' },
              watermark: { type: 'boolean' },
              returnLastFrame: { type: 'boolean' },
              seed: { type: 'string' },
              count: { type: 'integer' },
              assetId: { type: 'string' },
              references: { type: 'array' },
              draft: { type: 'object' },
            },
          },
          outputSchema: {},
          timeoutMs: 30000,
          maxResultBytes: 1048576,
          effectPolicy,
          async handler(input, sctx) {
            try {
              const runtime = await resolveVideoGenerationRuntime()
              return await submitIntoLibrary(rootOf(sctx), input, runtime, sctx.signal)
            } catch (error) {
              const runtime = await resolveVideoGenerationRuntime().catch(() => null)
              throw new Error(sanitizeErrorMessage(error instanceof Error ? error.message : String(error), runtime?.apiKey))
            }
          },
        }),
      )
      disposers.push(
        ctx.services.register({
          name: 'aivideo.poll',
          kind: 'effect',
          scope: 'profile',
          inputSchema: {
            type: 'object',
            additionalProperties: false,
            required: ['taskId'],
            properties: { taskId: { type: 'string' } },
          },
          outputSchema: {},
          timeoutMs: 30000,
          maxResultBytes: 1048576,
          effectPolicy,
          async handler(input, sctx) {
            const runtime = await resolveVideoGenerationRuntime()
            return pollIntoLibrary(rootOf(sctx), input, runtime, sctx.signal)
          },
        }),
      )
      disposers.push(
        ctx.services.register({
          name: 'aivideo.frames',
          kind: 'effect',
          scope: 'profile',
          inputSchema: {
            type: 'object',
            additionalProperties: false,
            required: ['versionId'],
            properties: {
              versionId: { type: 'string' },
              posterPath: { type: 'string' },
              lastFramePath: { type: 'string' },
            },
          },
          outputSchema: {},
          timeoutMs: 15000,
          maxResultBytes: 1048576,
          effectPolicy: localEffect,
          async handler(input, sctx) {
            return attachFrames(rootOf(sctx), input)
          },
        }),
      )
      disposers.push(
        ctx.services.register({
          name: 'aivideo.update',
          kind: 'effect',
          scope: 'profile',
          inputSchema: {
            type: 'object',
            additionalProperties: false,
            properties: {
              projectName: { type: 'string' },
              draft: { type: 'object' },
              assetId: { type: 'string' },
              name: { type: 'string' },
              favorite: { type: 'boolean' },
              trashed: { type: 'boolean' },
              currentVersionId: { type: 'string' },
            },
          },
          outputSchema: {},
          timeoutMs: 15000,
          maxResultBytes: 1048576,
          effectPolicy: localEffect,
          async handler(input, sctx) {
            const root = rootOf(sctx)
            const library = await readLibrary(root)
            if (input.projectName) library.project.name = String(input.projectName).trim().slice(0, 80) || library.project.name
            if (input.draft) library.draft = { ...library.draft, ...input.draft }
            const asset = input.assetId ? library.assets.find((item) => item.id === input.assetId) : null
            if (asset) {
              if (typeof input.name === 'string' && input.name.trim()) asset.name = input.name.trim().slice(0, 80)
              if (typeof input.favorite === 'boolean') asset.favorite = input.favorite
              if (typeof input.trashed === 'boolean') asset.trashed = input.trashed
              if (input.currentVersionId && asset.versions.some((item) => item.id === input.currentVersionId)) {
                asset.currentVersionId = input.currentVersionId
              }
            }
            await writeLibrary(root, library)
            return publicLibrary(library)
          },
        }),
      )
      return () => {
        for (const dispose of disposers) dispose?.()
      }
    },
  }
}

export const aiVideoPlugin = createAiVideoPlugin()
export const main = aiVideoPlugin
