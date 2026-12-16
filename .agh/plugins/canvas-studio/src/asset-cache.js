const originalAssetCache = new Map()
const inflightAssetFetches = new Map()
const previewCache = new Map()
const previewInflight = new Map()
const thumbnailCache = new Map()

const THUMB_LIMIT = 2
const thumbJobs = []
let thumbRunning = 0

function drainThumbnailJobs() {
  while (thumbRunning < THUMB_LIMIT && thumbJobs.length > 0) {
    const job = thumbJobs.shift()
    thumbRunning += 1
    Promise.resolve()
      .then(job)
      .finally(() => {
        thumbRunning -= 1
        drainThumbnailJobs()
      })
  }
}

/** Keep the first artboards responsive instead of downloading every original at once. */
export function runWithThumbnailLimit(task) {
  return new Promise((resolve, reject) => {
    thumbJobs.push(async () => {
      try {
        resolve(await task())
      } catch (err) {
        reject(err)
      }
    })
    drainThumbnailJobs()
  })
}

function decodeBase64Bytes(b64) {
  const bin = atob(b64)
  const arr = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i += 1) {
    arr[i] = bin.charCodeAt(i)
  }
  return arr
}

export function formatByteSize(bytes) {
  const n = Number(bytes)
  if (!Number.isFinite(n) || n <= 0) return '—'
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / (1024 * 1024)).toFixed(2)} MB`
}

function dataUrlToBlob(dataUrl) {
  const match = /^data:([^;,]+);base64,(.*)$/.exec(dataUrl)
  if (!match) throw new Error('INVALID_INLINE_ASSET')
  return new Blob([decodeBase64Bytes(match[2])], { type: match[1] })
}

/**
 * Board preview: one compressed JPEG from `canvas.asset` with `preview: true`.
 * The original stays on disk and is fetched only for the lightbox and download.
 */
export async function fetchPreviewAsset(callService, path) {
  if (!path) throw new Error('MISSING_ASSET_PATH')
  const cached = previewCache.get(path)
  if (cached) return cached
  const inflight = previewInflight.get(path)
  if (inflight) return inflight
  const task = (async () => {
    let res
    try {
      res = await callService('canvas.asset', { path, preview: true })
    } catch {
      const orig = await fetchOriginalAsset(callService, path)
      const entry = {
        path,
        blob: orig.blob,
        blobUrl: orig.blobUrl,
        mimeType: orig.mimeType,
        totalBytes: orig.totalBytes,
        previewBytes: orig.totalBytes,
        width: orig.width,
        height: orig.height,
      }
      previewCache.set(path, entry)
      return entry
    }
    if (!res || typeof res.base64 !== 'string') {
      throw new Error(`INVALID_PREVIEW: ${path}`)
    }
    const blob = new Blob([decodeBase64Bytes(res.base64)], { type: res.mimeType || 'image/jpeg' })
    const entry = {
      path,
      blob,
      blobUrl: URL.createObjectURL(blob),
      mimeType: res.mimeType || 'image/jpeg',
      totalBytes: Number(res.originalBytes) || Number(res.totalBytes) || blob.size,
      previewBytes: Number(res.totalBytes) || blob.size,
      width: res.width,
      height: res.height,
    }
    previewCache.set(path, entry)
    return entry
  })()
  previewInflight.set(path, task)
  try {
    return await task
  } finally {
    previewInflight.delete(path)
  }
}

/**
 * Fetch the lossless original asset via chunked `canvas.asset` queries (each chunk <= 540 KiB).
 * Caches `{ blob, blobUrl, mimeType, totalBytes, width, height }` in memory per path.
 */
export async function fetchOriginalAsset(callService, path) {
  if (!path) throw new Error('MISSING_ASSET_PATH')
  const cached = originalAssetCache.get(path)
  if (cached) return cached

  const inflight = inflightAssetFetches.get(path)
  if (inflight) return inflight

  const task = (async () => {
    const chunkBytes = 540 * 1024
    const first = await callService('canvas.asset', { path, offset: 0, chunkBytes })
    if (!first || typeof first.base64 !== 'string') {
      throw new Error(`INVALID_ASSET_CHUNK: ${path}`)
    }
    const mimeType = first.mimeType || 'application/octet-stream'
    const totalBytes = Number(first.totalBytes) || 0
    const width = first.width
    const height = first.height
    const chunks = [decodeBase64Bytes(first.base64)]
    let covered = first.length || chunks[0].byteLength
    if (!first.done && covered > 0 && totalBytes > covered) {
      const rest = []
      for (let offset = covered; offset < totalBytes; offset += chunkBytes) {
        rest.push(callService('canvas.asset', { path, offset, chunkBytes }))
      }
      const pages = await Promise.all(rest)
      for (const page of pages) {
        if (!page || typeof page.base64 !== 'string') {
          throw new Error(`INVALID_ASSET_CHUNK: ${path}`)
        }
        chunks.push(decodeBase64Bytes(page.base64))
      }
    }

    const blob = new Blob(chunks, { type: mimeType })
    const blobUrl = URL.createObjectURL(blob)
    const entry = {
      path,
      blob,
      blobUrl,
      mimeType,
      totalBytes: totalBytes || blob.size,
      width,
      height,
    }
    originalAssetCache.set(path, entry)
    return entry
  })()

  inflightAssetFetches.set(path, task)
  try {
    return await task
  } finally {
    inflightAssetFetches.delete(path)
  }
}

/**
 * Generate a lightweight compressed WebP/JPEG thumbnail (<= 720px longest edge)
 * for smooth 60fps infinite-canvas rendering while keeping lossless original in cache.
 */
export async function createCompressedThumbnail(blobOrDataUrl, cacheKey, maxEdge = 720) {
  if (cacheKey && thumbnailCache.has(cacheKey)) {
    return thumbnailCache.get(cacheKey)
  }

  let blob = blobOrDataUrl
  if (typeof blobOrDataUrl === 'string') {
    blob = dataUrlToBlob(blobOrDataUrl)
  }
  const srcUrl = URL.createObjectURL(blob)

  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image()
      el.onload = () => resolve(el)
      el.onerror = () => reject(new Error('THUMBNAIL_IMAGE_DECODE_FAILED'))
      el.src = srcUrl
    })

    const naturalW = img.naturalWidth || img.width || 1
    const naturalH = img.naturalHeight || img.height || 1
    const scale = Math.min(1, maxEdge / Math.max(naturalW, naturalH))
    const targetW = Math.max(1, Math.round(naturalW * scale))
    const targetH = Math.max(1, Math.round(naturalH * scale))

    const canvas = document.createElement('canvas')
    canvas.width = targetW
    canvas.height = targetH
    const ctx2d = canvas.getContext('2d')
    if (!ctx2d) throw new Error('THUMBNAIL_CANVAS_UNAVAILABLE')
    ctx2d.drawImage(img, 0, 0, targetW, targetH)

    const encode = (type, quality) => new Promise((resolve) => canvas.toBlob(resolve, type, quality))
    let encoded = await encode('image/webp', 0.82)
    if (encoded?.type !== 'image/webp') encoded = await encode('image/jpeg', 0.85)
    if (!encoded) throw new Error('THUMBNAIL_ENCODING_FAILED')

    const result = { thumbSrc: URL.createObjectURL(encoded), width: naturalW, height: naturalH }
    if (cacheKey) thumbnailCache.set(cacheKey, result)
    return result
  } finally {
    URL.revokeObjectURL(srcUrl)
  }
}

export async function downloadOriginalAsset(callService, path, fileName) {
  const asset = await fetchOriginalAsset(callService, path)
  const link = document.createElement('a')
  link.href = asset.blobUrl
  link.download = fileName || path.split('/').pop() || 'asset'
  document.body.appendChild(link)
  link.click()
  link.remove()
  return asset
}
