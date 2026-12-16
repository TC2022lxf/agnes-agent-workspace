import { extname } from 'node:path'
import { IMAGE_EXTS, VIDEO_EXTS, resolveInsideBundle } from './paths.mjs'

export const MATERIAL_SCHEMA_VERSION = 1

export const KIND_DIRS = {
  image: 'materials/images',
  video: 'materials/videos',
  listing: 'materials/listings',
}

export const SUPPORTED_KINDS = new Set(['image', 'video', 'listing'])

const SAFE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/

export function sanitizeMaterialId(raw, fallback = 'material') {
  const cleaned = String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 72)
  if (cleaned && SAFE_ID_RE.test(cleaned)) return cleaned
  return `${fallback}-${Date.now().toString(36)}`
}

export function assertSafeMaterialId(id) {
  if (typeof id !== 'string' || !SAFE_ID_RE.test(id)) {
    throw new Error(`INVALID_MATERIAL_ID: "${String(id ?? '')}"`)
  }
  return id
}

export function aspectLabelFromNumber(ratio) {
  const r = Number(ratio)
  if (!Number.isFinite(r) || r <= 0) return '1:1'
  const candidates = [
    ['21:9', 21 / 9],
    ['16:9', 16 / 9],
    ['3:2', 3 / 2],
    ['4:3', 4 / 3],
    ['1:1', 1],
    ['3:4', 3 / 4],
    ['2:3', 2 / 3],
    ['9:16', 9 / 16],
  ]
  let best = '1:1'
  let minDiff = Infinity
  for (const [label, value] of candidates) {
    const diff = Math.abs(r - value)
    if (diff < minDiff) {
      minDiff = diff
      best = label
    }
  }
  return best
}

export function parseAspectRatio(rawRatio, fallback = 1) {
  if (typeof rawRatio === 'number' && Number.isFinite(rawRatio) && rawRatio > 0) {
    return Math.max(0.45, Math.min(2.4, Math.round(rawRatio * 10000) / 10000))
  }
  if (typeof rawRatio === 'string' && rawRatio.includes(':')) {
    const [w, h] = rawRatio.split(':').map(Number)
    if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
      return Math.max(0.45, Math.min(2.4, Math.round((w / h) * 10000) / 10000))
    }
  }
  if (typeof rawRatio === 'string' && rawRatio.includes('/')) {
    const [w, h] = rawRatio.split('/').map(Number)
    if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
      return Math.max(0.45, Math.min(2.4, Math.round((w / h) * 10000) / 10000))
    }
  }
  return fallback
}

function detectMediaFiles(detectedFiles) {
  let cover = null
  let thumb = null
  let video = null
  const inputs = []

  for (const rel of detectedFiles) {
    const lower = rel.toLowerCase()
    const ext = extname(lower)
    if (lower.startsWith('inputs/')) {
      if (IMAGE_EXTS.has(ext) || VIDEO_EXTS.has(ext)) inputs.push(rel)
      continue
    }
    if (lower.startsWith('thumb.') && IMAGE_EXTS.has(ext)) {
      thumb = rel
    } else if (lower.startsWith('cover.') && IMAGE_EXTS.has(ext)) {
      cover = rel
    } else if (!video && VIDEO_EXTS.has(ext)) {
      video = rel
    } else if (!cover && IMAGE_EXTS.has(ext)) {
      cover = rel
    }
  }
  inputs.sort()
  return { cover, thumb, video, inputs }
}

/**
 * Normalize a material.json manifest + directory contents into a canonical catalog record.
 * Supports self-contained drop-in folders with minimal or full metadata.
 */
export function normalizeMaterialManifest(raw, { kindHint, folderName, bundleRelDir, detectedFiles = [] }) {
  const obj = raw && typeof raw === 'object' ? raw : {}
  const detected = detectMediaFiles(detectedFiles)
  const inferredKind =
    SUPPORTED_KINDS.has(obj.kind) ? obj.kind
      : SUPPORTED_KINDS.has(kindHint) ? kindHint
        : detected.video ? 'video' : 'image'

  const id = SAFE_ID_RE.test(String(obj.id || ''))
    ? String(obj.id)
    : sanitizeMaterialId(folderName, inferredKind)

  const coverRel =
    typeof obj.cover === 'string' && obj.cover.trim()
      ? obj.cover.trim().replace(/\\/g, '/')
      : detected.cover
  const thumbRel =
    typeof obj.thumb === 'string' && obj.thumb.trim()
      ? obj.thumb.trim().replace(/\\/g, '/')
      : detected.thumb
  const videoRel =
    typeof obj.video === 'string' && obj.video.trim()
      ? obj.video.trim().replace(/\\/g, '/')
      : detected.video

  const coverPath = coverRel ? resolveInsideBundle(bundleRelDir, coverRel) : null
  const thumbPath = thumbRel ? resolveInsideBundle(bundleRelDir, thumbRel) : null
  const videoPath = videoRel ? resolveInsideBundle(bundleRelDir, videoRel) : null

  const rawInputs = obj.inputs && typeof obj.inputs === 'object' ? obj.inputs : {}
  const declaredRefs = Array.isArray(rawInputs.referenceImages)
    ? rawInputs.referenceImages
    : Array.isArray(obj.referenceImages)
      ? obj.referenceImages
      : detected.inputs
  const inputPaths = declaredRefs
    .map((p) => resolveInsideBundle(bundleRelDir, String(p || '')))
    .filter(Boolean)

  const firstFramePath = rawInputs.firstFrame
    ? resolveInsideBundle(bundleRelDir, String(rawInputs.firstFrame))
    : null
  const lastFramePath = rawInputs.lastFrame
    ? resolveInsideBundle(bundleRelDir, String(rawInputs.lastFrame))
    : null

  const aspectRatio = parseAspectRatio(
    obj.aspectRatio ?? rawInputs.params?.ratio ?? obj.ratioLabel,
    inferredKind === 'video' ? 16 / 9 : 1,
  )
  const ratioLabel =
    typeof obj.ratioLabel === 'string' && obj.ratioLabel.trim()
      ? obj.ratioLabel.trim()
      : aspectLabelFromNumber(aspectRatio)

  const rawSource = obj.source && typeof obj.source === 'object' ? obj.source : {}
  const provider = String(rawSource.provider || 'local').trim() || 'local'
  const collection = String(rawSource.collection || provider).trim() || provider
  const sourceLabel = String(rawSource.label || (provider === 'local' ? '本地新增' : collection)).trim()

  const title = String(obj.title || obj.titleZh || folderName || id).trim().slice(0, 160)
  const titleZh = String(obj.titleZh || obj.title || folderName || id).trim().slice(0, 160)
  const category = sanitizeMaterialId(obj.category || 'general', 'general')
  const categoryLabel = String(obj.categoryLabel || obj.category || '精选素材').trim().slice(0, 60)

  const tags = Array.isArray(obj.tags)
    ? [...new Set(obj.tags.map((t) => String(t || '').trim()).filter(Boolean))].slice(0, 16)
    : []

  const prompt = String(rawInputs.prompt ?? obj.prompt ?? '').trim()
  const promptZh = String(rawInputs.promptZh ?? obj.promptZh ?? prompt).trim()

  const params = rawInputs.params && typeof rawInputs.params === 'object' ? rawInputs.params : {}
  const durationSec =
    typeof obj.durationSec === 'number' && Number.isFinite(obj.durationSec)
      ? obj.durationSec
      : typeof params.duration === 'number' && Number.isFinite(params.duration)
        ? params.duration
        : null

  const remixTarget =
    obj.remixTarget && typeof obj.remixTarget === 'object'
      ? obj.remixTarget
      : inferredKind === 'video'
        ? { kind: 'video', plugin: '@local/ai-video', action: 'aivideo-remix' }
        : inferredKind === 'listing'
          ? { kind: 'listing', plugin: '@local-ecom/amazon-listing', action: 'deferred' }
          : { kind: 'image', plugin: '@local/canvas-studio', action: 'canvas-remix' }

  const now = new Date().toISOString()

  return {
    schemaVersion: MATERIAL_SCHEMA_VERSION,
    id,
    kind: inferredKind,
    bundleDir: bundleRelDir,
    title,
    titleZh,
    subtitle: String(obj.subtitle || `${categoryLabel} · ${sourceLabel}`).trim().slice(0, 160),
    category,
    categoryLabel,
    tags,
    source: {
      provider,
      collection,
      label: sourceLabel,
      ...(rawSource.originalId ? { originalId: String(rawSource.originalId) } : {}),
      ...(rawSource.author ? { author: String(rawSource.author) } : {}),
      ...(rawSource.url ? { url: String(rawSource.url) } : {}),
    },
    aspectRatio,
    ratioLabel,
    durationSec,
    resolution: obj.resolution ? String(obj.resolution) : params.resolution ? String(params.resolution) : null,
    coverPath,
    thumbPath: thumbPath || coverPath,
    videoPath,
    inputPaths,
    firstFramePath,
    lastFramePath,
    inputs: {
      prompt,
      promptZh,
      mode: String(rawInputs.mode || (inferredKind === 'video' ? 'reference' : 'image')),
      referenceImages: inputPaths,
      ...(firstFramePath ? { firstFrame: firstFramePath } : {}),
      ...(lastFramePath ? { lastFrame: lastFramePath } : {}),
      params: {
        ...(durationSec ? { duration: durationSec } : {}),
        ratio: String(params.ratio || ratioLabel),
        ...(params.resolution || obj.resolution ? { resolution: String(params.resolution || obj.resolution) } : {}),
        generateAudio: params.generateAudio !== false,
        ...(params.model ? { model: String(params.model) } : {}),
      },
    },
    remixTarget,
    createdAt: typeof obj.createdAt === 'string' && obj.createdAt ? obj.createdAt : now,
    updatedAt: typeof obj.updatedAt === 'string' && obj.updatedAt ? obj.updatedAt : now,
  }
}
