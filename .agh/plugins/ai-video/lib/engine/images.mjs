import { readFile } from 'node:fs/promises'
import { resolveInside, sniffImageMime } from './paths.mjs'

const MAX_IMAGE_BYTES = 12 * 1024 * 1024

export async function materializeImage(source, workspaceRoot) {
  const trimmed = String(source || '').trim()
  if (!trimmed) return ''
  if (/^https?:\/\//i.test(trimmed) || trimmed.startsWith('data:image/')) return trimmed
  const abs = resolveInside(workspaceRoot, trimmed)
  const bytes = await readFile(abs)
  if (bytes.length === 0 || bytes.length > MAX_IMAGE_BYTES) throw new Error('source image must be a file up to 12 MiB')
  const mime = sniffImageMime(bytes)
  if (!mime) throw new Error('source image must be PNG, JPEG, or WebP')
  return `data:${mime};base64,${bytes.toString('base64')}`
}

export async function materializeRequestImages(raw, workspaceRoot) {
  const next = { ...raw }
  if (raw.firstFrame || raw.first_frame) next.firstFrame = await materializeImage(raw.firstFrame || raw.first_frame, workspaceRoot)
  if (raw.lastFrame || raw.last_frame) next.lastFrame = await materializeImage(raw.lastFrame || raw.last_frame, workspaceRoot)
  const refs = raw.referenceImages || raw.reference_images
  if (Array.isArray(refs)) {
    next.referenceImages = []
    for (const item of refs) {
      const source = typeof item === 'string' ? item : item?.path || item?.url || item?.dataUrl
      if (source) next.referenceImages.push(await materializeImage(source, workspaceRoot))
    }
  }
  return next
}
