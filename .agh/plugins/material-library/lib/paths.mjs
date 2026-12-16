import { extname, posix, relative, resolve, sep } from 'node:path'

export const MATERIALS_ROOT_DIR = 'materials'

export const MEDIA_MIME_BY_EXT = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
}

export const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.avif', '.gif'])
export const VIDEO_EXTS = new Set(['.mp4', '.mov', '.webm'])

export function resolveWorkspaceRoot(ctx) {
  const root = ctx?.session?.workspaceRoot || ctx?.cwd || process.env.AGNES_WORKSPACE || process.cwd()
  if (!root) throw new Error('workspace is unavailable')
  return resolve(root)
}

export function isSafeMaterialsRelativePath(rawPath) {
  if (typeof rawPath !== 'string') return false
  const normalized = rawPath.trim().replace(/\\/g, '/')
  if (!normalized || normalized.length > 512) return false
  if (normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized) || normalized.includes('\0')) return false
  const segs = normalized.split('/')
  if (segs.some((s) => !s || s === '.' || s === '..')) return false
  return segs[0] === MATERIALS_ROOT_DIR && segs.length >= 2
}

export function resolveInsideMaterials(root, relPath) {
  const normalized = String(relPath || '').trim().replace(/\\/g, '/')
  if (!isSafeMaterialsRelativePath(normalized)) {
    throw new Error(`PATH_OUTSIDE_MATERIALS: "${String(relPath || '')}"`)
  }
  const materialsRoot = resolve(root, MATERIALS_ROOT_DIR)
  const abs = resolve(root, normalized)
  const rel = relative(materialsRoot, abs)
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || rel.startsWith('../')) {
    throw new Error(`PATH_OUTSIDE_MATERIALS: "${normalized}"`)
  }
  return abs
}

export function resolveInsideBundle(bundleDirRel, subPath) {
  if (typeof subPath !== 'string') return null
  const raw = subPath.trim().replace(/\\/g, '/')
  if (!raw || raw.startsWith('/') || /^[A-Za-z]:/.test(raw) || raw.includes('\0')) return null
  const segs = raw.split('/')
  if (segs.some((s) => !s || s === '.' || s === '..')) return null
  const joined = posix.join(bundleDirRel.replace(/\\/g, '/'), ...segs)
  return isSafeMaterialsRelativePath(joined) ? joined : null
}

export function mimeForPath(filePath) {
  return MEDIA_MIME_BY_EXT[extname(String(filePath || '')).toLowerCase()] || 'application/octet-stream'
}
