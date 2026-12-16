#!/usr/bin/env node
/**
 * Harvest Pixso e-commerce image materials (inputs + outputs + prompts) from:
 *   d:\ailisting_xisiliangjie\pixso-template-sample\design-team-prompts.sql
 *   d:\ailisting_xisiliangjie\pixso-template-sample\design-team-keys.json
 *   d:\ailisting_xisiliangjie\pixso-template-sample\images\
 * into <repo>/materials/images/pixso-<id>/ following SPEC.md (v1).
 */
import { copyFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MATERIAL_SCHEMA_VERSION, aspectLabelFromNumber, sanitizeMaterialId } from '../lib/schema.mjs'
import { scanMaterials } from '../lib/store.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(__dirname, '..', '..', '..', '..')
const PIXSO_ROOT = process.env.PIXSO_SAMPLE_ROOT || 'd:/ailisting_xisiliangjie/pixso-template-sample'
const SQL_PATH = join(PIXSO_ROOT, 'design-team-prompts.sql')
const KEYS_PATH = join(PIXSO_ROOT, 'design-team-keys.json')
const IMAGES_DIR = join(PIXSO_ROOT, 'images')
const CONCURRENCY = 6

const req = createRequire(join(REPO_ROOT, '.agh', 'package.json'))
const sharp = req('sharp')
sharp.cache(false)

function unescapeSqlString(raw) {
  return raw
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t')
    .replace(/\\'/g, "'")
    .replace(/\\"/g, '"')
    .replace(/\\\\/g, '\\')
}

function parsePixsoSql(sql) {
  const rows = []
  const re = /\('([a-f0-9-]+)',\s*@department_id,\s*@author_user_id,\s*'((?:[^'\\]|\\.)*)',\s*'((?:[^'\\]|\\.)*)',\s*'([^']*)',\s*'(\[[^\]]*\])',\s*'(\[[^\]]*\])',\s*'([^']*)',\s*NOW\(\),\s*NOW\(\)\)/g
  let m
  while ((m = re.exec(sql))) {
    rows.push({
      uuid: m[1],
      title: unescapeSqlString(m[2]).trim(),
      prompt: unescapeSqlString(m[3]).trim(),
      kind: m[4].trim() || 'image',
      tags: JSON.parse(unescapeSqlString(m[5])),
      refKeys: JSON.parse(unescapeSqlString(m[6])),
      resultKey: unescapeSqlString(m[7]).trim(),
    })
  }
  return rows
}

function classifyPixsoCategory(title) {
  const t = String(title || '')
  if (/白膜|clay/i.test(t)) return { category: 'clay-render', categoryLabel: '白膜渲染' }
  if (/四视图|三视图|六视图|九宫格|提取/.test(t) && !/人物|脸部|表情|手/.test(t)) {
    return { category: 'multi-view', categoryLabel: '多视图提取' }
  }
  if (/溶图|替换|调性重置|融入场景/.test(t)) return { category: 'scene-composite', categoryLabel: '溶图合成' }
  if (/精修|白底图/.test(t) && !/皮肤|人物/.test(t)) return { category: 'product-retouch', categoryLabel: '产品精修' }
  if (/皮肤|人物|手|脸部|表情|三视图|六视图/.test(t)) return { category: 'portrait-retouch', categoryLabel: '人像与精修' }
  return { category: 'ecom-retouch', categoryLabel: '电商精修' }
}

async function copyImageSized(srcAbs, destBaseAbs, maxBytes = 4 * 1024 * 1024) {
  await mkdir(dirname(destBaseAbs), { recursive: true })
  const st = await stat(srcAbs)
  const ext = extname(srcAbs).toLowerCase() || '.png'
  if (st.size <= maxBytes) {
    const dest = `${destBaseAbs}${ext}`
    await copyFile(srcAbs, dest)
    return `${basenameOnly(dest)}`
  }
  const dest = `${destBaseAbs}.webp`
  const buf = await readFile(srcAbs)
  const webpBuf = await sharp(buf, { failOn: 'none' })
    .rotate()
    .resize({ width: 1800, height: 1800, fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 88 })
    .toBuffer()
  await writeFile(dest, webpBuf)
  return `${basenameOnly(dest)}`
}

function basenameOnly(p) {
  const idx = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'))
  return idx >= 0 ? p.slice(idx + 1) : p
}

async function generateThumbAndMeta(coverAbs, thumbAbs) {
  const buf = await readFile(coverAbs)
  const meta = await sharp(buf, { failOn: 'none' }).metadata()
  const thumbBuf = await sharp(buf, { failOn: 'none' })
    .rotate()
    .resize({ width: 640, height: 640, fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 82 })
    .toBuffer()
  await writeFile(thumbAbs, thumbBuf)
  return {
    width: meta.width || null,
    height: meta.height || null,
    aspectRatio: meta.width && meta.height ? Math.round((meta.width / meta.height) * 10000) / 10000 : 1,
  }
}

async function mapConcurrent(items, limit, fn) {
  const results = []
  let cursor = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const idx = cursor++
      try {
        results[idx] = await fn(items[idx], idx)
      } catch (err) {
        results[idx] = { ok: false, error: err?.message || String(err), item: items[idx]?.uuid }
      }
    }
  })
  await Promise.all(workers)
  return results
}

async function main() {
  const sql = await readFile(SQL_PATH, 'utf8')
  const keys = JSON.parse(await readFile(KEYS_PATH, 'utf8'))
  const keyToHash = new Map()
  for (const [hash, key] of Object.entries(keys)) {
    keyToHash.set(key, hash)
  }

  const rows = parsePixsoSql(sql)
  console.log(`Parsed ${rows.length} Pixso rows from design-team-prompts.sql`)

  const resolveLocalImage = (ossKey) => {
    const hash = keyToHash.get(ossKey)
    if (!hash) throw new Error(`KEY_NOT_FOUND_IN_KEYS_JSON: ${ossKey}`)
    const ext = extname(ossKey).toLowerCase() || '.png'
    return join(IMAGES_DIR, `${hash}${ext}`)
  }

  const results = await mapConcurrent(rows, CONCURRENCY, async (row, idx) => {
    const shortHash = row.uuid.split('-')[0]
    const id = sanitizeMaterialId(`pixso-${shortHash}`)
    const bundleDirAbs = join(REPO_ROOT, 'materials', 'images', id)
    const inputsDirAbs = join(bundleDirAbs, 'inputs')
    await mkdir(inputsDirAbs, { recursive: true })

    const resultSrcAbs = resolveLocalImage(row.resultKey)
    const coverFile = await copyImageSized(resultSrcAbs, join(bundleDirAbs, 'cover'))
    const meta = await generateThumbAndMeta(join(bundleDirAbs, coverFile), join(bundleDirAbs, 'thumb.webp'))

    const inputRefs = []
    for (let i = 0; i < row.refKeys.length; i += 1) {
      const refSrcAbs = resolveLocalImage(row.refKeys[i])
      const refName = `ref-${String(i + 1).padStart(2, '0')}`
      const savedName = await copyImageSized(refSrcAbs, join(inputsDirAbs, refName))
      inputRefs.push(`inputs/${savedName}`)
    }

    const { category, categoryLabel } = classifyPixsoCategory(row.title)
    const aspectRatio = meta.aspectRatio || 1
    const ratioLabel = aspectLabelFromNumber(aspectRatio)
    const cleanTags = row.tags.filter((t) => t && t !== 'pixso-mcp-import')
    const now = new Date().toISOString()

    const manifest = {
      schemaVersion: MATERIAL_SCHEMA_VERSION,
      id,
      kind: 'image',
      title: row.title,
      titleZh: row.title,
      subtitle: `${categoryLabel} · Pixso 电商精修 (${inputRefs.length} 张参考图)`,
      category,
      categoryLabel,
      tags: [...new Set(['pixso', '电商精修', categoryLabel, ...cleanTags])].slice(0, 10),
      source: {
        provider: 'pixso',
        collection: 'pixso-ecom',
        label: 'Pixso 电商精修',
        originalId: row.uuid,
        resultKey: row.resultKey,
        referenceKeys: row.refKeys,
      },
      aspectRatio,
      ratioLabel,
      width: meta.width,
      height: meta.height,
      durationSec: null,
      resolution: meta.width && meta.height ? `${meta.width}x${meta.height}` : null,
      cover: coverFile,
      thumb: 'thumb.webp',
      video: null,
      inputs: {
        prompt: row.prompt,
        promptZh: row.prompt,
        mode: inputRefs.length > 0 ? 'image-to-image' : 'text-to-image',
        referenceImages: inputRefs,
        params: {
          ratio: ratioLabel,
        },
      },
      remixTarget: {
        kind: 'image',
        plugin: '@local/canvas-studio',
        action: 'canvas-remix',
      },
      createdAt: now,
      updatedAt: now,
    }

    await writeFile(join(bundleDirAbs, 'material.json'), JSON.stringify(manifest, null, 2))
    return { ok: true, id, refs: inputRefs.length, idx }
  })

  const okCount = results.filter((r) => r?.ok).length
  const failures = results.filter((r) => !r?.ok)
  console.log(`Pixso harvest complete: ${okCount}/${rows.length} succeeded, ${failures.length} failed`)
  if (failures.length) console.log('Failures:', failures.slice(0, 10))

  const catalog = await scanMaterials(REPO_ROOT, { force: true })
  const byCollection = {}
  for (const it of catalog.items) {
    const col = it.source?.collection || 'local'
    byCollection[col] = (byCollection[col] || 0) + 1
  }
  console.log(`Rescanned catalog total: ${catalog.total}`, JSON.stringify(byCollection))
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
