import { createHash, randomBytes } from 'node:crypto'
import { mkdir, readFile, writeFile, appendFile, rm, stat, open } from 'node:fs/promises'
import { join } from 'node:path'
import { listVideoModels } from './engine/models.mjs'
import { resolveInside } from './engine/paths.mjs'

const uploads = new Map()

export function defaultDraft() {
  return {
    prompt: '',
    mode: 'reference',
    model: 'doubao-seedance-2-5-260628',
    duration: 5,
    resolution: '480p',
    ratio: '16:9',
    generateAudio: true,
    outputFormat: 'mp4',
    watermark: false,
    returnLastFrame: true,
    seed: '',
    count: 1,
    references: [],
  }
}

export function emptyLibrary() {
  return {
    project: { id: 'default', name: '未命名项目' },
    draft: defaultDraft(),
    assets: [],
  }
}

function libraryPath(root) {
  return join(root, '.agh', 'ai-video', 'library.json')
}

export async function readLibrary(root) {
  try {
    const parsed = JSON.parse(await readFile(libraryPath(root), 'utf8'))
    if (!parsed || typeof parsed !== 'object') return emptyLibrary()
    return {
      project: parsed.project?.name ? parsed.project : emptyLibrary().project,
      draft: { ...defaultDraft(), ...(parsed.draft || {}) },
      assets: Array.isArray(parsed.assets) ? parsed.assets : [],
    }
  } catch {
    return emptyLibrary()
  }
}

export async function writeLibrary(root, library) {
  const target = libraryPath(root)
  await mkdir(join(root, '.agh', 'ai-video'), { recursive: true })
  await writeFile(target, JSON.stringify(library, null, 2))
  return library
}

export function publicLibrary(library, focus = null) {
  return {
    project: library.project,
    draft: library.draft,
    assets: library.assets.filter((asset) => !asset.trashed),
    models: listVideoModels(),
    focus,
  }
}

export function newId(prefix) {
  return `${prefix}-${randomBytes(4).toString('hex')}`
}

export async function acceptUpload(root, input) {
  const uploadId = String(input.uploadId || '')
  const index = Number(input.index)
  const count = Number(input.count)
  if (!/^up-[a-z0-9-]{4,40}$/.test(uploadId)) throw new Error('invalid upload')
  if (!Number.isInteger(index) || !Number.isInteger(count) || count < 1 || count > 400 || index < 0 || index >= count) {
    throw new Error('invalid upload chunk')
  }
  const data = String(input.data || '')
  if (data.length > 80_000) throw new Error('upload chunk is too large')
  let session = uploads.get(uploadId)
  if (!session) {
    const name = String(input.name || 'image').replace(/[^\w.\-\u4e00-\u9fff]+/g, '-').slice(0, 48) || 'image'
    const ext = input.mime === 'image/png' ? '.png' : input.mime === 'image/webp' ? '.webp' : '.jpg'
    const relativePath = `.agh/ai-video/uploads/${uploadId}${ext}`
    session = { index: 0, count, relativePath, name, hash: createHash('sha256') }
    uploads.set(uploadId, session)
    await mkdir(join(root, '.agh', 'ai-video', 'uploads'), { recursive: true })
  }
  if (index !== session.index || count !== session.count) throw new Error('upload chunks arrived out of order')
  const bytes = Buffer.from(data, 'base64')
  session.hash.update(bytes)
  await appendFile(resolveInside(root, session.relativePath), bytes)
  session.index += 1
  if (session.index < session.count) return { done: false, received: session.index, count: session.count }
  uploads.delete(uploadId)
  const info = await stat(resolveInside(root, session.relativePath))
  return { done: true, path: session.relativePath, name: session.name, bytes: info.size }
}

export async function readMediaSlice(root, relativePath, offset, length) {
  const abs = resolveInside(root, relativePath)
  const info = await stat(abs)
  const start = Math.max(0, Number(offset) || 0)
  const size = Math.max(1, Math.min(36_000, Number(length) || 36_000))
  const handle = await open(abs, 'r')
  try {
    const buf = Buffer.alloc(size)
    const { bytesRead } = await handle.read(buf, 0, size, start)
    return {
      offset: start,
      bytes: bytesRead,
      total: info.size,
      done: start + bytesRead >= info.size,
      data: buf.subarray(0, bytesRead).toString('base64'),
    }
  } finally {
    await handle.close()
  }
}

export async function removeFileQuiet(root, relativePath) {
  if (!relativePath) return
  try {
    await rm(resolveInside(root, relativePath), { force: true })
  } catch {
    /* already gone */
  }
}
