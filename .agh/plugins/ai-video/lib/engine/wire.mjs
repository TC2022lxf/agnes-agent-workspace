import { findVideoModel, DEFAULT_VIDEO_MODEL } from './models.mjs'

const RATIOS = new Set(['adaptive', '16:9', '4:3', '1:1', '3:4', '9:16', '21:9'])
const RESOLUTIONS = new Set(['480p', '720p', '1080p', '4k'])

export function responsesUrl(baseUrl) {
  const trimmed = String(baseUrl || '').trim().replace(/\/+$/, '')
  if (!trimmed) throw new Error('Video endpoint is not configured')
  if (trimmed.endsWith('/responses')) return trimmed
  if (trimmed.endsWith('/v1')) return `${trimmed}/responses`
  return `${trimmed}/v1/responses`
}

export function arkTasksUrl(baseUrl) {
  const origin = new URL(baseUrl).origin
  return `${origin}/api/v3/contents/generations/tasks`
}

function asString(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function imageContent(url, role) {
  const item = { type: 'image_url', image_url: { url } }
  if (role) item.role = role
  return item
}

/**
 * Normalize a generate_video / video.submit payload into the relay body.
 * Frame jobs on Seedance 2.5 lock ratio to adaptive. Fast models reject 1080p and 4k.
 */
export function buildVideoRequest(raw = {}) {
  const model = findVideoModel(asString(raw.model) || DEFAULT_VIDEO_MODEL)
  const prompt = asString(raw.prompt)
  const firstFrame = asString(raw.firstFrame ?? raw.first_frame)
  const lastFrame = asString(raw.lastFrame ?? raw.last_frame)
  const references = []
  const rawRefs = raw.referenceImages ?? raw.reference_images ?? []
  if (Array.isArray(rawRefs)) {
    for (const item of rawRefs) {
      const url = typeof item === 'string' ? item.trim() : asString(item?.url ?? item?.dataUrl)
      if (url) references.push(url)
    }
  }

  let mode = asString(raw.mode)
  if (!mode) {
    if (firstFrame || lastFrame) mode = 'frames'
    else if (references.length) mode = 'reference'
    else mode = 'text'
  }
  if (!model.modes.includes(mode)) throw new Error(`${model.label} does not support mode ${mode}`)
  if (mode === 'text' && !prompt) throw new Error('prompt is required for text-to-video')
  if (mode === 'frames' && !firstFrame) throw new Error('first frame is required')
  if (mode === 'frames' && lastFrame && !model.endFrame) throw new Error(`${model.label} does not support an end frame`)
  if (mode === 'reference' && references.length === 0) throw new Error('reference mode needs at least one image')
  if (references.length > model.maxReferenceImages) {
    throw new Error(`${model.label} accepts at most ${model.maxReferenceImages} reference images`)
  }
  if (mode === 'frames' && references.length) throw new Error('first/last frames and reference images are mutually exclusive')
  if (mode === 'reference' && (firstFrame || lastFrame)) {
    throw new Error('first/last frames and reference images are mutually exclusive')
  }

  const durationRaw = raw.duration
  let duration = model.duration.default
  if (durationRaw === -1 || durationRaw === '-1') {
    if (!model.duration.allowAuto) throw new Error(`${model.label} does not support automatic duration`)
    duration = -1
  } else if (durationRaw !== undefined && durationRaw !== null && durationRaw !== '') {
    duration = Number(durationRaw)
    if (!Number.isInteger(duration) || duration < model.duration.min || duration > model.duration.max) {
      throw new Error(`duration must be an integer from ${model.duration.min} to ${model.duration.max}, or -1`)
    }
  }

  let resolution = asString(raw.resolution) || model.defaultResolution
  if (!RESOLUTIONS.has(resolution) || !model.resolutions.includes(resolution)) {
    throw new Error(`${model.label} resolution must be ${model.resolutions.join(', ')}`)
  }

  let ratio = asString(raw.ratio || raw.aspect_ratio) || model.defaultRatio
  if (mode === 'frames' && model.frameRatio) ratio = model.frameRatio
  if (!RATIOS.has(ratio) || !model.ratios.includes(ratio)) {
    throw new Error(`${model.label} ratio must be ${model.ratios.join(', ')}`)
  }

  const generateAudio = raw.generateAudio ?? raw.generate_audio
  const audio = generateAudio === undefined ? model.defaultAudio : Boolean(generateAudio)
  if (audio && !model.audio) throw new Error(`${model.label} does not generate audio`)

  let outputFormat = asString(raw.outputFormat ?? raw.output_format) || model.defaultFormat
  if (!model.formats.includes(outputFormat)) throw new Error(`${model.label} format must be ${model.formats.join(', ')}`)

  const watermark = Boolean(raw.watermark)
  const returnLastFrame = raw.returnLastFrame ?? raw.return_last_frame
  const seed = raw.seed === undefined || raw.seed === null || raw.seed === '' ? undefined : Number(raw.seed)
  if (seed !== undefined && (!Number.isInteger(seed) || seed < 0 || seed > 2147483647)) {
    throw new Error('seed must be an integer from 0 to 2147483647')
  }

  const content = []
  if (prompt) content.push({ type: 'text', text: prompt })
  if (mode === 'frames') {
    content.push(imageContent(firstFrame, 'first_frame'))
    if (lastFrame) content.push(imageContent(lastFrame, 'last_frame'))
  } else if (mode === 'reference') {
    for (const url of references) content.push(imageContent(url, 'reference_image'))
  }

  const body = {
    model: model.id,
    duration,
    resolution,
    ratio,
    generate_audio: audio,
    output_format: outputFormat,
    watermark,
    return_last_frame: returnLastFrame === undefined ? true : Boolean(returnLastFrame),
  }
  if (seed !== undefined) body.seed = seed
  if (model.transport === 'ark') body.content = content
  else body.input = content

  return {
    model,
    mode,
    transport: model.transport,
    body,
    queryModel: model.queryModel,
  }
}

export function extractVideoResult(payload) {
  const status = typeof payload?.status === 'string' ? payload.status : ''
  const urls = []
  const visit = (value) => {
    if (!value) return
    if (typeof value === 'string') {
      if (/^https?:\/\//i.test(value.trim())) urls.push(value.trim())
      return
    }
    if (Array.isArray(value)) {
      for (const item of value) visit(item)
      return
    }
    if (typeof value === 'object') {
      for (const key of ['video_url', 'url', 'text', 'last_frame_url']) visit(value[key])
      for (const key of ['output', 'content', 'data']) visit(value[key])
    }
  }
  visit(payload?.output)
  visit(payload?.content)
  visit(payload?.data)
  const videoUrl = urls.find((url) => /\.mp4|\.mov|video|tos|volces/i.test(url)) ?? urls[0]
  const lastFrameUrl = typeof payload?.content?.last_frame_url === 'string' ? payload.content.last_frame_url : undefined
  return { status, videoUrl, lastFrameUrl, duration: payload?.duration, ratio: payload?.ratio, resolution: payload?.resolution }
}

export function isTerminalStatus(status) {
  return ['succeeded', 'completed', 'failed', 'expired', 'cancelled', 'canceled'].includes(String(status || '').toLowerCase())
}

export function isSuccessStatus(status) {
  return ['succeeded', 'completed'].includes(String(status || '').toLowerCase())
}
