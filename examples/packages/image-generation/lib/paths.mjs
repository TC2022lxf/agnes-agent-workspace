import { extname, posix } from 'node:path'

export const DEFAULT_OUTPUT_DIR = 'generated-images'

export function extForImageMime(mimeType) {
  switch ((mimeType ?? '').toLowerCase()) {
    case 'image/jpeg':
      return '.jpg'
    case 'image/webp':
      return '.webp'
    default:
      return '.png'
  }
}

/**
 * Validates and normalizes a workspace-relative path using POSIX separators.
 * Rejects absolute paths, drive letters, UNC paths, NUL bytes, and parent (`..`) traversal.
 */
export function normalizeWorkspaceRelativePath(raw, label = 'path') {
  if (typeof raw !== 'string') {
    throw new TypeError(`${label} must be a non-empty string`)
  }
  const trimmed = raw.trim()
  if (!trimmed) {
    throw new TypeError(`${label} must not be empty`)
  }
  if (trimmed.includes('\0') || /[\r\n]/.test(trimmed)) {
    throw new TypeError(`${label} contains invalid control characters`)
  }
  const slashNormalized = trimmed.replaceAll('\\', '/')
  if (
    slashNormalized.startsWith('/') ||
    /^[A-Za-z]:/.test(slashNormalized) ||
    /^[a-z][a-z0-9+.-]*:\/\//i.test(slashNormalized)
  ) {
    throw new Error(`${label} must be a relative path inside the workspace: ${trimmed}`)
  }
  const cleaned = posix.normalize(slashNormalized).replace(/^\.\//, '').replace(/\/+$/, '')
  if (!cleaned || cleaned === '.' || cleaned === '..' || cleaned.startsWith('../')) {
    throw new Error(`${label} escapes the workspace boundary: ${trimmed}`)
  }
  const segments = cleaned.split('/')
  if (segments.some((seg) => seg === '..' || seg === '')) {
    throw new Error(`${label} escapes the workspace boundary: ${trimmed}`)
  }
  return cleaned
}

export function slugifyPrompt(prompt, maxLength = 36) {
  const ascii = String(prompt ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLength)
    .replace(/-+$/g, '')
  return ascii || 'image'
}

export function formatUtcTimestamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0')
  return [
    date.getUTCFullYear(),
    pad(date.getUTCMonth() + 1),
    pad(date.getUTCDate()),
    '-',
    pad(date.getUTCHours()),
    pad(date.getUTCMinutes()),
    pad(date.getUTCSeconds()),
  ].join('')
}

/**
 * Resolves the workspace-relative output path for the i-th generated image in a batch.
 */
export function buildOutputRelativePath({
  outputPath,
  outputDir,
  prompt,
  mimeType,
  index,
  total,
  now = new Date(),
}) {
  const ext = extForImageMime(mimeType)
  if (outputPath) {
    const clean = normalizeWorkspaceRelativePath(outputPath, 'output_path')
    const currentExt = extname(clean)
    const stem = currentExt ? clean.slice(0, -currentExt.length) : clean
    const resolvedExt = ['.png', '.jpg', '.jpeg', '.webp'].includes(currentExt.toLowerCase())
      ? currentExt.toLowerCase() === '.jpeg'
        ? '.jpg'
        : currentExt.toLowerCase()
      : ext
    if (total <= 1) {
      return `${stem}${resolvedExt}`
    }
    return `${stem}-${index + 1}${resolvedExt}`
  }

  const cleanDir = normalizeWorkspaceRelativePath(outputDir || DEFAULT_OUTPUT_DIR, 'output_dir')
  const stamp = formatUtcTimestamp(now)
  const slug = slugifyPrompt(prompt)
  const suffix = total > 1 ? `-${index + 1}` : ''
  return `${cleanDir}/${stamp}-${slug}${suffix}${ext}`
}
