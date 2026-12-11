const originalAssetCache = new Map()
const inflightAssetFetches = new Map()
const thumbnailCache = new Map()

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
    const chunks = []
    let offset = 0
    let mimeType = 'application/octet-stream'
    let totalBytes = 0
    let width
    let height

    while (true) {
      const res = await callService('canvas.asset', {
        path,
        offset,
        chunkBytes: 512 * 1024,
      })
      if (!res || typeof res.base64 !== 'string') {
        throw new Error(`INVALID_ASSET_CHUNK: ${path}`)
      }
      if (offset === 0) {
        mimeType = res.mimeType || mimeType
        totalBytes = Number(res.totalBytes) || 0
        width = res.width
        height = res.height
      }
      const bytes = decodeBase64Bytes(res.base64)
      chunks.push(bytes)
      offset += res.length || bytes.byteLength
      if (res.done || (res.length || bytes.byteLength) === 0) break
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
