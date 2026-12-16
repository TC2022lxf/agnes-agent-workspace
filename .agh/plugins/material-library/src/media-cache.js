const blobUrlCache = new Map()
const inflightCache = new Map()

const CONCURRENCY = 4
const queue = []
let active = 0

function pump() {
  while (active < CONCURRENCY && queue.length > 0) {
    const run = queue.shift()
    active += 1
    Promise.resolve()
      .then(run)
      .finally(() => {
        active -= 1
        pump()
      })
  }
}

function enqueue(task, { priority = 'normal', signal } = {}) {
  return new Promise((resolve, reject) => {
    const runner = async () => {
      if (signal?.aborted) {
        const err = new Error('ABORTED')
        err.name = 'AbortError'
        throw err
      }
      return task()
    }
    const item = async () => {
      try {
        resolve(await runner())
      } catch (err) {
        reject(err)
      }
    }
    if (priority === 'high') {
      queue.unshift(item)
    } else {
      queue.push(item)
    }
    pump()
  })
}

function decodeBase64(b64) {
  const bin = atob(b64 || '')
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i)
  return out
}

export async function loadMaterialMediaUrl(
  callQuery,
  path,
  { preview = false, priority = 'normal', signal } = {},
) {
  if (!path || signal?.aborted) return ''
  const key = `${preview ? 'prev:' : 'full:'}${path}`
  if (blobUrlCache.has(key)) return blobUrlCache.get(key)
  if (inflightCache.has(key) && !signal) return inflightCache.get(key)

  const task = enqueue(
    async () => {
      const chunkBytes = 680 * 1024
      const first = await callQuery('materials.media', {
        path,
        offset: 0,
        chunkBytes,
        ...(preview ? { preview: true } : {}),
      })
      if (signal?.aborted) return ''
      if (!first || typeof first.base64 !== 'string') {
        throw new Error(`Invalid media response for ${path}`)
      }
      const mimeType = first.mimeType || 'application/octet-stream'
      const totalBytes = Number(first.totalBytes) || 0
      const covered = first.length || decodeBase64(first.base64).byteLength
      const firstChunk = decodeBase64(first.base64)
      const offsets = []
      for (let offset = covered; !first.done && offset < totalBytes; offset += chunkBytes) {
        offsets.push(offset)
      }
      const chunkParts = new Array(offsets.length)
      let cursor = 0
      const workers = Math.min(3, offsets.length)
      await Promise.all(
        Array.from({ length: workers }, async () => {
          while (cursor < offsets.length) {
            if (signal?.aborted) return
            const idx = cursor++
            const page = await callQuery('materials.media', { path, offset: offsets[idx], chunkBytes })
            if (signal?.aborted) return
            if (page?.base64) chunkParts[idx] = decodeBase64(page.base64)
          }
        }),
      )
      if (signal?.aborted) return ''
      const parts = [firstChunk, ...chunkParts.filter(Boolean)]
      const url = URL.createObjectURL(new Blob(parts, { type: mimeType }))
      blobUrlCache.set(key, url)
      return url
    },
    { priority, signal },
  )

  if (!signal) inflightCache.set(key, task)
  try {
    return await task
  } catch (err) {
    if (err?.name === 'AbortError') return ''
    throw err
  } finally {
    if (!signal) inflightCache.delete(key)
  }
}

export async function uploadFileInChunks(callEffect, file) {
  const uploadId = `up-${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`
  const bytes = new Uint8Array(await file.arrayBuffer())
  const chunkSize = 240_000
  const chunks = []
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    chunks.push(bytes.subarray(offset, offset + chunkSize))
  }
  if (!chunks.length) chunks.push(new Uint8Array())

  let lastResult = null
  for (let index = 0; index < chunks.length; index += 1) {
    const slice = chunks[index]
    let binary = ''
    const step = 0x8000
    for (let i = 0; i < slice.length; i += step) {
      binary += String.fromCharCode(...slice.subarray(i, i + step))
    }
    lastResult = await callEffect('materials.upload', {
      uploadId,
      index,
      count: chunks.length,
      name: file.name || 'file',
      mime: file.type || 'application/octet-stream',
      data: btoa(binary),
    })
  }
  return lastResult
}
