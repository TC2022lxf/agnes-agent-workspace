#!/usr/bin/env node
/**
 * Harvest standardized material bundles into <repo>/materials/ from:
 * 1) LinkFox reverse-engineered inspiration data (d:\res\linkfox-inspiration-clone\data)
 * 2) OpenGame open-source showcase & model-hub data (D:\res\opengame)
 *
 * Every bundle adheres to .agh/plugins/material-library/SPEC.md (v1) so folders
 * are self-contained and portable.
 */
import { copyFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { KIND_DIRS, MATERIAL_SCHEMA_VERSION, aspectLabelFromNumber, parseAspectRatio, sanitizeMaterialId } from '../lib/schema.mjs'
import { scanMaterials } from '../lib/store.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(__dirname, '..', '..', '..', '..')
const LINKFOX_ROOT = process.env.LINKFOX_DATA_ROOT || 'd:/res/linkfox-inspiration-clone/data'
const OPENGAME_ROOT = process.env.OPENGAME_ROOT || 'D:/res/opengame'
const MAX_VIDEO_BYTES = 18 * 1024 * 1024
const CONCURRENCY = 6

const req = createRequire(join(REPO_ROOT, '.agh', 'package.json'))
const sharp = req('sharp')

async function fileExists(p) {
  try {
    const st = await stat(p)
    return st.isFile() && st.size > 0
  } catch {
    return false
  }
}

async function generateThumbAndMeta(coverAbs, thumbAbs) {
  try {
    const meta = await sharp(coverAbs, { failOn: 'none' }).metadata()
    await sharp(coverAbs, { failOn: 'none' })
      .rotate()
      .resize({ width: 640, height: 640, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 80 })
      .toFile(thumbAbs)
    return {
      width: meta.width || null,
      height: meta.height || null,
      aspectRatio: meta.width && meta.height ? Math.round((meta.width / meta.height) * 10000) / 10000 : null,
      thumbOk: true,
    }
  } catch {
    return { width: null, height: null, aspectRatio: null, thumbOk: false }
  }
}

async function downloadFile(url, destAbs, maxBytes = 25 * 1024 * 1024) {
  if (await fileExists(destAbs)) return true
  const res = await fetch(url, { signal: AbortSignal.timeout(25000) })
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`)
  const len = Number(res.headers.get('content-length') || 0)
  if (len > maxBytes) throw new Error(`Remote file too large (${len} > ${maxBytes}): ${url}`)
  const buf = Buffer.from(await res.arrayBuffer())
  if (buf.byteLength === 0 || buf.byteLength > maxBytes) {
    throw new Error(`Downloaded size invalid (${buf.byteLength}): ${url}`)
  }
  await mkdir(dirname(destAbs), { recursive: true })
  await writeFile(destAbs, buf)
  return true
}

async function copyImageSized(srcAbs, destAbs, maxBytes = 4 * 1024 * 1024) {
  await mkdir(dirname(destAbs), { recursive: true })
  const st = await stat(srcAbs)
  if (st.size <= maxBytes) {
    await copyFile(srcAbs, destAbs)
    return extname(destAbs)
  }
  // Downscale oversized raw PNGs (>4MB) while preserving full quality WebP
  const webpPath = destAbs.replace(/\.[^.]+$/, '.webp')
  await sharp(srcAbs, { failOn: 'none' })
    .rotate()
    .resize({ width: 1800, height: 1800, fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 88 })
    .toFile(webpPath)
  return '.webp'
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
        results[idx] = { ok: false, error: err?.message || String(err) }
      }
    }
  })
  await Promise.all(workers)
  return results
}

function resolveLinkfoxLocal(url, urlMap, canonicalMap) {
  if (!url || typeof url !== 'string') return null
  const direct = urlMap?.[url]
  if (direct) return join(LINKFOX_ROOT, direct)
  const stripped = url.split('?')[0]
  if (urlMap?.[stripped]) return join(LINKFOX_ROOT, urlMap[stripped])
  const can = canonicalMap?.[stripped] || canonicalMap?.[url]
  if (can) return join(LINKFOX_ROOT, can)
  return null
}

function buildLinkfoxFallbackPrompt(c) {
  const parts = []
  const ef = c.extendFields || {}
  if (c.typeName) parts.push(`类型：${c.typeName}`)
  if (ef.brandName) parts.push(`风格/基因：${ef.brandName}`)
  if (ef.categoryPath) parts.push(`类目：${ef.categoryPath}`)
  if (ef.brandKey?.platform) parts.push(`平台：${ef.brandKey.platform}`)
  if (ef.brandKey?.salesRegion) parts.push(`地区：${ef.brandKey.salesRegion}`)
  if (Array.isArray(ef.objects) && ef.objects.length) {
    const texts = ef.objects.map((o) => o?.text).filter(Boolean).slice(0, 4)
    if (texts.length) parts.push(`文案要素：${texts.join(' / ')}`)
  }
  if (c.style) parts.push(`风格：${c.style}`)
  return parts.join('；') || '跨境电商高质量商品视觉生成参考'
}

async function harvestLinkfox(stats) {
  console.log('[1/2] Harvesting LinkFox materials from', LINKFOX_ROOT)
  const mm = JSON.parse(await readFile(join(LINKFOX_ROOT, 'media-manifest.json'), 'utf8'))
  const urlMap = mm.urlMap || {}
  const canonicalMap = mm.canonicalMap || {}

  // A) LinkFox Videos (ai-video/cases.json)
  const videoData = JSON.parse(await readFile(join(LINKFOX_ROOT, 'ai-video/cases.json'), 'utf8'))
  const videoTabs = videoData.tabs || {}
  const tabLabelById = new Map()
  for (const [tabKey, tabInfo] of Object.entries(videoTabs)) {
    for (const id of tabInfo.ids || []) {
      if (!tabLabelById.has(id) || tabKey !== 'hot') {
        tabLabelById.set(id, { key: tabKey, label: tabInfo.label })
      }
    }
  }

  const videoCandidates = []
  for (const c of videoData.cases || []) {
    const localVid = resolveLinkfoxLocal(c.mainResultUrl, urlMap, canonicalMap)
    if (!localVid || !(await fileExists(localVid))) continue
    const st = await stat(localVid)
    if (st.size > MAX_VIDEO_BYTES) continue
    videoCandidates.push({ c, localVid })
  }

  const selectedVideos = videoCandidates.slice(0, 26)
  await mapConcurrent(selectedVideos, 4, async ({ c, localVid }) => {
    const id = `lf-vid-${sanitizeMaterialId(c.id)}`
    const bundleDir = join(REPO_ROOT, KIND_DIRS.video, id)
    await mkdir(join(bundleDir, 'inputs'), { recursive: true })

    const tabInfo = tabLabelById.get(c.id) || { key: 'product', label: '商品视频' }
    const ef = c.extendFields || {}
    const prompt = String(ef.prompt || ef.visiblePrompt || c.prompt || c.promptTranslation || '').trim()
    const coverSrc = resolveLinkfoxLocal(c.imageUrl || ef.videoCoverUrl, urlMap, canonicalMap)

    let coverRel = null
    let thumbRel = null
    let measuredRatio = null
    if (coverSrc && (await fileExists(coverSrc))) {
      const ext = extname(coverSrc).toLowerCase() || '.png'
      const usedExt = await copyImageSized(coverSrc, join(bundleDir, `cover${ext}`))
      coverRel = `cover${usedExt}`
      const meta = await generateThumbAndMeta(join(bundleDir, coverRel), join(bundleDir, 'thumb.webp'))
      if (meta.thumbOk) thumbRel = 'thumb.webp'
      if (meta.aspectRatio) measuredRatio = meta.aspectRatio
    }

    const vidExt = extname(localVid).toLowerCase() || '.mp4'
    const videoRel = `video${vidExt}`
    await copyFile(localVid, join(bundleDir, videoRel))

    const rawRefs = [
      ...(Array.isArray(ef.imageList) ? ef.imageList : []),
      ef.sourceImageUrl,
      c.imageUrl,
    ].filter(Boolean)
    const refRels = []
    const seenSrc = new Set()
    for (const rUrl of rawRefs) {
      if (refRels.length >= 4) break
      const src = resolveLinkfoxLocal(rUrl, urlMap, canonicalMap)
      if (!src || seenSrc.has(src) || !(await fileExists(src))) continue
      seenSrc.add(src)
      const ext = extname(src).toLowerCase() || '.png'
      const targetName = `ref-${String(refRels.length + 1).padStart(2, '0')}${ext}`
      const usedExt = await copyImageSized(src, join(bundleDir, 'inputs', targetName), 3 * 1024 * 1024)
      refRels.push(`inputs/ref-${String(refRels.length + 1).padStart(2, '0')}${usedExt}`)
    }

    const ratio = parseAspectRatio(ef.aspectRatio || c.ratio || measuredRatio, 9 / 16)
    const ratioLabel = typeof ef.aspectRatio === 'string' && ef.aspectRatio ? ef.aspectRatio : aspectLabelFromNumber(ratio)
    const durationSec = Number(ef.videoTime) > 0 ? Number(ef.videoTime) : 5
    const titleBase = prompt ? prompt.replace(/【[^】]+】/g, '').trim().slice(0, 34) : `${tabInfo.label} #${c.id.slice(-4)}`

    const manifest = {
      schemaVersion: MATERIAL_SCHEMA_VERSION,
      id,
      kind: 'video',
      title: titleBase || `${tabInfo.label}案例`,
      titleZh: titleBase || `${tabInfo.label}案例`,
      subtitle: `${tabInfo.label} · LinkFox 电商视频`,
      category: tabInfo.key,
      categoryLabel: tabInfo.label,
      tags: ['linkfox', 'ecommerce', tabInfo.label, c.typeName].filter(Boolean),
      source: {
        provider: 'linkfox',
        collection: 'linkfox-video',
        label: 'LinkFox 电商视频',
        originalId: String(c.id),
      },
      aspectRatio: ratio,
      ratioLabel,
      durationSec,
      resolution: String(ef.resolution || '720p').toLowerCase(),
      cover: coverRel,
      thumb: thumbRel || coverRel,
      video: videoRel,
      inputs: {
        prompt: prompt || buildLinkfoxFallbackPrompt(c),
        promptZh: prompt || buildLinkfoxFallbackPrompt(c),
        mode: refRels.length > 0 ? 'reference' : 'text',
        referenceImages: refRels,
        params: {
          duration: durationSec,
          ratio: ratioLabel,
          resolution: String(ef.resolution || '720p').toLowerCase(),
          generateAudio: true,
        },
      },
      remixTarget: { kind: 'video', plugin: '@local/ai-video', action: 'aivideo-remix' },
      createdAt: new Date(Number(c.createTime) > 1e9 ? Number(c.createTime) * 1000 : Date.now()).toISOString(),
    }
    await writeFile(join(bundleDir, 'material.json'), JSON.stringify(manifest, null, 2))
    stats.linkfoxVideos += 1
  })

  // B) LinkFox Images: agent-creation + seasonal + ai-tools
  const imageSpecs = []

  // B1: Agent Creation cases (rich Chinese titles & prompts)
  const agentData = JSON.parse(await readFile(join(LINKFOX_ROOT, 'agent-creation/cases.json'), 'utf8'))
  for (const c of (agentData.cases || []).slice(0, 22)) {
    const coverSrc = resolveLinkfoxLocal(c.coverUrl, urlMap, canonicalMap)
    if (!coverSrc || !(await fileExists(coverSrc))) continue
    const refs = (Array.isArray(c.imageUrls) ? c.imageUrls : [])
      .map((u) => resolveLinkfoxLocal(u, urlMap, canonicalMap))
      .filter(Boolean)
    imageSpecs.push({
      id: `lf-agent-${sanitizeMaterialId(c.id)}`,
      title: c.title || `Agent 创作 #${c.id}`,
      category: sanitizeMaterialId(c.categoryCode || 'agent', 'agent'),
      categoryLabel: c.categoryLabel || 'Agent 创作',
      collection: 'linkfox-ecom',
      collectionLabel: 'LinkFox 电商图片',
      prompt: c.prompt || c.title || '',
      coverSrc,
      refSrcs: refs,
      aspectRatio: null,
      tags: ['linkfox', 'agent', c.categoryLabel].filter(Boolean),
      createdAt: Number(c.createTime) > 1e9 ? new Date(Number(c.createTime) * 1000).toISOString() : undefined,
    })
  }

  // B2: Seasonal festival cases (17 cases)
  const festData = JSON.parse(await readFile(join(LINKFOX_ROOT, 'seasonal/festival-cases.json'), 'utf8'))
  for (const c of (festData.cases || []).slice(0, 14)) {
    const coverSrc = resolveLinkfoxLocal(c.mainResultUrl || c.imageUrl, urlMap, canonicalMap)
    if (!coverSrc || !(await fileExists(coverSrc))) continue
    const ef = c.extendFields || {}
    const refs = [c.imageUrl, ...(Array.isArray(ef.imageList) ? ef.imageList : [])]
      .map((u) => resolveLinkfoxLocal(u, urlMap, canonicalMap))
      .filter(Boolean)
    const objTitle = Array.isArray(ef.objects) ? ef.objects.map((o) => o?.text).filter(Boolean).join(' · ') : ''
    imageSpecs.push({
      id: `lf-fest-${sanitizeMaterialId(c.id)}`,
      title: (objTitle || c.prompt || `节庆海报 #${c.id.slice(-4)}`).slice(0, 42),
      category: 'festival-marketing',
      categoryLabel: '节庆营销',
      collection: 'linkfox-ecom',
      collectionLabel: 'LinkFox 电商图片',
      prompt: c.prompt || c.promptTranslation || buildLinkfoxFallbackPrompt(c),
      coverSrc,
      refSrcs: refs,
      aspectRatio: c.ratio || null,
      tags: ['linkfox', 'festival', c.typeName].filter(Boolean),
      createdAt: Number(c.createTime) > 1e9 ? new Date(Number(c.createTime) * 1000).toISOString() : undefined,
    })
  }

  // B3: AI Tools cases balanced across tabs
  const toolsData = JSON.parse(await readFile(join(LINKFOX_ROOT, 'ai-tools/cases.json'), 'utf8'))
  const toolCaseById = new Map((toolsData.cases || []).map((c) => [c.id, c]))
  const pickedToolIds = new Set()
  const toolTabs = [
    ['product', '商品场景', 12],
    ['model', '模特出图', 10],
    ['dressing', '服饰穿戴', 8],
    ['retouch', 'AI 修图', 8],
  ]
  for (const [tabKey, label, quota] of toolTabs) {
    const ids = toolsData.tabs?.[tabKey]?.ids || []
    let added = 0
    for (const cid of ids) {
      if (added >= quota) break
      if (pickedToolIds.has(cid)) continue
      const c = toolCaseById.get(cid)
      if (!c) continue
      const coverSrc = resolveLinkfoxLocal(c.mainResultUrl || c.result1Url || c.imageUrl, urlMap, canonicalMap)
      if (!coverSrc || !(await fileExists(coverSrc))) continue
      pickedToolIds.add(cid)
      added += 1
      const ef = c.extendFields || {}
      const refs = [c.imageUrl, ef.segImageUrl, ...(Array.isArray(ef.imageList) ? ef.imageList : [])]
        .map((u) => resolveLinkfoxLocal(u, urlMap, canonicalMap))
        .filter(Boolean)
      const p = String(c.prompt || c.promptTranslation || ef.prompt || '').trim() || buildLinkfoxFallbackPrompt(c)
      imageSpecs.push({
        id: `lf-tool-${sanitizeMaterialId(c.id)}`,
        title: (c.promptTranslation || c.prompt || `${label} · ${c.typeName || cid.slice(-4)}`).slice(0, 42),
        category: sanitizeMaterialId(tabKey, 'ecom'),
        categoryLabel: label,
        collection: 'linkfox-ecom',
        collectionLabel: 'LinkFox 电商图片',
        prompt: p,
        coverSrc,
        refSrcs: refs,
        aspectRatio: ef.aspectRatio || c.ratio || null,
        tags: ['linkfox', tabKey, c.typeName].filter(Boolean),
        createdAt: Number(c.createTime) > 1e9 ? new Date(Number(c.createTime) * 1000).toISOString() : undefined,
      })
    }
  }

  await mapConcurrent(imageSpecs, 6, async (spec) => {
    const bundleDir = join(REPO_ROOT, KIND_DIRS.image, spec.id)
    await mkdir(join(bundleDir, 'inputs'), { recursive: true })
    const coverExt = extname(spec.coverSrc).toLowerCase() || '.png'
    const usedExt = await copyImageSized(spec.coverSrc, join(bundleDir, `cover${coverExt}`))
    const coverRel = `cover${usedExt}`
    const meta = await generateThumbAndMeta(join(bundleDir, coverRel), join(bundleDir, 'thumb.webp'))

    const refRels = []
    const seen = new Set()
    for (const rSrc of spec.refSrcs) {
      if (refRels.length >= 3) break
      if (seen.has(rSrc) || !(await fileExists(rSrc))) continue
      seen.add(rSrc)
      const ext = extname(rSrc).toLowerCase() || '.png'
      const targetName = `ref-${String(refRels.length + 1).padStart(2, '0')}${ext}`
      const usedRefExt = await copyImageSized(rSrc, join(bundleDir, 'inputs', targetName), 3 * 1024 * 1024)
      refRels.push(`inputs/ref-${String(refRels.length + 1).padStart(2, '0')}${usedRefExt}`)
    }

    const ratio = parseAspectRatio(spec.aspectRatio ?? meta.aspectRatio, 1)
    const ratioLabel = aspectLabelFromNumber(ratio)
    const manifest = {
      schemaVersion: MATERIAL_SCHEMA_VERSION,
      id: spec.id,
      kind: 'image',
      title: spec.title,
      titleZh: spec.title,
      subtitle: `${spec.categoryLabel} · ${spec.collectionLabel}`,
      category: spec.category,
      categoryLabel: spec.categoryLabel,
      tags: spec.tags,
      source: {
        provider: 'linkfox',
        collection: spec.collection,
        label: spec.collectionLabel,
      },
      aspectRatio: ratio,
      ratioLabel,
      cover: coverRel,
      thumb: meta.thumbOk ? 'thumb.webp' : coverRel,
      video: null,
      inputs: {
        prompt: spec.prompt,
        promptZh: spec.prompt,
        mode: refRels.length > 0 ? 'reference' : 'text',
        referenceImages: refRels,
        params: { ratio: ratioLabel },
      },
      remixTarget: { kind: 'image', plugin: '@local/canvas-studio', action: 'canvas-remix' },
      ...(spec.createdAt ? { createdAt: spec.createdAt } : {}),
    }
    await writeFile(join(bundleDir, 'material.json'), JSON.stringify(manifest, null, 2))
    stats.linkfoxImages += 1
  })
}

function evalRatioExpr(expr) {
  const s = String(expr || '1').trim()
  if (s.includes('/')) {
    const [a, b] = s.split('/').map(Number)
    if (a > 0 && b > 0) return a / b
  }
  const n = Number(s)
  return Number.isFinite(n) && n > 0 ? n : 16 / 9
}

function parseCuratedCasesTs(tsContent) {
  const TV = ['Cinema & VFX', 'Creative Ads', 'Motion & Speed', 'Fashion & Visual']
  const TI = ['Poster & KV', 'Fashion & Portrait', 'Product & 3D']

  const vMatch = tsContent.match(/const V:\s*readonly VRow\[\]\s*=\s*\[([\s\S]*?)\n\];/)
  const iMatch = tsContent.match(/const I:\s*readonly IRow\[\]\s*=\s*\[([\s\S]*?)\n\];/)

  const parseRows = (block) => {
    if (!block) return []
    const rows = []
    for (const line of block.split('\n')) {
      const trimmed = line.trim()
      if (!trimmed.startsWith('[')) continue
      try {
        const sanitized = trimmed
          .replace(/,\s*$/, '')
          .replace(/\bgptHeroHd\b/g, '"local:gptHeroHd"')
          .replace(/\bglassSculptureHd\b/g, '"local:glassSculptureHd"')
          .replace(/\blightShadowProductHd\b/g, '"local:lightShadowProductHd"')
          .replace(/\bretroPrintPosterHd\b/g, '"local:retroPrintPosterHd"')
          .replace(/\bsurreal3dPosterHd\b/g, '"local:surreal3dPosterHd"')
          .replace(/(\d+)\s*\/\s*(\d+)/g, (_, a, b) => String(Number(a) / Number(b)))
        rows.push(JSON.parse(sanitized))
      } catch {
        // ignore unparseable row
      }
    }
    return rows
  }

  return {
    videos: parseRows(vMatch?.[1]).map(([n, title, t, author, _s, aspectRatio, prompt]) => ({
      n,
      title,
      tag: TV[t] || 'Cinema & VFX',
      author,
      aspectRatio: evalRatioExpr(aspectRatio),
      prompt,
    })),
    images: parseRows(iMatch?.[1]).map(([n, title, t, bundledPoster, author, _s, aspectRatio, prompt]) => ({
      n,
      title,
      tag: TI[t] || 'Poster & KV',
      bundledPoster,
      author,
      aspectRatio: evalRatioExpr(aspectRatio),
      prompt,
    })),
  }
}

async function harvestOpengame(stats) {
  console.log('[2/2] Harvesting OpenGame materials from', OPENGAME_ROOT)
  const repoMedia = JSON.parse(await readFile(join(OPENGAME_ROOT, 'repository-media.json'), 'utf8')).files
  const mediaByName = new Map(repoMedia.map((f) => [f.path.split('/').pop(), f]))

  const curatedTs = await readFile(join(OPENGAME_ROOT, 'studio/src/motion/model-hubs/curatedCases.ts'), 'utf8')
  const { videos: sdVideos, images: giImages } = parseCuratedCasesTs(curatedTs)

  const localBundledMap = {
    'local:gptHeroHd': join(OPENGAME_ROOT, 'studio/src/motion/model-hubs/gpt-image-2-6/hero.webp'),
    'local:glassSculptureHd': join(OPENGAME_ROOT, 'studio/src/motion/scene-art/studio-glass-sculpture.avif'),
    'local:lightShadowProductHd': join(OPENGAME_ROOT, 'studio/src/motion/model-hubs/gpt-image-2-6/light-shadow-product.avif'),
    'local:retroPrintPosterHd': join(OPENGAME_ROOT, 'studio/src/motion/model-hubs/gpt-image-2-6/retro-print-poster.avif'),
    'local:surreal3dPosterHd': join(OPENGAME_ROOT, 'studio/src/motion/model-hubs/gpt-image-2-6/surreal-3d-poster.avif'),
  }

  const tagZhMap = {
    'Poster & KV': '海报与主视觉',
    'Fashion & Portrait': '时尚人像',
    'Product & 3D': '产品与 3D',
    'Cinema & VFX': '电影与特效',
    'Creative Ads': '创意广告',
    'Motion & Speed': '高速运动',
    'Fashion & Visual': '先锋视觉',
  }

  // A) OpenGame GPT Image 2.6 (all 35 curated image recipes)
  await mapConcurrent(giImages, CONCURRENCY, async (item) => {
    const id = `og-gi-${item.n}`
    const bundleDir = join(REPO_ROOT, KIND_DIRS.image, id)
    await mkdir(bundleDir, { recursive: true })

    let coverRel
    if (item.bundledPoster && localBundledMap[item.bundledPoster] && (await fileExists(localBundledMap[item.bundledPoster]))) {
      const src = localBundledMap[item.bundledPoster]
      const ext = extname(src).toLowerCase() || '.webp'
      coverRel = `cover${ext}`
      await copyFile(src, join(bundleDir, coverRel))
    } else {
      const media = mediaByName.get(`hub-gi-${item.n}.webp`)
      if (!media?.url) throw new Error(`Missing hub-gi-${item.n}.webp`)
      coverRel = 'cover.webp'
      await downloadFile(media.url, join(bundleDir, coverRel))
    }

    const meta = await generateThumbAndMeta(join(bundleDir, coverRel), join(bundleDir, 'thumb.webp'))
    const ratio = parseAspectRatio(item.aspectRatio, 1)
    const ratioLabel = aspectLabelFromNumber(ratio)
    const manifest = {
      schemaVersion: MATERIAL_SCHEMA_VERSION,
      id,
      kind: 'image',
      title: item.title,
      titleZh: item.title,
      subtitle: `${tagZhMap[item.tag] || item.tag} · GPT Image 2.6`,
      category: sanitizeMaterialId(item.tag, 'poster'),
      categoryLabel: tagZhMap[item.tag] || item.tag,
      tags: ['opengame', 'gpt-image-2-6', item.tag],
      source: {
        provider: 'opengame',
        collection: 'gpt-image-2-6',
        label: 'OpenGame · GPT Image 2.6',
        originalId: `gi-${item.n}`,
        ...(item.author ? { author: item.author } : {}),
      },
      aspectRatio: ratio,
      ratioLabel,
      cover: coverRel,
      thumb: meta.thumbOk ? 'thumb.webp' : coverRel,
      video: null,
      inputs: {
        prompt: item.prompt,
        promptZh: item.prompt,
        mode: 'text',
        referenceImages: [],
        params: { ratio: ratioLabel },
      },
      remixTarget: { kind: 'image', plugin: '@local/canvas-studio', action: 'canvas-remix' },
    }
    await writeFile(join(bundleDir, 'material.json'), JSON.stringify(manifest, null, 2))
    stats.opengameImages += 1
  })

  // B) OpenGame Nano Banana 3 (all valid featureTemplates + 5 per aesthetic category = ~58 items)
  const nb3 = JSON.parse(await readFile(join(OPENGAME_ROOT, 'studio/src/motion/model-hubs/nano-banana-3/catalog.json'), 'utf8'))
  const aesCatById = new Map((nb3.aestheticCategories || []).map((c) => [c.id, c]))
  const featCatById = new Map((nb3.featureCategories || []).map((c) => [c.id, c]))

  const nb3Picked = []
  for (const ft of (nb3.featureTemplates || []).slice(0, 14)) {
    const cat = featCatById.get(ft.category)
    nb3Picked.push({
      id: `og-${sanitizeMaterialId(ft.id)}`,
      title: ft.titleZh || ft.titleEn,
      titleEn: ft.titleEn,
      subtitle: ft.subtitleZh || ft.subtitleEn || 'Nano Banana 3',
      category: sanitizeMaterialId(ft.category, 'edit'),
      categoryLabel: cat?.zh || ft.category,
      aspectRatio: parseAspectRatio(ft.aspect, 16 / 10),
      imageUrl: ft.imageUrl,
      prompt: ft.promptZh || ft.promptEn || '',
      promptEn: ft.promptEn || ft.promptZh || '',
    })
  }

  const perCatCount = new Map()
  for (const at of nb3.aestheticTemplates || []) {
    const cur = perCatCount.get(at.category) || 0
    if (cur >= 5) continue
    perCatCount.set(at.category, cur + 1)
    const cat = aesCatById.get(at.category)
    nb3Picked.push({
      id: `og-${sanitizeMaterialId(at.id)}`,
      title: at.titleZh || at.titleEn,
      titleEn: at.titleEn,
      subtitle: at.subtitleZh || at.subtitleEn || 'Nano Banana 3',
      category: sanitizeMaterialId(at.category, 'aesthetic'),
      categoryLabel: cat?.zh || at.category,
      aspectRatio: parseAspectRatio(at.aspectRatio, 1),
      imageUrl: at.imageUrl,
      prompt: at.prompt || '',
      promptEn: at.prompt || '',
    })
  }

  await mapConcurrent(nb3Picked, CONCURRENCY, async (item) => {
    const bundleDir = join(REPO_ROOT, KIND_DIRS.image, item.id)
    await mkdir(bundleDir, { recursive: true })
    const ext = extname(new URL(item.imageUrl).pathname).toLowerCase() || '.webp'
    const coverRel = `cover${ext}`
    await downloadFile(item.imageUrl, join(bundleDir, coverRel))
    const meta = await generateThumbAndMeta(join(bundleDir, coverRel), join(bundleDir, 'thumb.webp'))
    const ratioLabel = aspectLabelFromNumber(item.aspectRatio)
    const manifest = {
      schemaVersion: MATERIAL_SCHEMA_VERSION,
      id: item.id,
      kind: 'image',
      title: item.titleEn || item.title,
      titleZh: item.title,
      subtitle: `${item.categoryLabel} · Nano Banana 3`,
      category: item.category,
      categoryLabel: item.categoryLabel,
      tags: ['opengame', 'nano-banana-3', item.categoryLabel],
      source: {
        provider: 'opengame',
        collection: 'nano-banana-3',
        label: 'OpenGame · Nano Banana 3',
        originalId: item.id,
      },
      aspectRatio: item.aspectRatio,
      ratioLabel,
      cover: coverRel,
      thumb: meta.thumbOk ? 'thumb.webp' : coverRel,
      video: null,
      inputs: {
        prompt: item.prompt,
        promptZh: item.prompt,
        mode: 'text',
        referenceImages: [],
        params: { ratio: ratioLabel },
      },
      remixTarget: { kind: 'image', plugin: '@local/canvas-studio', action: 'canvas-remix' },
    }
    await writeFile(join(bundleDir, 'material.json'), JSON.stringify(manifest, null, 2))
    stats.opengameImages += 1
  })

  // C) OpenGame Seedance 2.5 Videos (up to 28 balanced across tags)
  const sdSelected = []
  const sdPerTag = new Map()
  for (const item of sdVideos) {
    const mp4 = mediaByName.get(`hub-sd-${item.n}.mp4`)
    const webp = mediaByName.get(`hub-sd-${item.n}.webp`)
    if (!mp4?.url || !webp?.url || mp4.bytes > MAX_VIDEO_BYTES) continue
    const cnt = sdPerTag.get(item.tag) || 0
    if (cnt >= 7) continue
    sdPerTag.set(item.tag, cnt + 1)
    sdSelected.push({ item, mp4, webp })
  }

  await mapConcurrent(sdSelected, 4, async ({ item, mp4, webp }) => {
    const id = `og-sd-${item.n}`
    const bundleDir = join(REPO_ROOT, KIND_DIRS.video, id)
    await mkdir(bundleDir, { recursive: true })
    await downloadFile(webp.url, join(bundleDir, 'cover.webp'))
    await downloadFile(mp4.url, join(bundleDir, 'video.mp4'), MAX_VIDEO_BYTES)
    const meta = await generateThumbAndMeta(join(bundleDir, 'cover.webp'), join(bundleDir, 'thumb.webp'))
    const ratio = parseAspectRatio(item.aspectRatio, 16 / 9)
    const ratioLabel = aspectLabelFromNumber(ratio)
    const manifest = {
      schemaVersion: MATERIAL_SCHEMA_VERSION,
      id,
      kind: 'video',
      title: item.title,
      titleZh: item.title,
      subtitle: `${tagZhMap[item.tag] || item.tag} · Seedance 2.5`,
      category: sanitizeMaterialId(item.tag, 'cinema'),
      categoryLabel: tagZhMap[item.tag] || item.tag,
      tags: ['opengame', 'seedance-2-5', item.tag],
      source: {
        provider: 'opengame',
        collection: 'seedance-2-5',
        label: 'OpenGame · Seedance 2.5',
        originalId: `sd-${item.n}`,
        ...(item.author ? { author: item.author } : {}),
      },
      aspectRatio: ratio,
      ratioLabel,
      durationSec: 5,
      resolution: '720p',
      cover: 'cover.webp',
      thumb: meta.thumbOk ? 'thumb.webp' : 'cover.webp',
      video: 'video.mp4',
      inputs: {
        prompt: item.prompt,
        promptZh: item.prompt,
        mode: 'reference',
        referenceImages: [],
        params: {
          duration: 5,
          ratio: ratioLabel,
          resolution: '720p',
          generateAudio: true,
          model: 'doubao-seedance-2-5-260628',
        },
      },
      remixTarget: { kind: 'video', plugin: '@local/ai-video', action: 'aivideo-remix' },
    }
    await writeFile(join(bundleDir, 'material.json'), JSON.stringify(manifest, null, 2))
    stats.opengameVideos += 1
  })
}

async function main() {
  const stats = {
    linkfoxImages: 0,
    linkfoxVideos: 0,
    opengameImages: 0,
    opengameVideos: 0,
  }

  await harvestLinkfox(stats)
  await harvestOpengame(stats)

  const catalog = await scanMaterials(REPO_ROOT, { force: true })
  console.log('\n=== Harvest Complete ===')
  console.log('Stats:', JSON.stringify(stats, null, 2))
  console.log('Catalog Total:', catalog.total)
}

main().catch((err) => {
  console.error('Harvest failed:', err)
  process.exitCode = 1
})
