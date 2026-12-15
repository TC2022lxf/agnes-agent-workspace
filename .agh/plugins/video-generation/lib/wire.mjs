export const DEFAULT_VIDEO_MODEL = 'agnes-video-2.5'
export const VIDEO_SIZES = new Set(['720P', '1080P', '1K', '2K'])
export const VIDEO_ASPECTS = new Set(['21:9', '16:9', '4:3', '1:1', '3:4', '9:16'])
export const VIDEO_MODES = new Set(['text', 'keyframe', 'reference'])
export const MAX_SOURCE_IMAGE_BYTES = 12 * 1024 * 1024
export const MAX_VIDEO_BYTES = 80 * 1024 * 1024

const IMAGE_EXT_MIMES = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
}

export function sniffImageMime(bytes, fallbackPath = '') {
  if (
    bytes.byteLength >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return 'image/png'
  }
  if (bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp'
  }
  const ext = String(fallbackPath).toLowerCase().match(/\.[a-z0-9]+$/)?.[0]
  return IMAGE_EXT_MIMES[ext]
}

export function isMp4Bytes(bytes) {
  return bytes.byteLength >= 12 && bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70
}

export function normalizeBaseUrl(baseUrl) {
  const url = new URL(String(baseUrl).trim())
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('Video generation base URL must be http or https')
  }
  url.hash = ''
  url.search = ''
  if (url.pathname.endsWith('/')) url.pathname = url.pathname.slice(0, -1)
  return url
}

export function videosCollectionUrl(baseUrl) {
  const url = normalizeBaseUrl(baseUrl)
  const path = url.pathname.endsWith('/videos') ? url.pathname : `${url.pathname}/videos`
  url.pathname = path
  return url
}

export function responsesUrl(baseUrl) {
  const url = normalizeBaseUrl(baseUrl)
  const path = url.pathname.replace(/\/videos\/?$/, '').replace(/\/$/, '')
  url.pathname = path.endsWith('/v1') ? `${path}/responses` : `${path}/v1/responses`
  return url
}

export function clampSeconds(value) {
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isInteger(n) || n < 4 || n > 12) {
    throw new Error('seconds must be an integer from 4 to 12')
  }
  return String(n)
}

export function imageDataUri(image) {
  const mime = image?.mimeType
  if (mime !== 'image/png' && mime !== 'image/jpeg' && mime !== 'image/webp') {
    throw new Error('Source image must be PNG, JPEG, or WebP')
  }
  if (!image.bytes || image.bytes.byteLength === 0 || image.bytes.byteLength > MAX_SOURCE_IMAGE_BYTES) {
    throw new Error('Source image is empty or exceeds 12 MiB')
  }
  return `data:${mime};base64,${Buffer.from(image.bytes).toString('base64')}`
}

export function buildVideoRequest({
  model = DEFAULT_VIDEO_MODEL,
  prompt,
  mode,
  seconds = '5',
  size = '720P',
  aspectRatio = '16:9',
  seed,
  imageData,
}) {
  const text = String(prompt ?? '').trim()
  if (!text) throw new Error('prompt must not be empty')
  if (!VIDEO_MODES.has(mode)) throw new Error('mode must be text, keyframe, or reference')
  if (!VIDEO_SIZES.has(size)) throw new Error('size must be 720P, 1080P, 1K, or 2K')
  if (!VIDEO_ASPECTS.has(aspectRatio)) throw new Error('aspect_ratio is not supported')
  const secondsText = clampSeconds(seconds)
  const body = {
    model: String(model || DEFAULT_VIDEO_MODEL).trim() || DEFAULT_VIDEO_MODEL,
    prompt: mode === 'reference' && !/<Picture\s+1>/i.test(text) ? `<Picture 1> ${text}` : text,
    mode,
    seconds: secondsText,
    size,
  }
  if (mode !== 'keyframe') body.aspect_ratio = aspectRatio
  if (seed !== undefined) body.seed = seed
  if (mode === 'text') return body
  if (!imageData) throw new Error(`${mode} mode requires a source image`)
  if (mode === 'keyframe') body.first_frame = imageData
  else body.images = [imageData]
  return body
}

export function shouldFallbackFromKeyframe(error) {
  const status = error?.status
  if (status !== 400 && status !== 404 && status !== 415 && status !== 422) return false
  const msg = String(error?.message ?? '').toLowerCase()
  return msg.includes('first_frame') || msg.includes('public') || msg.includes('url') || msg.includes('data uri') || msg.includes('data:')
}

async function readError(response) {
  let detail = ''
  try {
    const text = (await response.text()).slice(0, 4000)
    try {
      const json = JSON.parse(text)
      detail = json?.error?.message || json?.message || text
    } catch {
      detail = text
    }
  } catch {
    detail = ''
  }
  const error = new Error(`videos request failed (HTTP ${response.status})${detail.trim() ? `: ${detail.trim().slice(0, 400)}` : ''}`)
  error.status = response.status
  return error
}

export function taskIdFrom(result) {
  const id = typeof result?.id === 'string' ? result.id : result?.task_id
  if (typeof id !== 'string' || !id.startsWith('task_') || id.length < 6) return undefined
  return id
}

export function videoUrlFrom(result) {
  if (!result || typeof result !== 'object') return undefined
  if (typeof result.url === 'string' && result.url.trim()) return result.url.trim()
  const nested = result.output?.url ?? result.video?.url ?? result.data?.url
  return typeof nested === 'string' && nested.trim() ? nested.trim() : undefined
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Video generation aborted'))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(new Error('Video generation aborted'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export async function publishRelayImage({ baseUrl, apiKey, image, signal, fetchImpl = globalThis.fetch }) {
  const input = Buffer.from(image.bytes).toString('base64')
  const url = responsesUrl(baseUrl)
  let lastError
  for (const model of ['pixverse-picture', 'paiwo-picture']) {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({ model, input }),
      signal,
    })
    if (!response.ok) {
      lastError = await readError(response)
      continue
    }
    const parsed = await response.json()
    const hosted = parsed?.Resp?.img_url ?? parsed?.img_url ?? parsed?.url
    if (typeof hosted === 'string' && /^https?:\/\//i.test(hosted)) return hosted
    lastError = new Error(`Image upload via ${model} did not return a URL`)
  }
  throw lastError ?? new Error('Image upload failed')
}

function frameReference(image) {
  if (typeof image?.url === 'string' && /^https?:\/\//i.test(image.url)) return image.url
  if (image?.bytes) return imageDataUri(image)
  return undefined
}

async function submitVideo(url, apiKey, body, signal, fetchImpl) {
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json',
      authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(body),
    signal,
  })
  if (!response.ok) throw await readError(response)
  const parsed = await response.json()
  const taskId = taskIdFrom(parsed)
  if (!taskId) throw new Error('Video API did not return a task id')
  if (parsed.status === 'failed') {
    throw new Error(`Video task failed at submit: ${JSON.stringify(parsed.error ?? parsed.status)}`)
  }
  return { taskId, created: parsed }
}

async function pollVideo({ collection, taskId, apiKey, signal, fetchImpl, pollIntervalMs, timeoutMs, onProgress }) {
  const started = Date.now()
  const queryUrl = new URL(collection)
  queryUrl.pathname = `${queryUrl.pathname}/${encodeURIComponent(taskId)}`
  let transient = 0
  for (;;) {
    if (signal?.aborted) throw new Error('Video generation aborted')
    let response
    try {
      response = await fetchImpl(queryUrl, {
        method: 'GET',
        headers: { accept: 'application/json', authorization: `Bearer ${apiKey}` },
        signal,
      })
    } catch (error) {
      if (signal?.aborted) throw new Error('Video generation aborted')
      transient += 1
      if (transient >= 3) throw error
      await sleep(pollIntervalMs, signal)
      continue
    }
    if (response.status === 429 || response.status >= 500) {
      transient += 1
      if (transient >= 3) throw await readError(response)
      await sleep(pollIntervalMs, signal)
      continue
    }
    if (!response.ok) throw await readError(response)
    const parsed = await response.json()
    transient = 0
    const status = parsed?.status
    onProgress?.(status, parsed?.progress)
    if (status === 'completed') {
      const videoUrl = videoUrlFrom(parsed)
      if (!videoUrl) throw new Error('Completed video task did not include a url')
      return { videoUrl, result: parsed }
    }
    if (status === 'failed' || status === 'incomplete') {
      const error = parsed?.error
      const message =
        error && typeof error === 'object' ? `${error.code ?? 'error'}: ${error.message ?? ''}`.trim() : String(status)
      throw new Error(`Video task ${status}: ${message}`)
    }
    if (status !== 'queued' && status !== 'in_progress') {
      throw new Error(`Unrecognized video status: ${String(status)}`)
    }
    if (Date.now() - started >= timeoutMs) throw new Error(`Video task timed out after ${timeoutMs}ms`)
    await sleep(pollIntervalMs, signal)
  }
}

async function downloadVideo(videoUrl, apiKey, signal, fetchImpl) {
  let response = await fetchImpl(videoUrl, {
    method: 'GET',
    headers: { authorization: `Bearer ${apiKey}` },
    signal,
  })
  if (!response.ok) {
    response = await fetchImpl(videoUrl, { method: 'GET', signal })
  }
  if (!response.ok) throw await readError(response)
  const bytes = new Uint8Array(await response.arrayBuffer())
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_VIDEO_BYTES) {
    throw new Error('Downloaded video is empty or exceeds 80 MiB')
  }
  if (!isMp4Bytes(bytes)) throw new Error('Downloaded file is not an MP4')
  return bytes
}

/**
 * Submits an agnes-video-2.5 job on the relay, polls it, and returns the mp4 bytes.
 * An image uses keyframe mode so the picture is the opening frame. This relay
 * accepts a public image URL. A local image is sent as a data URI first, and if
 * the gateway requires http(s), it is uploaded through the same relay and retried.
 */
export async function generateVideo({
  baseUrl,
  apiKey,
  model,
  prompt,
  mode,
  seconds = 5,
  size = '720P',
  aspectRatio = '16:9',
  seed,
  image,
  signal,
  fetchImpl = globalThis.fetch,
  pollIntervalMs = 5_000,
  timeoutMs = 600_000,
  onProgress,
}) {
  const collection = videosCollectionUrl(baseUrl)
  const imageData = frameReference(image)
  const requestedMode = mode ?? (image ? 'keyframe' : 'text')
  const request = (frame) =>
    buildVideoRequest({
      model,
      prompt,
      mode: requestedMode,
      seconds,
      size,
      aspectRatio,
      seed,
      imageData: frame,
    })
  let body = request(imageData)
  let submitted
  try {
    submitted = await submitVideo(collection, apiKey, body, signal, fetchImpl)
  } catch (error) {
    const canHost = requestedMode === 'keyframe' && image?.bytes && String(imageData).startsWith('data:')
    if (!canHost || !shouldFallbackFromKeyframe(error)) throw error
    onProgress?.('upload-frame')
    const hosted = await publishRelayImage({ baseUrl, apiKey, image, signal, fetchImpl })
    body = request(hosted)
    submitted = await submitVideo(collection, apiKey, body, signal, fetchImpl)
  }
  const polled = await pollVideo({
    collection,
    taskId: submitted.taskId,
    apiKey,
    signal,
    fetchImpl,
    pollIntervalMs,
    timeoutMs,
    onProgress,
  })
  const bytes = await downloadVideo(polled.videoUrl, apiKey, signal, fetchImpl)
  return {
    bytes,
    mimeType: 'video/mp4',
    taskId: submitted.taskId,
    mode: body.mode,
    seconds: body.seconds,
    model: body.model,
    endpoint: '/videos',
    remoteUrl: polled.videoUrl,
  }
}
