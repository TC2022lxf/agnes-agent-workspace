import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, extname, relative, resolve, sep } from 'node:path'

export const CANVAS_ROOT_DIR = '.agh/canvases'
export const MAX_ITEMS = 200
export const MAX_EDGES = 400
const MAX_INLINE_IMAGE_BYTES = 320 * 1024
const MAX_TOTAL_INLINE_BYTES = 640 * 1024
const MAX_HTML_PREVIEW_BYTES = 256 * 1024
const MAX_ASSET_FILE_BYTES = 16 * 1024 * 1024
const DEFAULT_ASSET_CHUNK_BYTES = 512 * 1024
const PREVIEW_MAX_EDGE = 720
const PREVIEW_TARGET_BYTES = 480 * 1024
const ASSET_BYTE_CACHE_TTL_MS = 20_000
const ASSET_BYTE_CACHE_MAX = 6
/** Reused across chunked reads of the same original so parallel thumbnail requests share one disk read. */
const assetByteCache = new Map()
const assetByteInflight = new Map()
const MAX_UPLOAD_BYTES = 8 * 1024 * 1024

const SAFE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/
const IMAGE_MIME_BY_EXT = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
}
const EXT_BY_UPLOAD_MIME = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'text/html': '.html',
  'text/markdown': '.md',
  'text/plain': '.txt',
}

export function assertSafeCanvasId(canvasId) {
  if (typeof canvasId !== 'string' || !SAFE_ID_RE.test(canvasId)) {
    throw new Error(`INVALID_CANVAS_ID: "${String(canvasId ?? '')}" must match ${SAFE_ID_RE}`)
  }
  return canvasId
}

export function isSafeWorkspacePath(rawPath) {
  if (typeof rawPath !== 'string') return false
  const trimmed = rawPath.trim()
  if (!trimmed || trimmed.length > 512) return false
  if (trimmed.startsWith('/') || trimmed.startsWith('\\') || /^[A-Za-z]:/.test(trimmed)) return false
  if (trimmed.includes('\0') || trimmed.includes('\\')) return false
  const segs = trimmed.split('/')
  return !segs.some((s) => s === '' || s === '.' || s === '..')
}

export function sanitizeSlug(raw, fallback = 'canvas') {
  const cleaned = String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  return cleaned && SAFE_ID_RE.test(cleaned) ? cleaned : `${fallback}-${Date.now().toString(36)}`
}

/** Pure binary header parser for PNG, JPEG, GIF, and WebP dimensions. */
export function parseImageDimensions(bytes, mimeType) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes)
  if (buf.length < 16) return null

  // Detect by magic bytes first: files are often mislabeled (e.g. JPEG saved as .png)
  const isPng = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47
  const isJpeg = buf[0] === 0xff && buf[1] === 0xd8
  const isGif = buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46
  const isWebp = buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP'
  const known = isPng || isJpeg || isGif || isWebp
  if (isPng || (!known && mimeType === 'image/png')) {
    if (buf.length >= 24) {
      return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) }
    }
    return null
  }

  if (isGif || (!known && mimeType === 'image/gif')) {
    if (buf.length >= 10) {
      return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) }
    }
    return null
  }

  if (isWebp || (!known && mimeType === 'image/webp')) {
    const chunk = buf.toString('ascii', 12, 16)
    if (chunk === 'VP8X' && buf.length >= 30) {
      const w = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16))
      const h = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16))
      return { width: w, height: h }
    }
    if (chunk === 'VP8 ' && buf.length >= 30) {
      return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff }
    }
    if (chunk === 'VP8L' && buf.length >= 25) {
      const b0 = buf[21]
      const b1 = buf[22]
      const b2 = buf[23]
      const b3 = buf[24]
      const w = 1 + (((b1 & 0x3f) << 8) | b0)
      const h = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6))
      return { width: w, height: h }
    }
    return null
  }

  if (isJpeg || (!known && mimeType === 'image/jpeg')) {
    let i = 2
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) {
        i += 1
        continue
      }
      const marker = buf[i + 1]
      if (marker === 0xd9 || marker === 0xda) break
      if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2 || marker === 0xc3) {
        return { width: buf.readUInt16BE(i + 7), height: buf.readUInt16BE(i + 5) }
      }
      const segLen = buf.readUInt16BE(i + 2)
      if (segLen < 2) break
      i += 2 + segLen
    }
  }
  return null
}

export function createContainedWorkspaceFs(workspaceRoot) {
  const root = resolve(workspaceRoot)
  const resolveInside = (relPath) => {
    if (relPath === '' || relPath === '.') return root
    if (!isSafeWorkspacePath(relPath)) {
      throw new Error(`PATH_OUTSIDE_WORKSPACE: "${String(relPath)}"`)
    }
    const target = resolve(root, relPath)
    if (target !== root && !target.startsWith(`${root}${sep}`)) {
      throw new Error(`PATH_OUTSIDE_WORKSPACE: "${relPath}"`)
    }
    return target
  }

  return {
    root,
    async read(relPath) {
      const target = resolveInside(relPath)
      return new Uint8Array(await readFile(target))
    },
    async readText(relPath) {
      const target = resolveInside(relPath)
      return readFile(target, 'utf8')
    },
    async write(relPath, content) {
      const target = resolveInside(relPath)
      await mkdir(dirname(target), { recursive: true })
      await writeFile(target, content)
    },
    async remove(relPath) {
      const target = resolveInside(relPath)
      await rm(target, { recursive: true, force: true })
    },
    async exists(relPath) {
      try {
        const target = resolveInside(relPath)
        await stat(target)
        return true
      } catch {
        return false
      }
    },
    async statFile(relPath) {
      const target = resolveInside(relPath)
      const st = await stat(target)
      return { size: st.size, isFile: st.isFile() }
    },
    async listDir(relPath) {
      try {
        const target = resolveInside(relPath)
        const entries = await readdir(target, { withFileTypes: true })
        return entries.map((e) => ({
          name: e.name,
          isDirectory: e.isDirectory(),
          isFile: e.isFile(),
          path: relPath && relPath !== '.' ? `${relPath}/${e.name}` : e.name,
        }))
      } catch {
        return []
      }
    },
    relativePath(absPath) {
      return relative(root, absPath).replace(/\\/g, '/')
    },
  }
}

async function readTextFromFs(fs, relPath) {
  if (typeof fs.readText === 'function') {
    return fs.readText(relPath)
  }
  const bytes = await fs.read(relPath)
  return new TextDecoder().decode(bytes)
}

async function writeTextToFs(fs, relPath, text) {
  if (typeof fs.write === 'function') {
    await fs.write(relPath, typeof text === 'string' ? new TextEncoder().encode(text) : text)
    return
  }
  throw new Error('FS_WRITE_UNAVAILABLE')
}

export function canvasFilePath(canvasId) {
  assertSafeCanvasId(canvasId)
  return `${CANVAS_ROOT_DIR}/${canvasId}.json`
}

function clampFinite(val, fallback) {
  const n = Number(val)
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : fallback
}

export function normalizeItem(raw, idx = 0) {
  const kind =
    raw?.kind === 'image' || raw?.kind === 'html' || raw?.kind === 'group' ? raw.kind : 'note'
  const id =
    typeof raw?.id === 'string' && raw.id.trim()
      ? raw.id.trim().slice(0, 80)
      : `${kind}-${idx + 1}-${Date.now().toString(36)}`
  const defaultDims =
    kind === 'html'
      ? { w: 460, h: 560 }
      : kind === 'image'
        ? { w: 320, h: 360 }
        : kind === 'group'
          ? { w: 760, h: 520 }
          : { w: 320, h: 240 }

  const item = {
    id,
    kind,
    title:
      typeof raw?.title === 'string' && raw.title.trim()
        ? raw.title.trim().slice(0, 140)
        : kind === 'group'
          ? 'Group'
          : 'Artboard',
    x: clampFinite(raw?.x, 80 + (idx % 4) * 360),
    y: clampFinite(raw?.y, 80 + Math.floor(idx / 4) * 400),
    width: Math.max(180, clampFinite(raw?.width, defaultDims.w)),
    height: Math.max(120, clampFinite(raw?.height, defaultDims.h)),
  }

  if (typeof raw?.parentId === 'string' && raw.parentId.trim()) {
    item.parentId = raw.parentId.trim().slice(0, 80)
  }
  if (typeof raw?.path === 'string' && isSafeWorkspacePath(raw.path)) {
    item.path = raw.path.trim()
  }
  if (typeof raw?.content === 'string') {
    item.content = raw.content.slice(0, 32000)
  }
  if (typeof raw?.badge === 'string' && raw.badge.trim()) {
    item.badge = raw.badge.trim().slice(0, 40)
  }
  if (typeof raw?.prompt === 'string' && raw.prompt.trim()) {
    item.prompt = raw.prompt.trim().slice(0, 4000)
  }
  if (typeof raw?.color === 'string' && raw.color.trim()) {
    item.color = raw.color.trim().slice(0, 32)
  }
  if (Array.isArray(raw?.sourceIds)) {
    const clean = [
      ...new Set(
        raw.sourceIds
          .filter((s) => typeof s === 'string' && s.trim())
          .map((s) => s.trim().slice(0, 80)),
      ),
    ].slice(0, 12)
    if (clean.length > 0) item.sourceIds = clean
  }
  if (raw?.hidden === true) {
    item.hidden = true
  }
  return item
}

export function syncEdgesFromItems(items, explicitEdges = []) {
  const validIds = new Set(items.map((i) => i.id))
  const edgeMap = new Map()

  for (const edge of Array.isArray(explicitEdges) ? explicitEdges : []) {
    if (!edge || typeof edge !== 'object') continue
    const source = typeof edge.source === 'string' ? edge.source.trim() : ''
    const target = typeof edge.target === 'string' ? edge.target.trim() : ''
    if (!source || !target || source === target || !validIds.has(source) || !validIds.has(target)) {
      continue
    }
    const id =
      typeof edge.id === 'string' && edge.id.trim()
        ? edge.id.trim().slice(0, 120)
        : `edge:${source}->${target}`
    edgeMap.set(`${source}->${target}`, {
      id,
      source,
      target,
      ...(typeof edge.label === 'string' && edge.label.trim()
        ? { label: edge.label.trim().slice(0, 60) }
        : {}),
    })
  }

  for (const item of items) {
    if (!Array.isArray(item.sourceIds)) continue
    for (const src of item.sourceIds) {
      if (!validIds.has(src) || src === item.id) continue
      const key = `${src}->${item.id}`
      if (!edgeMap.has(key)) {
        edgeMap.set(key, {
          id: `lineage:${src}->${item.id}`,
          source: src,
          target: item.id,
          label: 'derived',
        })
      }
    }
  }

  return [...edgeMap.values()].slice(0, MAX_EDGES)
}

function normalizeSessionId(raw) {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim().slice(0, 128)
  return trimmed || undefined
}

export function createEmptyCanvas(canvasId, title, sessionId) {
  assertSafeCanvasId(canvasId)
  const cleanSessionId = normalizeSessionId(sessionId)
  return {
    schemaVersion: 1,
    canvasId,
    title: typeof title === 'string' && title.trim() ? title.trim().slice(0, 120) : canvasId,
    ...(cleanSessionId ? { sessionId: cleanSessionId } : {}),
    revision: 1,
    updatedAt: new Date().toISOString(),
    viewport: { x: 40, y: 40, zoom: 0.85 },
    items: [],
    edges: [],
  }
}

export async function readCanvas(fs, canvasId) {
  const filePath = canvasFilePath(canvasId)
  const raw = await readTextFromFs(fs, filePath)
  const parsed = JSON.parse(raw)
  const cleanSessionId = normalizeSessionId(parsed.sessionId ?? parsed.boundChatId)
  const items = Array.isArray(parsed.items)
    ? parsed.items.slice(0, MAX_ITEMS).map((it, idx) => normalizeItem(it, idx))
    : []
  const edges = syncEdgesFromItems(items, parsed.edges)
  return {
    schemaVersion: 1,
    canvasId,
    title:
      typeof parsed.title === 'string' && parsed.title.trim() ? parsed.title.trim() : canvasId,
    ...(cleanSessionId ? { sessionId: cleanSessionId } : {}),
    revision: Number.isInteger(parsed.revision) && parsed.revision >= 1 ? parsed.revision : 1,
    updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
    viewport: {
      x: clampFinite(parsed?.viewport?.x, 40),
      y: clampFinite(parsed?.viewport?.y, 40),
      zoom: Math.min(2, Math.max(0.15, clampFinite(parsed?.viewport?.zoom, 0.85))),
    },
    items,
    edges,
  }
}

export async function writeCanvas(fs, canvas) {
  assertSafeCanvasId(canvas.canvasId)
  const cleanSessionId = normalizeSessionId(canvas.sessionId ?? canvas.boundChatId)
  const items = (Array.isArray(canvas.items) ? canvas.items : [])
    .slice(0, MAX_ITEMS)
    .map((it, idx) => normalizeItem(it, idx))
  const edges = syncEdgesFromItems(items, canvas.edges)
  const next = {
    schemaVersion: 1,
    canvasId: canvas.canvasId,
    title:
      typeof canvas.title === 'string' && canvas.title.trim()
        ? canvas.title.trim().slice(0, 120)
        : canvas.canvasId,
    ...(cleanSessionId ? { sessionId: cleanSessionId } : {}),
    revision: Number.isInteger(canvas.revision) && canvas.revision >= 1 ? canvas.revision : 1,
    updatedAt: new Date().toISOString(),
    viewport: {
      x: clampFinite(canvas?.viewport?.x, 40),
      y: clampFinite(canvas?.viewport?.y, 40),
      zoom: Math.min(2, Math.max(0.15, clampFinite(canvas?.viewport?.zoom, 0.85))),
    },
    items,
    edges,
  }
  await writeTextToFs(fs, canvasFilePath(canvas.canvasId), `${JSON.stringify(next, null, 2)}\n`)
  return next
}

export async function listCanvases(workspaceFs) {
  const entries = await workspaceFs.listDir(CANVAS_ROOT_DIR)
  const summaries = []
  for (const entry of entries) {
    if (!entry.isFile || !entry.name.endsWith('.json')) continue
    const canvasId = entry.name.slice(0, -5)
    if (!SAFE_ID_RE.test(canvasId)) continue
    try {
      const canvas = await readCanvas(workspaceFs, canvasId)
      summaries.push({
        canvasId: canvas.canvasId,
        title: canvas.title,
        ...(canvas.sessionId ? { sessionId: canvas.sessionId } : {}),
        revision: canvas.revision,
        updatedAt: canvas.updatedAt,
        itemCount: canvas.items.length,
        edgeCount: canvas.edges.length,
      })
    } catch {
      // Skip unreadable/corrupt json files gracefully
    }
  }
  summaries.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
  return summaries
}

export async function discoverWorkspaceAssets(workspaceFs) {
  const drafts = []
  const draftDirs = await workspaceFs.listDir('ecom/drafts')
  for (const entry of draftDirs) {
    if (!entry.isDirectory || !SAFE_ID_RE.test(entry.name)) continue
    const draftPath = `ecom/drafts/${entry.name}/draft.json`
    try {
      const raw = await readTextFromFs(workspaceFs, draftPath)
      const parsed = JSON.parse(raw)
      const previewPath = `ecom/drafts/${entry.name}/amazon-preview.html`
      const hasPreviewHtml = await workspaceFs.exists(previewPath)
      const images = Array.isArray(parsed.images) ? parsed.images : []
      drafts.push({
        draftId: entry.name,
        title: typeof parsed.title === 'string' ? parsed.title : entry.name,
        brand: typeof parsed.brand === 'string' ? parsed.brand : '',
        revision: Number(parsed.revision) || 1,
        hasPreviewHtml,
        imageCount: images.length,
        generatedImageCount: images.filter((i) => i?.path && isSafeWorkspacePath(i.path)).length,
      })
    } catch {
      // ignore non-draft folders
    }
  }

  const generatedImages = []
  const imgEntries = await workspaceFs.listDir('generated-images')
  for (const entry of imgEntries) {
    if (!entry.isFile) continue
    const ext = extname(entry.name).toLowerCase()
    if (!IMAGE_MIME_BY_EXT[ext]) continue
    let size = 0
    try {
      if (typeof workspaceFs.statFile === 'function') {
        const st = await workspaceFs.statFile(`generated-images/${entry.name}`)
        size = st.size
      } else {
        const bytes = await workspaceFs.read(`generated-images/${entry.name}`)
        size = bytes.byteLength
      }
    } catch {
      // ignore
    }
    generatedImages.push({
      path: `generated-images/${entry.name}`,
      name: entry.name,
      bytes: size,
    })
  }

  return { drafts, generatedImages }
}

export async function hydrateCanvasPreviews(workspaceFs, canvas) {
  const imagePreviews = {}
  const imageMeta = {}
  const htmlPreviews = {}
  let totalBytes = 0

  for (const item of canvas.items) {
    if (!item.path || !isSafeWorkspacePath(item.path)) continue
    if (item.kind === 'image' && !imageMeta[item.path]) {
      const ext = extname(item.path).toLowerCase()
      const mime = IMAGE_MIME_BY_EXT[ext]
      if (!mime) continue
      try {
        const bytes = await workspaceFs.read(item.path)
        const dims = parseImageDimensions(bytes, mime)
        const canInline =
          bytes.byteLength <= MAX_INLINE_IMAGE_BYTES &&
          totalBytes + bytes.byteLength <= MAX_TOTAL_INLINE_BYTES
        imageMeta[item.path] = {
          mimeType: mime,
          bytes: bytes.byteLength,
          ...(dims ? { width: dims.width, height: dims.height } : {}),
          inline: canInline,
        }
        if (canInline) {
          totalBytes += bytes.byteLength
          imagePreviews[item.path] = `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`
        }
      } catch {
        // missing file is handled cleanly by client placeholder
      }
    } else if (item.kind === 'html' && !htmlPreviews[item.path]) {
      try {
        const bytes = await workspaceFs.read(item.path)
        if (bytes.byteLength > MAX_HTML_PREVIEW_BYTES) continue
        if (totalBytes + bytes.byteLength > MAX_TOTAL_INLINE_BYTES + MAX_HTML_PREVIEW_BYTES) continue
        totalBytes += bytes.byteLength
        htmlPreviews[item.path] = new TextDecoder().decode(bytes)
      } catch {
        // missing html preview
      }
    }
  }

  return { imagePreviews, imageMeta, htmlPreviews }
}

function rememberAssetBytes(path, bytes) {
  assetByteCache.set(path, { bytes, at: Date.now() })
  if (assetByteCache.size <= ASSET_BYTE_CACHE_MAX) return
  let oldestPath = null
  let oldestAt = Infinity
  for (const [key, entry] of assetByteCache) {
    if (entry.at < oldestAt) {
      oldestAt = entry.at
      oldestPath = key
    }
  }
  if (oldestPath) assetByteCache.delete(oldestPath)
}

async function readAssetBytes(workspaceFs, path) {
  const cached = assetByteCache.get(path)
  if (cached && Date.now() - cached.at < ASSET_BYTE_CACHE_TTL_MS) {
    cached.at = Date.now()
    return cached.bytes
  }
  const pending = assetByteInflight.get(path)
  if (pending) return pending
  const task = workspaceFs
    .read(path)
    .then((bytes) => {
      rememberAssetBytes(path, bytes)
      return bytes
    })
    .finally(() => {
      assetByteInflight.delete(path)
    })
  assetByteInflight.set(path, task)
  return task
}

const require = createRequire(import.meta.url)
let sharpLoader

function loadSharp() {
  if (sharpLoader) return sharpLoader
  try {
    sharpLoader = require('sharp')
  } catch {
    sharpLoader = null
  }
  return sharpLoader
}

function previewFilePath(sourcePath, bytes) {
  const head = Buffer.from(bytes.subarray(0, 64))
  const tail = Buffer.from(bytes.subarray(Math.max(0, bytes.byteLength - 64)))
  const hash = createHash('sha256')
    .update(sourcePath)
    .update('\0')
    .update(String(bytes.byteLength))
    .update(head)
    .update(tail)
    .digest('hex')
    .slice(0, 32)
  return `.agh/canvases/.previews/${hash}.jpg`
}

/**
 * One JPEG that fits a single service response. The original file stays on disk.
 */
export async function readPreviewAsset(workspaceFs, sourcePath, bytes, mimeType) {
  const cachePath = previewFilePath(sourcePath, bytes)
  try {
    const cached = await workspaceFs.read(cachePath)
    if (cached.byteLength > 0 && cached.byteLength <= PREVIEW_TARGET_BYTES) {
      const dims = parseImageDimensions(bytes, mimeType)
      return {
        path: sourcePath,
        mimeType: 'image/jpeg',
        preview: true,
        totalBytes: cached.byteLength,
        originalBytes: bytes.byteLength,
        offset: 0,
        length: cached.byteLength,
        done: true,
        base64: Buffer.from(cached).toString('base64'),
        ...(dims ? { width: dims.width, height: dims.height } : {}),
      }
    }
  } catch {
    // Cache miss is the first open of this file.
  }

  const sharp = loadSharp()
  if (!sharp) {
    if (bytes.byteLength <= PREVIEW_TARGET_BYTES) {
      const dims = parseImageDimensions(bytes, mimeType)
      return {
        path: sourcePath,
        mimeType,
        preview: true,
        totalBytes: bytes.byteLength,
        originalBytes: bytes.byteLength,
        offset: 0,
        length: bytes.byteLength,
        done: true,
        base64: Buffer.from(bytes).toString('base64'),
        ...(dims ? { width: dims.width, height: dims.height } : {}),
      }
    }
    throw new Error('PREVIEW_ENCODER_MISSING: install sharp next to the Agnes home to build canvas previews')
  }
  let quality = 78
  let encoded = await sharp(Buffer.from(bytes), { failOn: 'none' })
    .rotate()
    .resize({ width: PREVIEW_MAX_EDGE, height: PREVIEW_MAX_EDGE, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality, mozjpeg: true })
    .toBuffer()
  while (encoded.byteLength > PREVIEW_TARGET_BYTES && quality > 40) {
    quality -= 12
    encoded = await sharp(Buffer.from(bytes), { failOn: 'none' })
      .rotate()
      .resize({ width: PREVIEW_MAX_EDGE, height: PREVIEW_MAX_EDGE, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality, mozjpeg: true })
      .toBuffer()
  }
  if (encoded.byteLength > 700 * 1024) {
    throw new Error(`PREVIEW_TOO_LARGE: ${encoded.byteLength} bytes`)
  }
  try {
    await workspaceFs.write(cachePath, encoded)
  } catch {
    // The response still carries the preview when the cache directory cannot be written.
  }
  const dims = parseImageDimensions(bytes, mimeType)
  return {
    path: sourcePath,
    mimeType: 'image/jpeg',
    preview: true,
    totalBytes: encoded.byteLength,
    originalBytes: bytes.byteLength,
    offset: 0,
    length: encoded.byteLength,
    done: true,
    base64: encoded.toString('base64'),
    ...(dims ? { width: dims.width, height: dims.height } : {}),
  }
}

/**
 * Chunked original asset reader: safely streams any workspace image/HTML up to 16 MiB
 * in <= 540 KiB chunks so every response stays strictly under the 1 MiB service ceiling.
 * `preview: true` returns one compressed JPEG for the board instead of the original.
 */
export async function readAssetChunk(
  workspaceFs,
  { path, offset = 0, chunkBytes = DEFAULT_ASSET_CHUNK_BYTES, preview = false },
) {
  if (!isSafeWorkspacePath(path)) {
    throw new Error(`INVALID_ASSET_PATH: "${String(path ?? '')}"`)
  }
  const cleanPath = path.trim()
  const ext = extname(cleanPath).toLowerCase()
  const mimeType =
    IMAGE_MIME_BY_EXT[ext] ||
    (ext === '.html' || ext === '.htm'
      ? 'text/html'
      : ext === '.md'
        ? 'text/markdown'
        : ext === '.txt'
          ? 'text/plain'
          : null)
  if (!mimeType) {
    throw new Error(`UNSUPPORTED_ASSET_TYPE: "${cleanPath}"`)
  }
  const bytes = await readAssetBytes(workspaceFs, cleanPath)
  if (bytes.byteLength > MAX_ASSET_FILE_BYTES) {
    throw new Error(`ASSET_TOO_LARGE: ${bytes.byteLength} bytes exceeds ${MAX_ASSET_FILE_BYTES}`)
  }
  if (preview && IMAGE_MIME_BY_EXT[ext]) {
    try {
      return await readPreviewAsset(workspaceFs, cleanPath, bytes, mimeType)
    } catch (err) {
      const detail = err instanceof Error ? `${err.message}\n${err.stack || ''}` : String(err)
      try {
        await workspaceFs.write('.agh/canvases/.previews/last-error.txt', detail)
      } catch {
        // The thrown error is still the one the service returns.
      }
      throw err
    }
  }
  const safeOffset = Math.max(0, Math.min(bytes.byteLength, Math.floor(Number(offset) || 0)))
  const safeChunk = Math.max(
    16 * 1024,
    Math.min(540 * 1024, Math.floor(Number(chunkBytes) || DEFAULT_ASSET_CHUNK_BYTES)),
  )
  const slice = bytes.subarray(safeOffset, Math.min(bytes.byteLength, safeOffset + safeChunk))
  const dims = safeOffset === 0 && IMAGE_MIME_BY_EXT[ext] ? parseImageDimensions(bytes, mimeType) : null

  return {
    path: cleanPath,
    mimeType,
    totalBytes: bytes.byteLength,
    offset: safeOffset,
    length: slice.byteLength,
    done: safeOffset + slice.byteLength >= bytes.byteLength,
    base64: Buffer.from(slice).toString('base64'),
    ...(dims ? { width: dims.width, height: dims.height } : {}),
  }
}

function nextLayoutOrigin(existingItems) {
  if (!existingItems || existingItems.length === 0) {
    return { baseX: 60, baseY: 60 }
  }
  let maxX = 60
  for (const it of existingItems) {
    if (it.parentId) continue
    const right = (Number(it.x) || 0) + (Number(it.width) || 320)
    if (right > maxX) maxX = right
  }
  return { baseX: maxX + 80, baseY: 60 }
}

export async function importDraftIntoCanvas(workspaceFs, canvas, draftId) {
  assertSafeCanvasId(draftId)
  const draftRaw = await readTextFromFs(workspaceFs, `ecom/drafts/${draftId}/draft.json`)
  const draft = JSON.parse(draftRaw)
  const { baseX, baseY } = nextLayoutOrigin(canvas.items)

  const newItems = []
  const groupId = `group-draft-${draftId}-${Date.now().toString(36)}`
  const previewPath = `ecom/drafts/${draftId}/amazon-preview.html`
  const hasPreviewHtml = await workspaceFs.exists(previewPath)

  const images = Array.isArray(draft.images) ? draft.images : []
  const colCount = Math.max(2, Math.min(4, images.length + 1))
  const groupWidth = Math.max(900, 480 + colCount * 340)
  const groupHeight = Math.max(660, 120 + Math.ceil(Math.max(1, images.length) / 3) * 390)

  newItems.push(
    normalizeItem({
      id: groupId,
      kind: 'group',
      title: `Listing · ${draft.brand ? `${draft.brand} · ` : ''}${draftId}`,
      x: baseX,
      y: baseY,
      width: groupWidth,
      height: groupHeight,
      badge: `rev ${draft.revision ?? 1}`,
      color: 'indigo',
    }),
  )

  let cursorX = 32
  if (hasPreviewHtml) {
    newItems.push(
      normalizeItem({
        id: `html-pdp-${draftId}`,
        kind: 'html',
        title: `Amazon PDP · ${draftId}`,
        path: previewPath,
        parentId: groupId,
        x: cursorX,
        y: 56,
        width: 460,
        height: 560,
        badge: 'PDP HTML',
      }),
    )
    cursorX += 492
  }

  const bulletLines = (Array.isArray(draft.bullets) ? draft.bullets : [])
    .slice(0, 5)
    .map((b, i) => `${i + 1}. ${String(b).slice(0, 220)}`)
    .join('\n')
  const copyContent = [
    `### ${draft.title ?? draftId}`,
    draft.highlights ? `**Highlights**: ${draft.highlights}` : '',
    bulletLines ? `\n**Bullets**:\n${bulletLines}` : '',
    draft.searchTerms ? `\n**Search Terms**: ${draft.searchTerms}` : '',
  ]
    .filter(Boolean)
    .join('\n')

  newItems.push(
    normalizeItem({
      id: `note-copy-${draftId}`,
      kind: 'note',
      title: `Listing 文案 · ${draftId}`,
      content: copyContent,
      parentId: groupId,
      x: cursorX,
      y: 56,
      width: 360,
      height: 560,
      badge: 'Copy',
    }),
  )
  cursorX += 392

  images.slice(0, 9).forEach((img, idx) => {
    const col = idx % 3
    const row = Math.floor(idx / 3)
    const slotNum = Number.isInteger(img?.slot) ? img.slot : idx + 1
    const roleLabel = img?.role === 'main' ? 'Main' : img?.role === 'a_plus' ? 'A+' : `Slot #${slotNum}`
    const hasFile = typeof img?.path === 'string' && isSafeWorkspacePath(img.path)

    if (hasFile) {
      newItems.push(
        normalizeItem({
          id: `img-${draftId}-slot-${slotNum}`,
          kind: 'image',
          title: `${roleLabel} · ${img.path.split('/').pop()}`,
          path: img.path,
          prompt: img.prompt,
          parentId: groupId,
          x: cursorX + col * 336,
          y: 56 + row * 384,
          width: 312,
          height: 360,
          badge: roleLabel,
        }),
      )
    } else {
      newItems.push(
        normalizeItem({
          id: `planned-${draftId}-slot-${slotNum}`,
          kind: 'note',
          title: `[待生图] ${roleLabel} #${slotNum}`,
          content: [
            `**状态**: Planned（尚未生图）`,
            img?.requirements ? `**规范**: ${img.requirements}` : '',
            img?.prompt ? `\n**Prompt**:\n${img.prompt}` : '',
          ]
            .filter(Boolean)
            .join('\n'),
          prompt: img?.prompt,
          parentId: groupId,
          x: cursorX + col * 336,
          y: 56 + row * 384,
          width: 312,
          height: 300,
          badge: 'Planned',
          color: 'amber',
        }),
      )
    }
  })

  const byId = new Map(canvas.items.map((i) => [i.id, i]))
  for (const it of newItems) {
    byId.set(it.id, it)
  }
  const merged = [...byId.values()].slice(0, MAX_ITEMS)
  return {
    ...canvas,
    revision: canvas.revision + 1,
    items: merged,
    edges: syncEdgesFromItems(merged, canvas.edges),
  }
}

export async function importPathsIntoCanvas(workspaceFs, canvas, paths) {
  const { baseX, baseY } = nextLayoutOrigin(canvas.items)
  const additions = []
  let idx = 0

  for (const rawPath of paths) {
    if (!isSafeWorkspacePath(rawPath)) continue
    const cleanPath = rawPath.trim()
    if (!(await workspaceFs.exists(cleanPath))) continue
    const ext = extname(cleanPath).toLowerCase()
    const fileName = cleanPath.split('/').pop() || cleanPath
    const col = idx % 3
    const row = Math.floor(idx / 3)
    idx += 1

    if (IMAGE_MIME_BY_EXT[ext]) {
      additions.push(
        normalizeItem({
          id: `img-${sanitizeSlug(fileName, 'img')}-${Date.now().toString(36)}-${idx}`,
          kind: 'image',
          title: fileName,
          path: cleanPath,
          x: baseX + col * 348,
          y: baseY + row * 388,
          width: 320,
          height: 360,
          badge: 'Image',
        }),
      )
    } else if (ext === '.html' || ext === '.htm') {
      additions.push(
        normalizeItem({
          id: `html-${sanitizeSlug(fileName, 'page')}-${Date.now().toString(36)}-${idx}`,
          kind: 'html',
          title: fileName,
          path: cleanPath,
          x: baseX + col * 488,
          y: baseY + row * 580,
          width: 460,
          height: 540,
          badge: 'HTML',
        }),
      )
    } else if (ext === '.md' || ext === '.txt') {
      const text = await readTextFromFs(workspaceFs, cleanPath).catch(() => '')
      additions.push(
        normalizeItem({
          id: `note-${sanitizeSlug(fileName, 'note')}-${Date.now().toString(36)}-${idx}`,
          kind: 'note',
          title: fileName,
          path: cleanPath,
          content: text.slice(0, 8000),
          x: baseX + col * 348,
          y: baseY + row * 300,
          width: 320,
          height: 280,
          badge: 'Note',
        }),
      )
    }
  }

  const merged = [...canvas.items, ...additions].slice(0, MAX_ITEMS)
  return {
    ...canvas,
    revision: canvas.revision + 1,
    items: merged,
    edges: syncEdgesFromItems(merged, canvas.edges),
  }
}

export async function saveUploadedFileToCanvas(workspaceFs, canvas, upload) {
  const rawMime = String(upload?.mimeType ?? '').toLowerCase().split(';')[0].trim()
  const extFromName = extname(String(upload?.fileName ?? '')).toLowerCase()
  const mime = EXT_BY_UPLOAD_MIME[rawMime]
    ? rawMime
    : extFromName === '.html' || extFromName === '.htm'
      ? 'text/html'
      : extFromName === '.md'
        ? 'text/markdown'
        : extFromName === '.txt'
          ? 'text/plain'
          : IMAGE_MIME_BY_EXT[extFromName] || rawMime
  const ext = EXT_BY_UPLOAD_MIME[mime]
  if (!ext) {
    throw new Error(`UNSUPPORTED_UPLOAD_MIME: ${mime}`)
  }
  const b64 = String(upload.base64 ?? '').replace(/^data:[^;]+;base64,/, '')
  const bytes = Buffer.from(b64, 'base64')
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_UPLOAD_BYTES) {
    throw new Error(`UPLOAD_SIZE_OUT_OF_RANGE: ${bytes.byteLength} bytes`)
  }
  const stem = sanitizeSlug(
    String(upload.fileName ?? 'upload').replace(/\.[^.]+$/, ''),
    'upload',
  )
  const relPath = `${CANVAS_ROOT_DIR}/${canvas.canvasId}/uploads/${stem}-${Date.now().toString(36)}${ext}`
  await workspaceFs.write(relPath, bytes)

  const { baseX, baseY } = nextLayoutOrigin(canvas.items)
  const posX = Number.isFinite(Number(upload.x)) ? Number(upload.x) : baseX
  const posY = Number.isFinite(Number(upload.y)) ? Number(upload.y) : baseY

  let item
  if (mime.startsWith('image/')) {
    item = normalizeItem({
      id: `upload-${stem}-${Date.now().toString(36)}`,
      kind: 'image',
      title: String(upload.fileName ?? `${stem}${ext}`).slice(0, 120),
      path: relPath,
      x: posX,
      y: posY,
      width: 320,
      height: 360,
      badge: 'Local',
    })
  } else if (mime === 'text/html') {
    item = normalizeItem({
      id: `html-${stem}-${Date.now().toString(36)}`,
      kind: 'html',
      title: String(upload.fileName ?? `${stem}${ext}`).slice(0, 120),
      path: relPath,
      x: posX,
      y: posY,
      width: 460,
      height: 540,
      badge: 'HTML',
    })
  } else {
    item = normalizeItem({
      id: `note-${stem}-${Date.now().toString(36)}`,
      kind: 'note',
      title: String(upload.fileName ?? `${stem}${ext}`).slice(0, 120),
      path: relPath,
      content: bytes.toString('utf8').slice(0, 12000),
      x: posX,
      y: posY,
      width: 340,
      height: 280,
      badge: 'Local',
    })
  }

  const merged = [...canvas.items, item].slice(0, MAX_ITEMS)
  return {
    canvas: {
      ...canvas,
      revision: canvas.revision + 1,
      items: merged,
      edges: syncEdgesFromItems(merged, canvas.edges),
    },
    addedItem: item,
  }
}

export const saveUploadedImageToCanvas = saveUploadedFileToCanvas
