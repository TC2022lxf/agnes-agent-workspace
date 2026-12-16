import { relative, resolve, sep } from 'node:path'

export function resolveWorkspaceRoot(ctx) {
  const root = ctx?.session?.workspaceRoot || ctx?.cwd || process.env.AGNES_WORKSPACE || process.cwd()
  if (!root) throw new Error('workspace is unavailable')
  return resolve(root)
}

export function resolveInside(root, relPath) {
  const raw = String(relPath || '').trim().replace(/\\/g, '/')
  if (!raw || raw.startsWith('/') || /^[A-Za-z]:/.test(raw)) throw new Error('path must stay inside the workspace')
  const abs = resolve(root, raw)
  const rel = relative(resolve(root), abs)
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || rel.startsWith('../')) {
    throw new Error('path must stay inside the workspace')
  }
  return abs
}

export function sniffImageMime(bytes) {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50) return 'image/png'
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8) return 'image/jpeg'
  if (bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp'
  return ''
}
