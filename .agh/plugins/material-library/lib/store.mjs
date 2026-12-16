import { createHash } from 'node:crypto'
import { mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, extname, join, resolve } from 'node:path'
import {
  MATERIALS_ROOT_DIR,
  mimeForPath,
  resolveInsideMaterials,
} from './paths.mjs'
import {
  aspectLabelFromNumber,
  assertSafeMaterialId,
  KIND_DIRS,
  MATERIAL_SCHEMA_VERSION,
  normalizeMaterialManifest,
  parseAspectRatio,
  sanitizeMaterialId,
} from './schema.mjs'

const MAX_CHUNK_BYTES = 680 * 1024
const PREVIEW_MAX_EDGE = 640
const PREVIEW_INLINE_THRESHOLD = 220 * 1024
const PREVIEW_TARGET_BYTES = 320 * 1024
const uploads = new Map()
const catalogCacheByRoot = new Map()
const pendingScanByRoot = new Map()

let sharpLoader
function loadSharp(workspaceRoot) {
  if (sharpLoader !== undefined) return sharpLoader
  const candidates = [
    import.meta.url,
    join(workspaceRoot, 'package.json'),
    join(workspaceRoot, '.agh', 'package.json'),
  ]
  for (const anchor of candidates) {
    try {
      const req = createRequire(anchor)
      sharpLoader = req('sharp')
      sharpLoader?.cache?.(false)
      return sharpLoader
    } catch {
      // try next anchor
    }
  }
  sharpLoader = null
  return null
}

function catalogPath(root) {
  return join(root, MATERIALS_ROOT_DIR, 'catalog.json')
}

async function listBundleFiles(absDir) {
  const found = []
  const top = await readdir(absDir, { withFileTypes: true }).catch(() => [])
  for (const entry of top) {
    if (entry.name.startsWith('.')) continue
    if (entry.isFile()) {
      found.push(entry.name)
    } else if (entry.isDirectory() && entry.name === 'inputs') {
      const sub = await readdir(join(absDir, 'inputs'), { withFileTypes: true }).catch(() => [])
      for (const s of sub) {
        if (s.isFile()) found.push(`inputs/${s.name}`)
      }
    }
  }
  return found
}

async function computeDirectorySignature(root) {
  const parts = []
  for (const [kind, relDir] of Object.entries(KIND_DIRS)) {
    if (kind === 'listing') continue
    const absKindDir = join(root, relDir)
    const entries = await readdir(absKindDir, { withFileTypes: true }).catch(() => [])
    const dirs = entries.filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => e.name).sort()
    const stats = await Promise.all(
      dirs.map((name) => stat(join(absKindDir, name, 'material.json')).catch(() => null)),
    )
    for (let i = 0; i < dirs.length; i += 1) {
      const manifestStat = stats[i]
      parts.push(`${kind}/${dirs[i]}:${manifestStat ? Math.round(manifestStat.mtimeMs) : 0}`)
    }
  }
  return createHash('sha256').update(parts.join('\n')).digest('hex')
}

export async function ensureMaterialsLayout(root) {
  for (const relDir of Object.values(KIND_DIRS)) {
    await mkdir(join(root, relDir), { recursive: true })
  }
}

export async function scanMaterials(root, { force = false } = {}) {
  const inflight = pendingScanByRoot.get(root)
  if (inflight) {
    const settled = await inflight
    if (!force) return settled
  }

  const run = (async () => {
    await ensureMaterialsLayout(root)
    const signature = await computeDirectorySignature(root)

    if (!force) {
      const mem = catalogCacheByRoot.get(root)
      if (mem && mem.signature === signature) {
        return mem.catalog
      }
      try {
        const cached = JSON.parse(await readFile(catalogPath(root), 'utf8'))
        if (
          cached &&
          cached.schemaVersion === MATERIAL_SCHEMA_VERSION &&
          cached.signature === signature &&
          Array.isArray(cached.items)
        ) {
          catalogCacheByRoot.set(root, { signature, catalog: cached })
          return cached
        }
      } catch {
        // Cache miss or stale catalog triggers rescan
      }
    }

    const items = []
    for (const [kindHint, relDir] of Object.entries(KIND_DIRS)) {
      if (kindHint === 'listing') continue
      const absKindDir = join(root, relDir)
      const entries = await readdir(absKindDir, { withFileTypes: true }).catch(() => [])
      const dirs = entries.filter((e) => e.isDirectory() && !e.name.startsWith('.')).sort((a, b) => a.name.localeCompare(b.name))

      for (const entry of dirs) {
        const bundleRelDir = `${relDir}/${entry.name}`
        const absBundleDir = join(absKindDir, entry.name)
        const detectedFiles = await listBundleFiles(absBundleDir)
        if (detectedFiles.length === 0) continue

        let rawManifest = null
        try {
          rawManifest = JSON.parse(await readFile(join(absBundleDir, 'material.json'), 'utf8'))
        } catch {
          // Minimal drop-in fallback when a user copies media without material.json
          rawManifest = { title: entry.name }
        }

        const item = normalizeMaterialManifest(rawManifest, {
          kindHint,
          folderName: entry.name,
          bundleRelDir,
          detectedFiles,
        })

        if (!item.coverPath && !item.videoPath) continue
        items.push(item)
      }
    }

    // Sort user-created/local items first, then interleave harvested collections so the first page showcases all sources
    const localItems = items.filter((it) => it.source?.provider === 'local')
    localItems.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))

    const harvestedByCollection = new Map()
    for (const it of items) {
      if (it.source?.provider === 'local') continue
      const key = it.source?.collection || it.source?.provider || 'other'
      if (!harvestedByCollection.has(key)) harvestedByCollection.set(key, [])
      harvestedByCollection.get(key).push(it)
    }
    for (const list of harvestedByCollection.values()) {
      list.sort((a, b) => a.id.localeCompare(b.id))
    }
    const interleaved = []
    const queues = [...harvestedByCollection.values()]
    let progressed = true
    while (progressed) {
      progressed = false
      for (const q of queues) {
        if (q.length > 0) {
          interleaved.push(q.shift())
          progressed = true
        }
      }
    }
    const orderedItems = [...localItems, ...interleaved]

    const catalog = {
      schemaVersion: MATERIAL_SCHEMA_VERSION,
      signature,
      updatedAt: new Date().toISOString(),
      total: orderedItems.length,
      items: orderedItems,
    }

    const outPath = catalogPath(root)
    const tmpPath = `${outPath}.${process.pid}.${Date.now()}.tmp`
    const payload = JSON.stringify(catalog, null, 2)
    await writeFile(tmpPath, payload)
    try {
      await rename(tmpPath, outPath)
    } catch {
      await writeFile(outPath, payload)
      await rm(tmpPath, { force: true }).catch(() => {})
    }
    catalogCacheByRoot.set(root, { signature, catalog })
    return catalog
  })()

  pendingScanByRoot.set(root, run)
  try {
    return await run
  } finally {
    if (pendingScanByRoot.get(root) === run) {
      pendingScanByRoot.delete(root)
    }
  }
}

export async function queryMaterials(root, filters = {}) {
  const catalog = await scanMaterials(root, { force: false })
  const all = catalog.items || []

  const kindFilter = String(filters.kind || 'all').trim().toLowerCase()
  const sourceFilter = String(filters.source || 'all').trim().toLowerCase()
  const categoryFilter = String(filters.category || 'all').trim().toLowerCase()
  const query = String(filters.query || '').trim().toLowerCase()

  // Compute facets across kind/source scope
  const kindCounts = { all: all.length, image: 0, video: 0, listing: 0 }
  for (const item of all) {
    if (item.kind === 'image') kindCounts.image += 1
    else if (item.kind === 'video') kindCounts.video += 1
    else if (item.kind === 'listing') kindCounts.listing += 1
  }

  const byKind = kindFilter === 'all' ? all : all.filter((item) => item.kind === kindFilter)

  const sourceMap = new Map()
  for (const item of byKind) {
    const key = (item.source?.collection || item.source?.provider || 'local').toLowerCase()
    const existing = sourceMap.get(key)
    if (existing) existing.count += 1
    else {
      sourceMap.set(key, {
        id: key,
        provider: item.source?.provider || 'local',
        label: item.source?.label || key,
        count: 1,
      })
    }
  }

  const bySource =
    sourceFilter === 'all'
      ? byKind
      : byKind.filter(
          (item) =>
            (item.source?.collection || '').toLowerCase() === sourceFilter ||
            (item.source?.provider || '').toLowerCase() === sourceFilter,
        )

  const categoryMap = new Map()
  for (const item of bySource) {
    const label = String(item.categoryLabel || item.category || '精选').trim()
    const key = label.toLowerCase()
    const existing = categoryMap.get(key)
    if (existing) existing.count += 1
    else {
      categoryMap.set(key, {
        id: label,
        label,
        count: 1,
      })
    }
  }

  const filtered = bySource.filter((item) => {
    if (categoryFilter !== 'all') {
      const catId = (item.category || '').toLowerCase()
      const catLabel = (item.categoryLabel || '').toLowerCase()
      if (catId !== categoryFilter && catLabel !== categoryFilter) {
        return false
      }
    }
    if (!query) return true
    const haystack = [
      item.id,
      item.title,
      item.titleZh,
      item.subtitle,
      item.category,
      item.categoryLabel,
      item.source?.label,
      item.source?.collection,
      item.source?.provider,
      item.inputs?.prompt,
      item.inputs?.promptZh,
      ...(item.tags || []),
    ]
      .filter(Boolean)
      .join('\n')
      .toLowerCase()
    return haystack.includes(query)
  })

  const offset = Math.max(0, Number(filters.offset) || 0)
  const limit = Math.max(1, Math.min(500, Number(filters.limit) || 240))
  const sliced = filtered.slice(offset, offset + limit)

  return {
    schemaVersion: MATERIAL_SCHEMA_VERSION,
    rootDir: MATERIALS_ROOT_DIR,
    total: filtered.length,
    catalogTotal: all.length,
    offset,
    limit,
    items: sliced,
    facets: {
      kinds: kindCounts,
      sources: [...sourceMap.values()].sort((a, b) => b.count - a.count),
      categories: [...categoryMap.values()].sort((a, b) => b.count - a.count),
    },
  }
}

export async function getMaterialById(root, id) {
  const safeId = assertSafeMaterialId(id)
  const catalog = await scanMaterials(root, { force: false })
  const found = (catalog.items || []).find((item) => item.id === safeId)
  if (!found) throw new Error(`MATERIAL_NOT_FOUND: "${safeId}"`)
  return found
}

export async function readMaterialMediaChunk(root, { path, offset = 0, chunkBytes = MAX_CHUNK_BYTES, preview = false }) {
  const abs = resolveInsideMaterials(root, path)
  const st = await stat(abs)
  if (!st.isFile()) throw new Error(`MEDIA_NOT_FILE: "${path}"`)

  const mimeType = mimeForPath(path)
  const isImage = mimeType.startsWith('image/') && mimeType !== 'image/svg+xml'

  if (preview && isImage) {
    // If file is already small or a thumb.webp, return directly in one chunk
    if (st.size <= PREVIEW_INLINE_THRESHOLD || path.endsWith('/thumb.webp')) {
      const buf = await readFile(abs)
      return {
        path,
        mimeType,
        preview: true,
        offset: 0,
        length: buf.byteLength,
        totalBytes: buf.byteLength,
        originalBytes: st.size,
        done: true,
        base64: buf.toString('base64'),
      }
    }

    const sharp = loadSharp(root)
    if (sharp) {
      const raw = await readFile(abs)
      let quality = 78
      let encoded = await sharp(raw, { failOn: 'none' })
        .rotate()
        .resize({ width: PREVIEW_MAX_EDGE, height: PREVIEW_MAX_EDGE, fit: 'inside', withoutEnlargement: true })
        .webp({ quality })
        .toBuffer()
      while (encoded.byteLength > PREVIEW_TARGET_BYTES && quality > 42) {
        quality -= 12
        encoded = await sharp(raw, { failOn: 'none' })
          .rotate()
          .resize({ width: PREVIEW_MAX_EDGE, height: PREVIEW_MAX_EDGE, fit: 'inside', withoutEnlargement: true })
          .webp({ quality })
          .toBuffer()
      }
      return {
        path,
        mimeType: 'image/webp',
        preview: true,
        offset: 0,
        length: encoded.byteLength,
        totalBytes: encoded.byteLength,
        originalBytes: st.size,
        done: true,
        base64: encoded.toString('base64'),
      }
    }
  }

  const start = Math.max(0, Number(offset) || 0)
  const size = Math.max(16384, Math.min(MAX_CHUNK_BYTES, Number(chunkBytes) || MAX_CHUNK_BYTES))
  const handle = await open(abs, 'r')
  try {
    const buf = Buffer.alloc(Math.min(size, Math.max(0, st.size - start)))
    const { bytesRead } = await handle.read(buf, 0, buf.length, start)
    return {
      path,
      mimeType,
      offset: start,
      length: bytesRead,
      totalBytes: st.size,
      done: start + bytesRead >= st.size,
      base64: buf.subarray(0, bytesRead).toString('base64'),
    }
  } finally {
    await handle.close()
  }
}

export async function acceptMaterialUpload(root, input) {
  const uploadId = String(input.uploadId || '')
  const index = Number(input.index)
  const count = Number(input.count)
  if (!/^up-[a-z0-9-]{4,48}$/.test(uploadId)) throw new Error('INVALID_UPLOAD_ID')
  if (!Number.isInteger(index) || !Number.isInteger(count) || count < 1 || count > 200 || index < 0 || index >= count) {
    throw new Error('INVALID_UPLOAD_CHUNK')
  }
  const data = String(input.data || '')
  if (data.length > 800_000) throw new Error('UPLOAD_CHUNK_TOO_LARGE')

  let session = uploads.get(uploadId)
  if (!session) {
    const safeName = String(input.name || 'file').replace(/[^\w.\-\u4e00-\u9fff]+/g, '-').slice(0, 64) || 'file'
    const ext = extname(safeName).toLowerCase() || (input.mime === 'video/mp4' ? '.mp4' : input.mime === 'image/png' ? '.png' : input.mime === 'image/webp' ? '.webp' : '.jpg')
    const relPath = `${MATERIALS_ROOT_DIR}/.uploads/${uploadId}${ext}`
    const absPath = resolve(root, relPath)
    await mkdir(join(root, MATERIALS_ROOT_DIR, '.uploads'), { recursive: true })
    await writeFile(absPath, Buffer.alloc(0))
    session = { index: 0, count, relPath, absPath, name: safeName, chunks: [] }
    uploads.set(uploadId, session)
  }

  if (index !== session.index || count !== session.count) {
    throw new Error('UPLOAD_OUT_OF_ORDER')
  }
  session.chunks.push(Buffer.from(data, 'base64'))
  session.index += 1

  if (session.index < session.count) {
    return { done: false, received: session.index, count: session.count }
  }

  uploads.delete(uploadId)
  const merged = Buffer.concat(session.chunks)
  await writeFile(session.absPath, merged)
  return {
    done: true,
    path: session.relPath,
    name: session.name,
    bytes: merged.byteLength,
  }
}

export async function createMaterialBundle(root, input) {
  await ensureMaterialsLayout(root)
  const kind = input.kind === 'video' ? 'video' : 'image'
  const baseSlug = sanitizeMaterialId(input.id || input.titleZh || input.title || kind, kind)
  const id = input.id ? assertSafeMaterialId(baseSlug) : `${baseSlug}-${Date.now().toString(36).slice(-5)}`
  const kindDir = KIND_DIRS[kind]
  const bundleRelDir = `${kindDir}/${id}`
  const absBundleDir = join(root, bundleRelDir)
  await mkdir(absBundleDir, { recursive: true })

  let coverRel = null
  let thumbRel = null
  let videoRel = null
  let computedRatio = null
  const inputRefs = []

  const moveUpload = async (uploadRelPath, targetRelName) => {
    const clean = String(uploadRelPath || '').trim().replace(/\\/g, '/')
    if (!clean.startsWith(`${MATERIALS_ROOT_DIR}/.uploads/`)) {
      throw new Error(`INVALID_UPLOAD_PATH: "${clean}"`)
    }
    const srcAbs = resolve(root, clean)
    const dstAbs = join(absBundleDir, targetRelName)
    await mkdir(join(absBundleDir, 'inputs'), { recursive: true })
    await rename(srcAbs, dstAbs)
    return targetRelName
  }

  if (input.coverUploadPath) {
    const ext = extname(input.coverUploadPath).toLowerCase() || '.png'
    coverRel = await moveUpload(input.coverUploadPath, `cover${ext}`)
    const absCover = join(absBundleDir, coverRel)
    const sharp = loadSharp(root)
    if (sharp) {
      try {
        const rawCover = await readFile(absCover)
        const meta = await sharp(rawCover, { failOn: 'none' }).metadata()
        if (meta.width && meta.height) {
          computedRatio = Math.round((meta.width / meta.height) * 10000) / 10000
        }
        const thumbBuf = await sharp(rawCover, { failOn: 'none' })
          .rotate()
          .resize({ width: PREVIEW_MAX_EDGE, height: PREVIEW_MAX_EDGE, fit: 'inside', withoutEnlargement: true })
          .webp({ quality: 82 })
          .toBuffer()
        await writeFile(join(absBundleDir, 'thumb.webp'), thumbBuf)
        thumbRel = 'thumb.webp'
      } catch {
        // keep cover directly if sharp cannot decode
      }
    }
  }

  if (input.videoUploadPath) {
    const ext = extname(input.videoUploadPath).toLowerCase() || '.mp4'
    videoRel = await moveUpload(input.videoUploadPath, `video${ext}`)
  }

  if (Array.isArray(input.referenceUploadPaths)) {
    for (let i = 0; i < Math.min(6, input.referenceUploadPaths.length); i += 1) {
      const up = input.referenceUploadPaths[i]
      if (!up) continue
      const ext = extname(up).toLowerCase() || '.png'
      const rel = await moveUpload(up, `inputs/ref-${String(i + 1).padStart(2, '0')}${ext}`)
      inputRefs.push(rel)
    }
  }

  if (!coverRel && !videoRel) {
    await rm(absBundleDir, { recursive: true, force: true })
    throw new Error('MATERIAL_MEDIA_REQUIRED: please upload a cover image or video file')
  }

  const aspectRatio = parseAspectRatio(input.aspectRatio ?? computedRatio ?? input.ratioLabel, kind === 'video' ? 16 / 9 : 1)
  const ratioLabel = String(input.ratioLabel || aspectLabelFromNumber(aspectRatio))
  const now = new Date().toISOString()

  const manifest = {
    schemaVersion: MATERIAL_SCHEMA_VERSION,
    id,
    kind,
    title: String(input.title || input.titleZh || id).trim().slice(0, 160),
    titleZh: String(input.titleZh || input.title || id).trim().slice(0, 160),
    subtitle: String(input.subtitle || `${input.categoryLabel || input.category || '自定义素材'} · 本地新增`).trim().slice(0, 160),
    category: sanitizeMaterialId(input.category || 'custom', 'custom'),
    categoryLabel: String(input.categoryLabel || input.category || '自定义').trim().slice(0, 60),
    tags: Array.isArray(input.tags) ? input.tags.filter(Boolean).slice(0, 12) : ['custom'],
    source: {
      provider: 'local',
      collection: 'local-upload',
      label: '本地新增',
    },
    aspectRatio,
    ratioLabel,
    durationSec: typeof input.durationSec === 'number' && Number.isFinite(input.durationSec) ? input.durationSec : kind === 'video' ? 5 : null,
    resolution: input.resolution || (kind === 'video' ? '720p' : null),
    cover: coverRel,
    thumb: thumbRel || coverRel,
    video: videoRel,
    inputs: {
      prompt: String(input.prompt || '').trim(),
      promptZh: String(input.promptZh || input.prompt || '').trim(),
      mode: String(input.mode || 'reference'),
      referenceImages: inputRefs,
      params: {
        ...(kind === 'video' ? { duration: typeof input.durationSec === 'number' ? input.durationSec : 5 } : {}),
        ratio: ratioLabel,
        ...(input.resolution ? { resolution: String(input.resolution) } : {}),
        generateAudio: input.generateAudio !== false,
        ...(input.model ? { model: String(input.model) } : {}),
      },
    },
    remixTarget:
      kind === 'video'
        ? { kind: 'video', plugin: '@local/ai-video', action: 'aivideo-remix' }
        : { kind: 'image', plugin: '@local/canvas-studio', action: 'canvas-remix' },
    createdAt: now,
    updatedAt: now,
  }

  await writeFile(join(absBundleDir, 'material.json'), JSON.stringify(manifest, null, 2))
  catalogCacheByRoot.delete(root)
  const catalog = await scanMaterials(root, { force: true })
  const created = catalog.items.find((item) => item.id === id)
  return { created, total: catalog.total }
}

export async function deleteMaterialBundle(root, id) {
  const safeId = assertSafeMaterialId(id)
  const mem = catalogCacheByRoot.get(root)
  let item = mem?.catalog?.items?.find((entry) => entry.id === safeId)
  if (!item) {
    try {
      item = await getMaterialById(root, safeId)
    } catch {
      await scanMaterials(root, { force: true })
      item = await getMaterialById(root, safeId)
    }
  }
  const absBundleDir = resolveInsideMaterials(root, item.bundleDir)
  await rm(absBundleDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 120 })
  if (mem?.catalog && Array.isArray(mem.catalog.items)) {
    const nextItems = mem.catalog.items.filter((entry) => entry.id !== item.id)
    const signature = await computeDirectorySignature(root)
    const nextCatalog = {
      ...mem.catalog,
      signature,
      updatedAt: new Date().toISOString(),
      total: nextItems.length,
      items: nextItems,
    }
    const outPath = catalogPath(root)
    const tmpPath = `${outPath}.${process.pid}.${Date.now()}.tmp`
    const payload = JSON.stringify(nextCatalog, null, 2)
    await writeFile(tmpPath, payload)
    try {
      await rename(tmpPath, outPath)
    } catch {
      await writeFile(outPath, payload)
      await rm(tmpPath, { force: true }).catch(() => {})
    }
    catalogCacheByRoot.set(root, { signature, catalog: nextCatalog })
    return { deleted: true, id: item.id, total: nextCatalog.total }
  }
  catalogCacheByRoot.delete(root)
  const catalog = await scanMaterials(root, { force: true })
  return { deleted: true, id: item.id, total: catalog.total }
}
