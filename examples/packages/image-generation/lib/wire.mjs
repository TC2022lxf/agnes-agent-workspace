import { randomUUID } from 'node:crypto'
import { extname } from 'node:path'

export const MAX_GENERATED_IMAGE_BYTES = 25 * 1024 * 1024
export const MAX_REFERENCE_IMAGE_BYTES = 10 * 1024 * 1024
export const MAX_VISION_FEEDBACK_BYTES = 4 * 1024 * 1024
const MAX_JSON_RESPONSE_BYTES = 40 * 1024 * 1024

const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp'])
const REF_EXT_MIMES = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
}

export function isPngBytes(bytes) {
  return (
    bytes.byteLength >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  )
}

export function isJpegBytes(bytes) {
  return bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
}

export function isWebpBytes(bytes) {
  return (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  )
}

export function sniffImageMime(bytes, fallbackPath) {
  if (isPngBytes(bytes)) return 'image/png'
  if (isJpegBytes(bytes)) return 'image/jpeg'
  if (isWebpBytes(bytes)) return 'image/webp'
  if (fallbackPath) {
    return REF_EXT_MIMES[extname(fallbackPath).toLowerCase()]
  }
  return undefined
}

const COMPRESSED_PNG_ANCILLARY = new Set(['zTXt', 'iCCP'])

/**
 * Strips PNG compressed ancillary chunks (`zTXt`, `iCCP`, and compressed `iTXt`) that Agnes Core's
 * strict safe-image validator rejects, while preserving all critical image chunks (`IHDR`, `PLTE`,
 * `IDAT`, `IEND`) and safe metadata (`tRNS`, `sRGB`, `gAMA`, `pHYs`, etc.) byte-for-byte.
 */
export function stripUnsafePngChunks(bytes) {
  if (!isPngBytes(bytes)) return bytes
  const chunks = [bytes.subarray(0, 8)]
  let offset = 8
  let modified = false

  while (offset + 12 <= bytes.length) {
    const length =
      ((bytes[offset] << 24) >>> 0) + (bytes[offset + 1] << 16) + (bytes[offset + 2] << 8) + bytes[offset + 3]
    const totalLen = 12 + length
    if (length < 0 || offset + totalLen > bytes.length) {
      return bytes
    }
    const type = String.fromCharCode(
      bytes[offset + 4],
      bytes[offset + 5],
      bytes[offset + 6],
      bytes[offset + 7],
    )
    let drop = COMPRESSED_PNG_ANCILLARY.has(type)
    if (type === 'iTXt') {
      // iTXt layout: keyword\0 + compressionFlag (1 byte) + compressionMethod (1 byte) + ...
      const dataStart = offset + 8
      const dataEnd = dataStart + length
      let nul = dataStart
      while (nul < dataEnd && bytes[nul] !== 0) nul += 1
      if (nul + 1 < dataEnd && bytes[nul + 1] !== 0) {
        drop = true
      }
    }
    if (drop) {
      modified = true
    } else {
      chunks.push(bytes.subarray(offset, offset + totalLen))
    }
    offset += totalLen
    if (type === 'IEND') break
  }

  return modified ? new Uint8Array(Buffer.concat(chunks)) : bytes
}

export function isCoreSafeVisionImage(bytes, mimeType) {
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_VISION_FEEDBACK_BYTES) return false
  const normalized = (mimeType ?? '').toLowerCase()
  if (normalized === 'image/png') return isPngBytes(bytes)
  if (normalized === 'image/jpeg') return isJpegBytes(bytes)
  return false
}

function normalizeMime(rawMime, bytes) {
  const sniffed = bytes ? sniffImageMime(bytes) : undefined
  if (sniffed) return sniffed
  const base = (rawMime ?? '').split(';', 1)[0]?.trim().toLowerCase() ?? ''
  if (base === 'image/jpg') return 'image/jpeg'
  return ALLOWED_IMAGE_MIMES.has(base) ? base : 'image/png'
}

export function isGeminiNativeImageModel(model) {
  const lowered = String(model ?? '')
    .trim()
    .toLowerCase()
  return lowered.startsWith('gemini-') || lowered.includes('nano-banana')
}

export function mapAspectRatioToSize(aspectRatio) {
  if (!aspectRatio) return undefined
  switch (aspectRatio.trim()) {
    case '1:1':
      return '1024x1024'
    case '16:9':
      return '1536x1024'
    case '9:16':
      return '1024x1536'
    case '4:3':
      return '1280x960'
    case '3:4':
      return '960x1280'
    default:
      return undefined
  }
}

export function mapSizeToAspectRatio(size) {
  if (!size) return undefined
  const match = /^(\d+)\s*x\s*(\d+)$/i.exec(size.trim())
  if (!match?.[1] || !match[2]) return undefined
  const w = Number(match[1])
  const h = Number(match[2])
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return undefined
  const ratio = w / h
  if (Math.abs(ratio - 1) < 0.08) return '1:1'
  if (Math.abs(ratio - 16 / 9) < 0.2) return '16:9'
  if (Math.abs(ratio - 9 / 16) < 0.1) return '9:16'
  if (Math.abs(ratio - 4 / 3) < 0.12) return '4:3'
  if (Math.abs(ratio - 3 / 4) < 0.1) return '3:4'
  return undefined
}

export function normalizeBaseUrl(rawBaseUrl) {
  let parsed
  try {
    parsed = new URL(rawBaseUrl.trim())
  } catch {
    throw new Error(`Invalid image API base URL: ${rawBaseUrl}`)
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`Unsupported image API protocol: ${parsed.protocol}`)
  }
  if (parsed.username || parsed.password) {
    throw new Error('Image API base URL must not embed credentials')
  }
  return parsed
}

function appendEndpointPath(baseUrl, suffix) {
  const url = new URL(baseUrl.href)
  const cleanBase = url.pathname.replace(/\/+$/, '')
  const cleanSuffix = suffix.startsWith('/') ? suffix : `/${suffix}`
  url.pathname = `${cleanBase}${cleanSuffix}`
  url.search = ''
  url.hash = ''
  return url.href
}

export function buildGeminiGenerateContentUrl(baseUrl, model) {
  const url = new URL(baseUrl.href)
  const cleanBase = url.pathname.replace(/\/+$/, '')
  const prefix = cleanBase.replace(/\/(?:v1|v1beta)$/i, '')
  url.pathname = `${prefix}/v1beta/models/${encodeURIComponent(model)}:generateContent`
  url.search = ''
  url.hash = ''
  return url.href
}

async function readCappedBytes(response, maxBytes) {
  if (!response.body) {
    const ab = await response.arrayBuffer()
    if (ab.byteLength > maxBytes) {
      throw new Error(`Response exceeded ${maxBytes} byte limit`)
    }
    return new Uint8Array(ab)
  }
  const reader = response.body.getReader()
  const chunks = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined)
        throw new Error(`Response exceeded ${maxBytes} byte limit`)
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  return new Uint8Array(Buffer.concat(chunks))
}

async function readCappedText(response, maxBytes) {
  const bytes = await readCappedBytes(response, maxBytes)
  return new TextDecoder('utf-8').decode(bytes)
}

function parseDataUrl(value) {
  const match = /^data:([^;]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(String(value ?? '').trim())
  if (!match?.[2]) return undefined
  const bytes = new Uint8Array(Buffer.from(match[2].replace(/\s+/g, ''), 'base64'))
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_GENERATED_IMAGE_BYTES) return undefined
  return { bytes, mimeType: normalizeMime(match[1], bytes) }
}

async function downloadImageUrl(rawUrl, signal, fetchImpl) {
  let parsed
  try {
    parsed = new URL(rawUrl)
  } catch {
    throw new Error('Returned image URL is invalid')
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Returned image URL uses an unsupported protocol')
  }
  // Never forward Authorization headers to signed CDN URLs.
  const response = await fetchImpl(parsed.href, {
    method: 'GET',
    headers: { accept: 'image/*' },
    redirect: 'follow',
    signal,
  })
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    throw new Error(`Image download failed (HTTP ${response.status})`)
  }
  const bytes = await readCappedBytes(response, MAX_GENERATED_IMAGE_BYTES)
  if (bytes.byteLength === 0) {
    throw new Error('Downloaded image is empty')
  }
  const contentType = response.headers.get('content-type')
  const mimeType = normalizeMime(contentType, bytes)
  if (!sniffImageMime(bytes) && contentType && !contentType.toLowerCase().startsWith('image/')) {
    throw new Error(`Downloaded asset is not an image (${contentType})`)
  }
  return { bytes, mimeType }
}

export function buildEditMultipartBody(fields, referenceImages, boundary) {
  const chunks = []
  const enc = new TextEncoder()
  for (const [name, value] of Object.entries(fields)) {
    chunks.push(
      enc.encode(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`),
    )
  }
  referenceImages.forEach((ref, index) => {
    const ext = ref.mimeType === 'image/jpeg' ? 'jpg' : ref.mimeType === 'image/webp' ? 'webp' : 'png'
    // OpenAI / DMXAPI uses "image" for a single reference file and "image[]" for multiple references.
    const fieldName = referenceImages.length > 1 ? 'image[]' : 'image'
    chunks.push(
      enc.encode(
        `--${boundary}\r\nContent-Disposition: form-data; name="${fieldName}"; filename="ref-${index + 1}.${ext}"\r\nContent-Type: ${ref.mimeType}\r\n\r\n`,
      ),
    )
    chunks.push(ref.bytes)
    chunks.push(enc.encode('\r\n'))
  })
  chunks.push(enc.encode(`--${boundary}--\r\n`))
  return new Uint8Array(Buffer.concat(chunks))
}

async function extractGeminiGenerateContentImages(body, signal, fetchImpl) {
  if (!body || typeof body !== 'object' || !Array.isArray(body.candidates) || body.candidates.length === 0) {
    throw new Error('Gemini generateContent response is missing candidates')
  }
  const textNotes = []
  const images = []

  for (const candidate of body.candidates) {
    const parts = candidate?.content?.parts
    if (!Array.isArray(parts)) continue
    for (const part of parts) {
      if (!part || typeof part !== 'object') continue
      if (typeof part.text === 'string' && part.text.trim()) {
        textNotes.push(part.text.trim())
      }
      const inline = part.inlineData ?? part.inline_data
      if (inline && typeof inline === 'object' && typeof inline.data === 'string' && inline.data.trim()) {
        const bytes = new Uint8Array(Buffer.from(inline.data.replace(/\s+/g, ''), 'base64'))
        if (bytes.byteLength > 0 && bytes.byteLength <= MAX_GENERATED_IMAGE_BYTES) {
          images.push({
            bytes,
            mimeType: normalizeMime(inline.mimeType ?? inline.mime_type, bytes),
          })
        }
      }
    }
  }

  const revisedPrompt = textNotes.length > 0 ? textNotes.join(' ').slice(0, 1000) : undefined
  if (images.length === 0 && revisedPrompt) {
    const dataMatch = /data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+/i.exec(revisedPrompt)
    if (dataMatch) {
      const parsed = parseDataUrl(dataMatch[0])
      if (parsed) images.push(parsed)
    }
    const mdUrlMatch = /!\[[^\]]*\]\((https?:\/\/[^)\s]+)\)/i.exec(revisedPrompt)
    if (images.length === 0 && mdUrlMatch?.[1]) {
      images.push(await downloadImageUrl(mdUrlMatch[1], signal, fetchImpl))
    }
  }

  if (images.length === 0) {
    throw new Error('Gemini generateContent returned no image parts')
  }

  return images.map((img) => ({
    ...img,
    ...(revisedPrompt ? { revisedPrompt } : {}),
  }))
}

async function extractOpenAiImages(body, signal, fetchImpl) {
  if (!body || typeof body !== 'object' || !Array.isArray(body.data) || body.data.length === 0) {
    throw new Error('Image API response is missing data array')
  }
  const images = []
  for (const item of body.data) {
    if (!item || typeof item !== 'object') continue
    const revisedPrompt = typeof item.revised_prompt === 'string' ? item.revised_prompt.trim() : undefined
    if (typeof item.b64_json === 'string' && item.b64_json.trim().length > 0) {
      const cleaned = item.b64_json.trim()
      const inline = cleaned.startsWith('data:') ? parseDataUrl(cleaned) : undefined
      if (inline) {
        images.push({ ...inline, ...(revisedPrompt ? { revisedPrompt } : {}) })
      } else {
        const bytes = new Uint8Array(Buffer.from(cleaned.replace(/\s+/g, ''), 'base64'))
        if (bytes.byteLength > 0 && bytes.byteLength <= MAX_GENERATED_IMAGE_BYTES) {
          images.push({
            bytes,
            mimeType: normalizeMime(undefined, bytes),
            ...(revisedPrompt ? { revisedPrompt } : {}),
          })
        }
      }
    } else if (typeof item.url === 'string' && item.url.trim().length > 0) {
      const target = item.url.trim()
      const inline = target.startsWith('data:') ? parseDataUrl(target) : undefined
      if (inline) {
        images.push({ ...inline, ...(revisedPrompt ? { revisedPrompt } : {}) })
      } else {
        const downloaded = await downloadImageUrl(target, signal, fetchImpl)
        images.push({ ...downloaded, ...(revisedPrompt ? { revisedPrompt } : {}) })
      }
    }
  }
  if (images.length === 0) {
    throw new Error('Image API returned no usable image payloads')
  }
  return images
}

async function extractChatModalitiesImages(body, signal, fetchImpl) {
  const choice = Array.isArray(body?.choices) ? body.choices[0] : undefined
  const message = choice && typeof choice === 'object' ? choice.message : undefined
  if (!message || typeof message !== 'object') {
    throw new Error('Chat-modalities image response is missing choices[0].message')
  }
  const revisedPrompt =
    typeof message.content === 'string' && message.content.trim()
      ? message.content.trim().slice(0, 1000)
      : undefined
  const images = []

  const addCandidate = async (candidate) => {
    if (typeof candidate !== 'string' || !candidate.trim()) return
    const trimmed = candidate.trim()
    const inline = parseDataUrl(trimmed)
    if (inline) {
      images.push({ ...inline, ...(revisedPrompt ? { revisedPrompt } : {}) })
      return
    }
    if (/^https?:\/\//i.test(trimmed)) {
      const downloaded = await downloadImageUrl(trimmed, signal, fetchImpl)
      images.push({ ...downloaded, ...(revisedPrompt ? { revisedPrompt } : {}) })
    }
  }

  if (Array.isArray(message.images)) {
    for (const entry of message.images) {
      if (!entry || typeof entry !== 'object') continue
      const urlField = entry.image_url
      const target =
        typeof urlField === 'string'
          ? urlField
          : urlField && typeof urlField === 'object' && typeof urlField.url === 'string'
            ? urlField.url
            : typeof entry.url === 'string'
              ? entry.url
              : undefined
      if (target) await addCandidate(target)
    }
  }

  if (images.length === 0 && Array.isArray(message.content)) {
    for (const part of message.content) {
      if (!part || typeof part !== 'object') continue
      const urlField = part.image_url
      const target =
        typeof urlField === 'string'
          ? urlField
          : urlField && typeof urlField === 'object' && typeof urlField.url === 'string'
            ? urlField.url
            : undefined
      if (target) await addCandidate(target)
    }
  }

  if (images.length === 0 && typeof message.content === 'string') {
    const dataMatch = /data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+/i.exec(message.content)
    if (dataMatch) await addCandidate(dataMatch[0])
    const mdUrlMatch = /!\[[^\]]*\]\((https?:\/\/[^)\s]+)\)/i.exec(message.content)
    if (images.length === 0 && mdUrlMatch?.[1]) await addCandidate(mdUrlMatch[1])
  }

  if (images.length === 0) {
    throw new Error('Model returned no image output in chat completion')
  }
  return images
}

async function formatHttpError(response, label) {
  let detail = ''
  try {
    const text = await readCappedText(response, 4096)
    try {
      const json = JSON.parse(text)
      detail = json?.error?.message || json?.message || text
    } catch {
      detail = text
    }
  } catch {
    detail = ''
  }
  const suffix = detail.trim() ? `: ${detail.trim().slice(0, 400)}` : ''
  const error = new Error(`${label} failed (HTTP ${response.status})${suffix}`)
  error.status = response.status
  return error
}

async function requestGeminiGenerateContent({
  base,
  apiKey,
  model,
  prompt,
  referenceImages,
  aspectRatio,
  size,
  seed,
  signal,
  fetchImpl,
}) {
  const parts = [{ text: prompt }]
  for (const ref of referenceImages ?? []) {
    parts.push({
      inlineData: {
        mimeType: ref.mimeType,
        data: Buffer.from(ref.bytes).toString('base64'),
      },
    })
  }
  const effectiveAspectRatio = aspectRatio?.trim() || mapSizeToAspectRatio(size)
  const generationConfig = {
    responseModalities: ['TEXT', 'IMAGE'],
    ...(effectiveAspectRatio ? { imageConfig: { aspectRatio: effectiveAspectRatio } } : {}),
    ...(seed !== undefined ? { seed } : {}),
  }
  const payload = {
    contents: [{ role: 'user', parts }],
    generationConfig,
  }
  const url = buildGeminiGenerateContentUrl(base, model)
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json',
      authorization: `Bearer ${apiKey}`,
      'x-goog-api-key': apiKey,
    },
    body: JSON.stringify(payload),
    signal,
  })
  if (!response.ok) {
    throw await formatHttpError(response, 'v1beta/generateContent')
  }
  const raw = await readCappedText(response, MAX_JSON_RESPONSE_BYTES)
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error('Gemini generateContent API returned invalid JSON')
  }
  const images = await extractGeminiGenerateContentImages(parsed, signal, fetchImpl)
  return {
    images,
    endpoint: `/v1beta/models/${model}:generateContent`,
    requestId: response.headers.get('x-request-id') ?? undefined,
  }
}

async function requestOpenAiImages({
  base,
  apiKey,
  model,
  prompt,
  referenceImages,
  n,
  size,
  quality,
  seed,
  signal,
  fetchImpl,
}) {
  const hasRefs = Array.isArray(referenceImages) && referenceImages.length > 0
  let response
  if (hasRefs) {
    const boundary = `agnes-img-${randomUUID()}`
    const fields = {
      model,
      prompt,
      n: String(n),
      ...(size ? { size } : {}),
      ...(quality ? { quality } : {}),
      ...(seed !== undefined ? { seed: String(seed) } : {}),
    }
    const body = buildEditMultipartBody(fields, referenceImages, boundary)
    response = await fetchImpl(appendEndpointPath(base, '/images/edits'), {
      method: 'POST',
      headers: {
        'content-type': `multipart/form-data; boundary=${boundary}`,
        accept: 'application/json',
        authorization: `Bearer ${apiKey}`,
      },
      body: Buffer.from(body),
      signal,
    })
  } else {
    const payload = {
      model,
      prompt,
      n,
      ...(size ? { size } : {}),
      ...(quality ? { quality } : {}),
      ...(seed !== undefined ? { seed } : {}),
    }
    response = await fetchImpl(appendEndpointPath(base, '/images/generations'), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(payload),
      signal,
    })
  }

  if (!response.ok) {
    throw await formatHttpError(response, hasRefs ? 'images/edits' : 'images/generations')
  }
  const raw = await readCappedText(response, MAX_JSON_RESPONSE_BYTES)
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error('Image API returned invalid JSON')
  }
  const images = await extractOpenAiImages(parsed, signal, fetchImpl)
  return {
    images,
    endpoint: hasRefs ? '/images/edits' : '/images/generations',
    requestId: response.headers.get('x-request-id') ?? undefined,
  }
}

async function requestChatModalitiesImage({
  base,
  apiKey,
  model,
  prompt,
  referenceImages,
  aspectRatio,
  signal,
  fetchImpl,
}) {
  const content = [{ type: 'text', text: prompt }]
  for (const ref of referenceImages ?? []) {
    content.push({
      type: 'image_url',
      image_url: { url: `data:${ref.mimeType};base64,${Buffer.from(ref.bytes).toString('base64')}` },
    })
  }
  const payload = {
    model,
    messages: [{ role: 'user', content }],
    stream: false,
    modalities: ['image', 'text'],
    ...(aspectRatio ? { image_config: { aspect_ratio: aspectRatio } } : {}),
  }
  const response = await fetchImpl(appendEndpointPath(base, '/chat/completions'), {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json',
      authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(payload),
    signal,
  })
  if (!response.ok) {
    throw await formatHttpError(response, 'chat/completions')
  }
  const raw = await readCappedText(response, MAX_JSON_RESPONSE_BYTES)
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error('Chat-modalities image API returned invalid JSON')
  }
  const images = await extractChatModalitiesImages(parsed, signal, fetchImpl)
  return {
    images,
    endpoint: '/chat/completions',
    requestId: response.headers.get('x-request-id') ?? undefined,
  }
}

function shouldFallbackFromProtocol(error) {
  if (!error) return false
  const status = error.status
  if (status === 404 || status === 405 || status === 501) return true
  const msg = String(error.message ?? '').toLowerCase()
  return (
    msg.includes('not supported model for image generation') ||
    msg.includes('only imagen models are supported') ||
    msg.includes('unsupported protocol') ||
    msg.includes('unknown endpoint')
  )
}

/**
 * Generates or edits one or more images for a single prompt.
 * - Gemini image models (e.g. `gemini-nano-banana-2.1`, `gemini-2.5-flash-image`, `gemini-3.1-flash-image`):
 *   prefers Google Gemini native `POST <origin>/v1beta/models/<model>:generateContent` (supporting both
 *   text-to-image and multi-reference `inlineData` image-to-image), falling back to `/chat/completions`
 *   with `modalities: ['image', 'text']` when unsupported.
 * - Non-Gemini models (`gpt-image-*`, `dall-e-*`, `imagen-*`, `flux-*`, etc.):
 *   prefers OpenAI Images endpoints (`/images/generations` and `/images/edits`), falling back to
 *   `/chat/completions` when unsupported.
 * Loops cleanly when a gateway returns fewer than `count` images per call.
 */
export async function generateImagesForPrompt({
  baseUrl,
  apiKey,
  model,
  prompt,
  referenceImages = [],
  count = 1,
  aspectRatio,
  size,
  quality,
  seed,
  signal,
  fetchImpl = globalThis.fetch,
}) {
  const base = normalizeBaseUrl(baseUrl)
  const effectiveSize = size?.trim() || mapAspectRatioToSize(aspectRatio)
  const collected = []
  let strategy = isGeminiNativeImageModel(model) ? 'gemini' : 'openai-images'
  let endpointUsed =
    strategy === 'gemini'
      ? `/v1beta/models/${model}:generateContent`
      : referenceImages.length > 0
        ? '/images/edits'
        : '/images/generations'

  while (collected.length < count) {
    if (signal?.aborted) {
      throw new Error('Image generation aborted')
    }
    const remaining = count - collected.length
    const attemptSeed = seed !== undefined ? seed + collected.length : undefined
    let batch

    if (strategy === 'gemini') {
      try {
        batch = await requestGeminiGenerateContent({
          base,
          apiKey,
          model,
          prompt,
          referenceImages,
          aspectRatio,
          size: effectiveSize,
          seed: attemptSeed,
          signal,
          fetchImpl,
        })
      } catch (error) {
        if (shouldFallbackFromProtocol(error)) {
          strategy = 'chat-modalities'
          batch = await requestChatModalitiesImage({
            base,
            apiKey,
            model,
            prompt,
            referenceImages,
            aspectRatio,
            signal,
            fetchImpl,
          })
        } else {
          throw error
        }
      }
    } else if (strategy === 'openai-images') {
      try {
        batch = await requestOpenAiImages({
          base,
          apiKey,
          model,
          prompt,
          referenceImages,
          n: remaining,
          size: effectiveSize,
          quality,
          seed: attemptSeed,
          signal,
          fetchImpl,
        })
      } catch (error) {
        if (shouldFallbackFromProtocol(error)) {
          strategy = 'chat-modalities'
          batch = await requestChatModalitiesImage({
            base,
            apiKey,
            model,
            prompt,
            referenceImages,
            aspectRatio,
            signal,
            fetchImpl,
          })
        } else {
          throw error
        }
      }
    } else {
      batch = await requestChatModalitiesImage({
        base,
        apiKey,
        model,
        prompt,
        referenceImages,
        aspectRatio,
        signal,
        fetchImpl,
      })
    }

    endpointUsed = batch.endpoint
    if (!batch.images.length) {
      throw new Error('Image provider returned empty image batch')
    }
    for (const img of batch.images) {
      if (collected.length >= count) break
      const cleanBytes = img.mimeType === 'image/png' ? stripUnsafePngChunks(img.bytes) : img.bytes
      collected.push({ ...img, bytes: cleanBytes, prompt })
    }
  }

  return {
    images: collected,
    endpoint: endpointUsed,
  }
}
