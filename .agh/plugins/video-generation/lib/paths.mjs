import { extname, posix } from 'node:path'

export function normalizeWorkspaceRelativePath(raw, label = 'path') {
  if (typeof raw !== 'string') throw new TypeError(`${label} must be a non-empty string`)
  const trimmed = raw.trim()
  if (!trimmed) throw new TypeError(`${label} must not be empty`)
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
  if (cleaned.split('/').some((seg) => seg === '..' || seg === '')) {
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
  return ascii || 'video'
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

export function buildVideoOutputPath({ outputPath, outputDir, prompt, now = new Date() }) {
  if (outputPath) {
    const clean = normalizeWorkspaceRelativePath(outputPath, 'output_path')
    const currentExt = extname(clean).toLowerCase()
    const stem = currentExt ? clean.slice(0, -currentExt.length) : clean
    return `${stem}.mp4`
  }
  const cleanDir = normalizeWorkspaceRelativePath(outputDir || 'generated-videos', 'output_dir')
  return `${cleanDir}/${formatUtcTimestamp(now)}-${slugifyPrompt(prompt)}.mp4`
}
