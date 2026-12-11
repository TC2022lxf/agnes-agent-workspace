import { inflateSync } from 'node:zlib'

const STANDARD_ACRONYMS = new Set([
  'BPA',
  'LED',
  'USB',
  'UV',
  'HD',
  'UHD',
  'PP',
  'PE',
  'ABS',
  'IPX',
  'OK',
  'USA',
  'US',
  'OZ',
  'ML',
  'XL',
  'XXL',
  'DIY',
  'SPF',
])

const PREPOSITIONS_AND_STOPWORDS = new Set([
  'for',
  'with',
  'to',
  'in',
  'on',
  'of',
  'by',
  'at',
  'from',
  'as',
  'a',
  'an',
  'the',
  'and',
  'or',
])

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function findTermMatches(text, terms, options = {}) {
  const hits = []
  const rawText = String(text ?? '')
  for (const term of terms ?? []) {
    const clean = String(term).trim().toLowerCase()
    if (!clean) continue
    const tokens = clean
      .split(/[-\s]+/)
      .filter(Boolean)
      .map(escapeRegExp)
    if (tokens.length === 0) continue
    const body = tokens.join('[-\\s]+')
    const allowInflection = options.allowInflection === true && clean.replace(/[^a-z]/g, '').length >= 4
    const suffix = allowInflection && /[a-z]$/i.test(clean) ? '(?:s|es|ed|ing)?' : ''
    const startBoundary = /^[a-z0-9]/i.test(clean) ? '\\b' : ''
    const endBoundary = /[a-z0-9]$/i.test(clean) ? `${suffix}\\b` : suffix
    const pattern = new RegExp(`${startBoundary}${body}${endBoundary}`, 'i')
    if (pattern.test(rawText)) hits.push(term)
  }
  return hits
}

function maskExemptions(text, exemptions) {
  let out = String(text ?? '')
  for (const ex of exemptions ?? []) {
    const clean = String(ex).trim().toLowerCase()
    if (!clean) continue
    const body = clean
      .split(/[-\s]+/)
      .filter(Boolean)
      .map(escapeRegExp)
      .join('[-\\s]+')
    const pattern = new RegExp(`\\b${body}\\b`, 'gi')
    out = out.replace(pattern, (m) => ' '.repeat(m.length))
  }
  return out
}

function classifyEpaDirection(hits, directions = {}) {
  const joined = hits.join(' ').toLowerCase()
  if (/natural|eco|earth|green|organic|biodegradable|plant|bio/.test(joined)) {
    return (
      directions.eco_natural ??
      '请直接说明材质的真实物理来源（如 Made from Renewable Bamboo），不要使用未经认证的环保/天然/有机声明。'
    )
  }
  if (/chemical|coating|teflon|ptfe|pfoa|paint|uncoated/.test(joined)) {
    return (
      directions.chemical_coating_free ??
      '请正面写出真实材质牌号（如 Food-Grade 304 Stainless Steel），禁止使用 chemical-free/coating-free 等“无某物”表达。'
    )
  }
  if (
    /bacter|microb|fung|vir|mold|mildew|germ|disinfect|sanitiz|steril|purif|pest|insect|bug|mosquito|rodent|moth|repel/.test(
      joined,
    )
  ) {
    return (
      directions.antimicrobial_pest ??
      '请聚焦于光滑无孔表面、易清洗结构或物理防虫网/密封圈设计，禁止使用杀菌、抑菌、防霉、驱虫等功效声明。'
    )
  }
  if (/preserv|fresh|spoil|decay|shelf life|silver|copper|zinc|titanium|bamboo/.test(joined)) {
    return (
      directions.freshness_material ??
      '请描述气密硅胶圈、真空保温时长、硬度或耐热等级等物理指标，禁止将材质与保鲜、除臭或离子功效关联。'
    )
  }
  return (
    directions.safety_health ??
    '请描述产品的正面物理属性、人体工学设计或适用场景，禁止使用 safe / non-toxic / hypoallergenic 等安全健康声明。'
  )
}

function stripTerm(text, term) {
  const clean = String(term).trim()
  const pattern =
    /^[a-z0-9]/.test(clean) && /[a-z0-9]$/.test(clean)
      ? new RegExp(`\\b${escapeRegExp(clean)}\\b`, 'gi')
      : new RegExp(escapeRegExp(clean), 'gi')
  return String(text ?? '')
    .replace(pattern, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([,.;:!?])/g, '$1')
    .trim()
}

function trimSearchTermsToBytes(text, maxBytes) {
  const words = String(text ?? '')
    .split(/\s+/)
    .filter(Boolean)
  const kept = []
  for (const w of words) {
    const candidate = [...kept, w].join(' ')
    if (Buffer.byteLength(candidate, 'utf8') > maxBytes) break
    kept.push(w)
  }
  return kept.join(' ')
}

function countAllCapsWords(text) {
  const words = String(text ?? '').match(/\b[A-Z]{2,}\b/g) ?? []
  return words.filter((w) => !STANDARD_ACRONYMS.has(w))
}

function findHtmlTags(text) {
  const matches = []
  const re = /<\s*\/?\s*([a-zA-Z0-9]+)[^>]*>/g
  for (const m of String(text ?? '').matchAll(re)) {
    matches.push({ tag: m[1].toLowerCase(), raw: m[0] })
  }
  return matches
}

function hasEmoji(text) {
  return /[\p{Extended_Pictographic}]/u.test(String(text ?? ''))
}

function extractRootWords(text) {
  return String(text ?? '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .map((w) => w.trim())
    .filter((w) => w.length > 0 && !PREPOSITIONS_AND_STOPWORDS.has(w))
}

function paethPredictor(a, b, c) {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  if (pb <= pc) return b
  return c
}

function unfilterPngScanlines(raw, width, height, bpp) {
  const stride = width * bpp
  const out = Buffer.alloc(height * stride)
  let inPos = 0
  for (let y = 0; y < height; y += 1) {
    const filter = raw[inPos++]
    const rowOut = y * stride
    const prevOut = (y - 1) * stride
    for (let x = 0; x < stride; x += 1) {
      const val = raw[inPos++]
      const a = x >= bpp ? out[rowOut + x - bpp] : 0
      const b = y > 0 ? out[prevOut + x] : 0
      const c = y > 0 && x >= bpp ? out[prevOut + x - bpp] : 0
      let recon
      if (filter === 0) recon = val
      else if (filter === 1) recon = (val + a) & 0xff
      else if (filter === 2) recon = (val + b) & 0xff
      else if (filter === 3) recon = (val + ((a + b) >> 1)) & 0xff
      else if (filter === 4) recon = (val + paethPredictor(a, b, c)) & 0xff
      else throw new Error(`Unsupported PNG filter type ${filter}`)
      out[rowOut + x] = recon
    }
  }
  return out
}

export function inspectImageBytes(bytes, whiteRgbThreshold = 245) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes)
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  if (buf.length >= 33 && buf.subarray(0, 8).equals(sig)) {
    let pos = 8
    let width = 0
    let height = 0
    let bitDepth = 0
    let colorType = 0
    const idatParts = []
    while (pos + 8 <= buf.length) {
      const len = buf.readUInt32BE(pos)
      const type = buf.subarray(pos + 4, pos + 8).toString('ascii')
      const dataStart = pos + 8
      const dataEnd = dataStart + len
      if (dataEnd + 4 > buf.length) throw new Error('CORRUPT_PNG: truncated chunk')
      const data = buf.subarray(dataStart, dataEnd)
      if (type === 'IHDR') {
        if (len < 13) throw new Error('CORRUPT_PNG: invalid IHDR length')
        width = data.readUInt32BE(0)
        height = data.readUInt32BE(4)
        bitDepth = data[8]
        colorType = data[9]
      } else if (type === 'IDAT') {
        idatParts.push(data)
      } else if (type === 'IEND') {
        break
      }
      pos = dataEnd + 4
    }
    if (width <= 0 || height <= 0 || idatParts.length === 0) {
      throw new Error('CORRUPT_PNG: missing IHDR dimensions or IDAT payload')
    }
    let whiteBorderRatio = null
    if (bitDepth === 8 && (colorType === 2 || colorType === 6)) {
      const bpp = colorType === 2 ? 3 : 4
      const inflated = inflateSync(Buffer.concat(idatParts))
      const pixels = unfilterPngScanlines(inflated, width, height, bpp)
      const borderDepth = Math.max(2, Math.floor(Math.min(width, height) * 0.03))
      let borderChecked = 0
      let borderWhite = 0
      const isWhiteAt = (x, y) => {
        const idx = (y * width + x) * bpp
        const a = bpp === 4 ? pixels[idx + 3] : 255
        if (a < 245) return false
        return (
          pixels[idx] >= whiteRgbThreshold &&
          pixels[idx + 1] >= whiteRgbThreshold &&
          pixels[idx + 2] >= whiteRgbThreshold
        )
      }
      const step = Math.max(1, Math.floor(Math.min(width, height) / 200))
      for (let y = 0; y < height; y += step) {
        for (let x = 0; x < width; x += step) {
          const onBorder =
            x < borderDepth || x >= width - borderDepth || y < borderDepth || y >= height - borderDepth
          if (!onBorder) continue
          borderChecked += 1
          if (isWhiteAt(x, y)) borderWhite += 1
        }
      }
      whiteBorderRatio = borderChecked > 0 ? Number((borderWhite / borderChecked).toFixed(4)) : 1
    }
    return {
      format: 'png',
      width,
      height,
      aspectRatio: Number((width / height).toFixed(4)),
      whiteBorderRatio,
    }
  }

  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let pos = 2
    while (pos + 4 < buf.length) {
      if (buf[pos] !== 0xff) {
        pos += 1
        continue
      }
      const marker = buf[pos + 1]
      if (marker === 0xd8 || marker === 0xd9) {
        pos += 2
        continue
      }
      const segLen = buf.readUInt16BE(pos + 2)
      if (marker >= 0xc0 && marker <= 0xc3 && pos + 9 < buf.length) {
        const height = buf.readUInt16BE(pos + 5)
        const width = buf.readUInt16BE(pos + 7)
        return {
          format: 'jpeg',
          width,
          height,
          aspectRatio: Number((width / height).toFixed(4)),
          whiteBorderRatio: null,
        }
      }
      pos += 2 + Math.max(2, segLen)
    }
    throw new Error('CORRUPT_JPEG: SOF dimension marker not found')
  }
  throw new Error('UNSUPPORTED_IMAGE_FORMAT: only PNG and JPEG bytes are supported.')
}

function runEpaScanOnField(add, target, text, prohibited) {
  const epaTerms = prohibited.epaHealthClaims ?? []
  const epaHits = findTermMatches(text, epaTerms, { allowInflection: true })
  if (epaHits.length > 0) {
    add({
      ruleId: 'US_EPA_PROHIBITED_CLAIM',
      target,
      category: 'epa_health_claim',
      ruleOrigin: 'official',
      ruleTier: 1,
      checkLayer: 'deterministic',
      severity: 'blocker',
      message: `${target} 命中 EPA/健康声明违禁词：${epaHits.join(', ')}。请参照 G3 安全替代方向用物理/材质属性整段重写，禁止简单删词。`,
      evidence: epaHits.join(', '),
      replacementGuidance: classifyEpaDirection(epaHits, prohibited.epaReplacementDirections),
    })
  }
  const masked = maskExemptions(text, prohibited.epaSafeCareExemptions ?? [])
  const ctxHits = findTermMatches(masked, prohibited.epaContextualTerms ?? [])
  if (ctxHits.length > 0) {
    add({
      ruleId: 'US_EPA_CONTEXTUAL_CLAIM',
      target,
      category: 'epa_health_claim',
      ruleOrigin: 'official',
      ruleTier: 1,
      checkLayer: 'deterministic',
      severity: 'warning',
      message: `${target} 出现语境敏感词（${ctxHits.join(', ')}），请确认未暗示安全、健康或杀菌净化功效。`,
      evidence: ctxHits.join(', '),
      replacementGuidance: classifyEpaDirection(ctxHits, prohibited.epaReplacementDirections),
    })
  }
}

function summarizeByTier(findings) {
  const summary = {
    official: { blockingCount: 0, warningCount: 0 },
    personal: { blockingCount: 0, warningCount: 0 },
    taskBrief: { blockingCount: 0, warningCount: 0 },
  }
  for (const f of findings) {
    const bucket =
      f.ruleOrigin === 'personal'
        ? summary.personal
        : f.ruleOrigin === 'task_brief'
          ? summary.taskBrief
          : summary.official
    if (f.severity === 'blocker') bucket.blockingCount += 1
    else if (f.severity === 'warning') bucket.warningCount += 1
  }
  return summary
}

export async function runQuickCheck(fs, listing, rules, options = {}) {
  const findings = []
  let seq = 1
  const add = (item) => {
    findings.push({
      id: `quick-${seq++}`,
      ruleOrigin: 'official',
      ruleTier: 1,
      checkLayer: 'deterministic',
      ...item,
    })
  }

  const title = typeof listing?.title === 'string' ? listing.title : ''
  const highlights = typeof listing?.highlights === 'string' ? listing.highlights : ''
  const bullets = Array.isArray(listing?.bullets) ? listing.bullets : []
  const description = typeof listing?.description === 'string' ? listing.description : ''
  const searchTerms = typeof listing?.searchTerms === 'string' ? listing.searchTerms : ''
  const ownBrand = String(listing?.brand ?? '')
    .trim()
    .toLowerCase()

  const titleRules = rules.title ?? {}
  const bulletRules = rules.bullets ?? {}
  const descRules = rules.description ?? {}
  const searchRules = rules.searchTerms ?? {}
  const prohibited = rules.prohibitedTerms ?? {}
  const watchlist = (prohibited.highRiskBrands ?? []).filter((b) => b.toLowerCase() !== ownBrand)
  const maxBytes = searchRules.maxBytesUtf8 ?? 250
  const searchBytes = Buffer.byteLength(searchTerms, 'utf8')
  const personal = options.personalPreferences ?? null
  const brief = options.brief ?? null
  const keywordCoverage = []

  if (!options.imagesOnly) {
    // =========================================================================
    // TIER 1: OFFICIAL AMAZON US + EPA RULES
    // =========================================================================
    const combinedTitle = highlights ? `${title} ${highlights}`.trim() : title
    if (combinedTitle.length > (titleRules.maxChars ?? 200)) {
      add({
        ruleId: 'US_TITLE_MAX_CHARS',
        target: 'title',
        category: 'amazon_policy',
        severity: 'blocker',
        message: highlights
          ? `标题与亮点合并共 ${combinedTitle.length} 字符，超过亚马逊美国站上限 ${titleRules.maxChars ?? 200} 字符。`
          : `标题当前 ${title.length} 字符，超过亚马逊美国站上限 ${titleRules.maxChars ?? 200} 字符。`,
        evidence: `length=${combinedTitle.length}`,
        suggestedPatch: highlights
          ? undefined
          : {
              target: 'title',
              value: title.slice(0, titleRules.maxChars ?? 200).trim(),
              reason: `将标题精简至不超过 ${titleRules.maxChars ?? 200} 字符。`,
            },
      })
    }
    if (title.length < (titleRules.minChars ?? 40)) {
      add({
        ruleId: 'US_TITLE_MIN_CHARS',
        target: 'title',
        category: 'amazon_policy',
        severity: 'warning',
        message: `标题当前 ${title.length} 字符，低于建议下限 ${titleRules.minChars ?? 40} 字符。`,
        evidence: `length=${title.length}`,
      })
    }
    const capsWords = countAllCapsWords(title)
    if (capsWords.length > (titleRules.maxAllCapsWords ?? 1)) {
      add({
        ruleId: 'US_TITLE_ALL_CAPS',
        target: 'title',
        category: 'amazon_policy',
        severity: 'blocker',
        message: `标题包含 ${capsWords.length} 个全大写词（${capsWords.join(', ')}），超过上限 ${titleRules.maxAllCapsWords ?? 1} 个。`,
        evidence: capsWords.join(', '),
        suggestedPatch: {
          target: 'title',
          value: title.replace(/\b([A-Z]{2,})\b/g, (w) =>
            STANDARD_ACRONYMS.has(w) ? w : w[0] + w.slice(1).toLowerCase(),
          ),
          reason: '将全大写词转为首字母大写（Title Case）。',
        },
      })
    }
    const badCharsFound = (titleRules.forbidChars ?? []).filter((ch) => title.includes(ch))
    if (badCharsFound.length > 0) {
      let cleaned = title
      for (const ch of badCharsFound) cleaned = cleaned.split(ch).join('')
      add({
        ruleId: 'US_TITLE_FORBIDDEN_CHARS',
        target: 'title',
        category: 'amazon_policy',
        severity: 'blocker',
        message: `标题包含官方禁用字符：${badCharsFound.join(' ')}。`,
        evidence: badCharsFound.join(' '),
        suggestedPatch: {
          target: 'title',
          value: cleaned.replace(/\s{2,}/g, ' ').trim(),
          reason: '移除标题中的官方禁用符号。',
        },
      })
    }
    if (titleRules.forbidHtml && findHtmlTags(title).length > 0) {
      add({
        ruleId: 'US_TITLE_HTML',
        target: 'title',
        category: 'amazon_policy',
        severity: 'blocker',
        message: '标题禁止包含 HTML 标签。',
        evidence: findHtmlTags(title)
          .map((t) => t.raw)
          .join(', '),
      })
    }
    for (const [groupName, groupTerms] of [
      ['promotional', prohibited.promotional],
      ['medicalClaims', prohibited.medicalClaims],
      ['restrictedSuperlatives', prohibited.restrictedSuperlatives],
    ]) {
      const hits = findTermMatches(title, groupTerms)
      if (hits.length > 0) {
        let cleaned = title
        for (const h of hits) cleaned = stripTerm(cleaned, h)
        add({
          ruleId: `US_PROHIBITED_${groupName.toUpperCase()}`,
          target: 'title',
          category: 'amazon_policy',
          severity: 'blocker',
          message: `标题包含官方违禁词（${groupName}）：${hits.join(', ')}。`,
          evidence: hits.join(', '),
          suggestedPatch: {
            target: 'title',
            value: cleaned,
            reason: `移除标题违禁词（${groupName}）：${hits.join(', ')}`,
          },
        })
      }
    }
    runEpaScanOnField(add, 'title', title, prohibited)
    if (highlights) {
      runEpaScanOnField(add, 'highlights', highlights, prohibited)
      for (const [groupName, groupTerms] of [
        ['promotional', prohibited.promotional],
        ['medicalClaims', prohibited.medicalClaims],
        ['restrictedSuperlatives', prohibited.restrictedSuperlatives],
      ]) {
        const hits = findTermMatches(highlights, groupTerms)
        if (hits.length > 0) {
          add({
            ruleId: `US_PROHIBITED_${groupName.toUpperCase()}`,
            target: 'highlights',
            category: 'amazon_policy',
            severity: 'blocker',
            message: `亮点（Highlights）包含官方违禁词（${groupName}）：${hits.join(', ')}。`,
            evidence: hits.join(', '),
          })
        }
      }
    }
    for (const brand of watchlist) {
      const re = new RegExp(`\\b${escapeRegExp(brand)}\\b`, 'i')
      if (re.test(title)) {
        add({
          ruleId: 'US_TRADEMARK_WATCHLIST_HIT',
          target: 'title',
          category: 'trademark_ip',
          severity: 'blocker',
          message: `标题中检测到第三方品牌 "${brand}"，未经授权引用存在商标侵权下架风险。`,
          evidence: brand,
        })
      }
    }

    // Bullets
    const minBullets = bulletRules.minCount ?? 5
    const maxBullets = bulletRules.maxCount ?? 5
    if (bullets.length < minBullets || bullets.length > maxBullets) {
      add({
        ruleId: 'US_BULLETS_COUNT',
        target: 'bullets',
        category: 'amazon_policy',
        severity: 'blocker',
        message: `五点描述数量应为 ${minBullets}..${maxBullets} 条，当前为 ${bullets.length} 条。`,
        evidence: `count=${bullets.length}`,
      })
    }
    bullets.forEach((bullet, idx) => {
      const text = String(bullet ?? '')
      const target = `bullets[${idx}]`
      if (text.length < (bulletRules.minCharsPerBullet ?? 30)) {
        add({
          ruleId: 'US_BULLET_MIN_CHARS',
          target,
          category: 'amazon_policy',
          severity: 'warning',
          message: `第 ${idx + 1} 条卖点当前 ${text.length} 字符，低于建议下限 ${bulletRules.minCharsPerBullet ?? 30} 字符。`,
          evidence: `length=${text.length}`,
        })
      }
      if (text.length > (bulletRules.maxCharsPerBullet ?? 500)) {
        add({
          ruleId: 'US_BULLET_MAX_CHARS',
          target,
          category: 'amazon_policy',
          severity: 'blocker',
          message: `第 ${idx + 1} 条卖点当前 ${text.length} 字符，超过上限 ${bulletRules.maxCharsPerBullet ?? 500} 字符。`,
          evidence: `length=${text.length}`,
          suggestedPatch: {
            target,
            value: text.slice(0, bulletRules.maxCharsPerBullet ?? 500).trim(),
            reason: `将第 ${idx + 1} 条卖点精简至不超过 ${bulletRules.maxCharsPerBullet ?? 500} 字符。`,
          },
        })
      }
      if (bulletRules.forbidHtml && findHtmlTags(text).length > 0) {
        add({
          ruleId: 'US_BULLET_HTML',
          target,
          category: 'amazon_policy',
          severity: 'blocker',
          message: `第 ${idx + 1} 条卖点禁止包含 HTML 标签。`,
          evidence: findHtmlTags(text)
            .map((t) => t.raw)
            .join(', '),
        })
      }
      if (bulletRules.forbidEmoji && hasEmoji(text)) {
        add({
          ruleId: 'US_BULLET_EMOJI',
          target,
          category: 'amazon_policy',
          severity: 'blocker',
          message: `第 ${idx + 1} 条卖点包含 Emoji 表情符号，违反亚马逊美国站规范。`,
          evidence: text,
        })
      }
      for (const [groupName, groupTerms] of [
        ['promotional', prohibited.promotional],
        ['medicalClaims', prohibited.medicalClaims],
        ['restrictedSuperlatives', prohibited.restrictedSuperlatives],
      ]) {
        const hits = findTermMatches(text, groupTerms)
        if (hits.length > 0) {
          let cleaned = text
          for (const h of hits) cleaned = stripTerm(cleaned, h)
          add({
            ruleId: `US_PROHIBITED_${groupName.toUpperCase()}`,
            target,
            category: 'amazon_policy',
            severity: 'blocker',
            message: `第 ${idx + 1} 条卖点包含官方违禁词（${groupName}）：${hits.join(', ')}。`,
            evidence: hits.join(', '),
            suggestedPatch: {
              target,
              value: cleaned,
              reason: `移除第 ${idx + 1} 条卖点中的违禁词（${groupName}）。`,
            },
          })
        }
      }
      runEpaScanOnField(add, target, text, prohibited)
      for (const brand of watchlist) {
        const re = new RegExp(`\\b${escapeRegExp(brand)}\\b`, 'i')
        if (re.test(text)) {
          const isCompat = new RegExp(`compatible\\s+with\\s+[^.]*\\b${escapeRegExp(brand)}\\b`, 'i').test(
            text,
          )
          add({
            ruleId: 'US_TRADEMARK_WATCHLIST_HIT',
            target,
            category: 'trademark_ip',
            severity: isCompat ? 'warning' : 'blocker',
            message: isCompat
              ? `第 ${idx + 1} 条卖点出现兼容性品牌词 "${brand}"，请确认符合兼容描述规范。`
              : `第 ${idx + 1} 条卖点检测到第三方品牌 "${brand}"，存在商标侵权风险。`,
            evidence: brand,
          })
        }
      }
    })

    // Description
    if (description.length < (descRules.minChars ?? 100)) {
      add({
        ruleId: 'US_DESCRIPTION_MIN_CHARS',
        target: 'description',
        category: 'amazon_policy',
        severity: 'warning',
        message: `商品长描述当前 ${description.length} 字符，低于建议下限 ${descRules.minChars ?? 100} 字符。`,
        evidence: `length=${description.length}`,
      })
    }
    if (description.length > (descRules.maxChars ?? 2000)) {
      add({
        ruleId: 'US_DESCRIPTION_MAX_CHARS',
        target: 'description',
        category: 'amazon_policy',
        severity: 'blocker',
        message: `商品长描述当前 ${description.length} 字符，超过上限 ${descRules.maxChars ?? 2000} 字符。`,
        evidence: `length=${description.length}`,
        suggestedPatch: {
          target: 'description',
          value: description.slice(0, descRules.maxChars ?? 2000).trim(),
          reason: `将商品长描述精简至不超过 ${descRules.maxChars ?? 2000} 字符。`,
        },
      })
    }
    const allowedTags = new Set((descRules.allowedHtmlTags ?? []).map((t) => t.toLowerCase()))
    const disallowedDescTags = findHtmlTags(description).filter((t) => !allowedTags.has(t.tag))
    if (disallowedDescTags.length > 0) {
      add({
        ruleId: 'US_DESCRIPTION_DISALLOWED_HTML',
        target: 'description',
        category: 'amazon_policy',
        severity: 'blocker',
        message: `商品长描述包含不允许的 HTML 标签：${disallowedDescTags.map((t) => `<${t.tag}>`).join(', ')}。`,
        evidence: disallowedDescTags.map((t) => t.raw).join(', '),
        suggestedPatch: {
          target: 'description',
          value: description.replace(/<\s*\/?\s*(?!(?:p|br|b|strong|ul|li)\b)[a-zA-Z0-9]+[^>]*>/gi, ''),
          reason: '清除商品长描述中不允许的 HTML 标签。',
        },
      })
    }
    for (const [groupName, groupTerms] of [
      ['promotional', prohibited.promotional],
      ['medicalClaims', prohibited.medicalClaims],
      ['restrictedSuperlatives', prohibited.restrictedSuperlatives],
    ]) {
      const hits = findTermMatches(description, groupTerms)
      if (hits.length > 0) {
        add({
          ruleId: `US_PROHIBITED_${groupName.toUpperCase()}`,
          target: 'description',
          category: 'amazon_policy',
          severity: 'blocker',
          message: `商品长描述包含官方违禁词（${groupName}）：${hits.join(', ')}。`,
          evidence: hits.join(', '),
        })
      }
    }
    runEpaScanOnField(add, 'description', description, prohibited)

    // Search terms
    if (searchBytes > maxBytes) {
      add({
        ruleId: 'US_SEARCH_TERMS_MAX_BYTES',
        target: 'searchTerms',
        category: 'amazon_policy',
        severity: 'blocker',
        message: `后台搜索词当前为 ${searchBytes} UTF-8 字节，超过亚马逊美国站上限 ${maxBytes} 字节。`,
        evidence: `bytes=${searchBytes}, maxBytes=${maxBytes}`,
        suggestedPatch: {
          target: 'searchTerms',
          value: trimSearchTermsToBytes(searchTerms, maxBytes),
          reason: `将后台搜索词裁剪至不超过 ${maxBytes} UTF-8 字节。`,
        },
      })
    }
    if (searchRules.forbidPunctuation && /[,;:.!?]/.test(searchTerms)) {
      add({
        ruleId: 'US_SEARCH_TERMS_PUNCTUATION',
        target: 'searchTerms',
        category: 'amazon_policy',
        severity: 'warning',
        message: '后台搜索词应仅使用空格分隔，不建议包含标点符号。',
        evidence: searchTerms,
        suggestedPatch: {
          target: 'searchTerms',
          value: searchTerms
            .replace(/[,;:.!?]+/g, ' ')
            .replace(/\s{2,}/g, ' ')
            .trim(),
          reason: '移除后台搜索词中的标点符号。',
        },
      })
    }
    if (searchRules.forbidAsins && /\bB0[A-Z0-9]{8}\b/i.test(searchTerms)) {
      add({
        ruleId: 'US_SEARCH_TERMS_ASIN',
        target: 'searchTerms',
        category: 'amazon_policy',
        severity: 'blocker',
        message: '后台搜索词禁止填入 ASIN 编码。',
        evidence: (searchTerms.match(/\bB0[A-Z0-9]{8}\b/gi) ?? []).join(', '),
        suggestedPatch: {
          target: 'searchTerms',
          value: searchTerms
            .replace(/\bB0[A-Z0-9]{8}\b/gi, '')
            .replace(/\s{2,}/g, ' ')
            .trim(),
          reason: '移除后台搜索词中的 ASIN 编码。',
        },
      })
    }
    runEpaScanOnField(add, 'searchTerms', searchTerms, prohibited)
    for (const brand of watchlist) {
      const re = new RegExp(`\\b${escapeRegExp(brand)}\\b`, 'i')
      if (re.test(searchTerms)) {
        add({
          ruleId: 'US_SEARCH_TERMS_BRAND_IP',
          target: 'searchTerms',
          category: 'trademark_ip',
          severity: 'blocker',
          message: `后台搜索词中检测到第三方品牌 "${brand}"，存在品牌侵权风险。`,
          evidence: brand,
        })
      }
    }

    // =========================================================================
    // TIER 2: PERSONAL PREFERENCES (SOP SOFT RULES)
    // =========================================================================
    if (personal && personal.enabled !== false) {
      const prefSev = (section) =>
        personal.strict || section?.strict ? 'blocker' : (personal.defaultSeverity ?? 'warning')

      // Personal prohibited terms
      const personalBanned = personal.prohibitedTerms?.personalBannedWords ?? []
      if (personalBanned.length > 0) {
        const pSev = prefSev(personal.prohibitedTerms)
        const textFields = [
          ['title', title],
          ...(highlights ? [['highlights', highlights]] : []),
          ...bullets.map((b, i) => [`bullets[${i}]`, String(b ?? '')]),
          ['description', description],
          ['searchTerms', searchTerms],
        ]
        for (const [fTarget, fText] of textFields) {
          const hits = findTermMatches(fText, personalBanned, { allowInflection: true })
          if (hits.length > 0) {
            let cleaned = fText
            for (const h of hits) cleaned = stripTerm(cleaned, h)
            add({
              ruleId: 'PERSONAL_PROHIBITED_TERM',
              target: fTarget,
              category: 'personal_prohibited_term',
              ruleOrigin: 'personal',
              ruleTier: 2,
              severity: pSev,
              message: `${fTarget} 命中个人违禁词：${hits.join(', ')}。`,
              evidence: hits.join(', '),
              suggestedPatch: {
                target: fTarget,
                value: cleaned,
                reason: `移除个人违禁词：${hits.join(', ')}`,
              },
            })
          }
        }
      }

      // Title preferences
      const tPref = personal.title
      if (tPref && tPref.enabled !== false) {
        const sev = prefSev(tPref)
        if (
          (typeof tPref.minChars === 'number' && title.length < tPref.minChars) ||
          (typeof tPref.maxChars === 'number' && title.length > tPref.maxChars)
        ) {
          add({
            ruleId: 'PERSONAL_TITLE_CHAR_RANGE',
            target: 'title',
            category: 'personal_preference',
            ruleOrigin: 'personal',
            ruleTier: 2,
            severity: sev,
            message: `标题当前 ${title.length} 字符，不在个人 SOP 偏好的 ${tPref.minChars ?? 60}–${tPref.maxChars ?? 75} 字符区间内。`,
            evidence: `length=${title.length}`,
          })
        }
        if (
          tPref.brandFirst &&
          ownBrand &&
          ownBrand !== 'generic' &&
          ownBrand !== 'unbranded' &&
          !title.toLowerCase().startsWith(ownBrand)
        ) {
          add({
            ruleId: 'PERSONAL_TITLE_BRAND_FIRST',
            target: 'title',
            category: 'personal_preference',
            ruleOrigin: 'personal',
            ruleTier: 2,
            severity: sev,
            message: `个人 SOP 偏好将品牌名 "${listing.brand}" 置于标题最开头。`,
            evidence: title.slice(0, 40),
          })
        }
        if (tPref.requireColonSeparator) {
          const colonIdx = title.indexOf(':')
          if (colonIdx === -1 || /\s:/.test(title) || !/:\s/.test(title)) {
            add({
              ruleId: 'PERSONAL_TITLE_COLON_FORMAT',
              target: 'title',
              category: 'personal_preference',
              ruleOrigin: 'personal',
              ruleTier: 2,
              severity: sev,
              message: '个人 SOP 要求标题使用冒号分隔，且冒号前无空格、冒号后留一空格（": "）。',
              evidence: title.slice(0, 60),
            })
          } else if (typeof tPref.urlRootsBeforeColon === 'number') {
            const beforeColon = title.slice(0, colonIdx)
            const roots = extractRootWords(beforeColon)
            if (roots.length !== tPref.urlRootsBeforeColon) {
              add({
                ruleId: 'PERSONAL_TITLE_URL_ROOTS',
                target: 'title',
                category: 'personal_preference',
                ruleOrigin: 'personal',
                ruleTier: 2,
                severity: sev,
                message: `标题冒号前实词词根数为 ${roots.length}（${roots.join(', ')}），个人 SOP 要求恰好 ${tPref.urlRootsBeforeColon} 个 URL 词根。`,
                evidence: beforeColon,
              })
            }
          }
        }
        const extraBad = (tPref.forbidExtraChars ?? []).filter((ch) => title.includes(ch))
        if (extraBad.length > 0) {
          add({
            ruleId: 'PERSONAL_TITLE_EXTRA_CHARS',
            target: 'title',
            category: 'personal_preference',
            ruleOrigin: 'personal',
            ruleTier: 2,
            severity: sev,
            message: `标题包含个人 SOP 不建议使用的符号：${extraBad.join(' ')}。`,
            evidence: extraBad.join(' '),
          })
        }
      }

      // Highlights preferences
      const hPref = personal.highlights
      if (hPref && hPref.enabled !== false && highlights) {
        const sev = prefSev(hPref)
        if (
          (typeof hPref.minChars === 'number' && highlights.length < hPref.minChars) ||
          (typeof hPref.maxChars === 'number' && highlights.length > hPref.maxChars)
        ) {
          add({
            ruleId: 'PERSONAL_HIGHLIGHTS_CHAR_RANGE',
            target: 'highlights',
            category: 'personal_preference',
            ruleOrigin: 'personal',
            ruleTier: 2,
            severity: sev,
            message: `亮点（Highlights）当前 ${highlights.length} 字符，不在个人 SOP 偏好的 ${hPref.minChars ?? 100}–${hPref.maxChars ?? 125} 字符区间内。`,
            evidence: `length=${highlights.length}`,
          })
        }
        if (typeof hPref.maxRootRepetitionWithTitle === 'number') {
          const brandRoots = new Set(extractRootWords(listing?.brand ?? ''))
          const counts = new Map()
          for (const w of [...extractRootWords(title), ...extractRootWords(highlights)]) {
            if (brandRoots.has(w)) continue
            counts.set(w, (counts.get(w) ?? 0) + 1)
          }
          const repeated = [...counts.entries()]
            .filter(([, c]) => c > hPref.maxRootRepetitionWithTitle)
            .map(([w, c]) => `${w}(${c})`)
          if (repeated.length > 0) {
            add({
              ruleId: 'PERSONAL_TITLE_ROOT_DEDUP',
              target: 'highlights',
              category: 'personal_preference',
              ruleOrigin: 'personal',
              ruleTier: 2,
              severity: sev,
              message: `标题与亮点合并后词根重复超过 ${hPref.maxRootRepetitionWithTitle} 次：${repeated.join(', ')}。`,
              evidence: repeated.join(', '),
            })
          }
        }
      }

      // Bullets preferences
      const bPref = personal.bullets
      if (bPref && bPref.enabled !== false) {
        const sev = prefSev(bPref)
        const lengths = bullets.map((b) => String(b ?? '').length)
        if (lengths.length >= 2 && typeof bPref.maxCharSpread === 'number') {
          const spread = Math.max(...lengths) - Math.min(...lengths)
          if (spread > bPref.maxCharSpread) {
            add({
              ruleId: 'PERSONAL_BULLET_SPREAD',
              target: 'bullets',
              category: 'personal_preference',
              ruleOrigin: 'personal',
              ruleTier: 2,
              severity: sev,
              message: `五点描述长度极差（最长减最短）为 ${spread} 字符，超过个人 SOP 上限 ${bPref.maxCharSpread} 字符。`,
              evidence: `lengths=${lengths.join(',')}`,
            })
          }
        }
        bullets.forEach((bullet, idx) => {
          const raw = String(bullet ?? '')
          const plain = raw.replace(/\*\*/g, '').trim()
          const bTarget = `bullets[${idx}]`
          if (
            (typeof bPref.minCharsPerBullet === 'number' && plain.length < bPref.minCharsPerBullet) ||
            (typeof bPref.maxCharsPerBullet === 'number' && plain.length > bPref.maxCharsPerBullet)
          ) {
            add({
              ruleId: 'PERSONAL_BULLET_CHAR_RANGE',
              target: bTarget,
              category: 'personal_preference',
              ruleOrigin: 'personal',
              ruleTier: 2,
              severity: sev,
              message: `第 ${idx + 1} 条卖点当前 ${plain.length} 字符，不在个人 SOP 偏好的 ${bPref.minCharsPerBullet ?? 280}–${bPref.maxCharsPerBullet ?? 350} 字符区间内。`,
              evidence: `length=${plain.length}`,
            })
          }
          const sep = bPref.subheadingSeparator ?? ': '
          const sepIdx = plain.indexOf(sep)
          if (sepIdx !== -1 && typeof bPref.maxSubheadingWords === 'number') {
            const subWords = plain.slice(0, sepIdx).trim().split(/\s+/).filter(Boolean)
            if (subWords.length > bPref.maxSubheadingWords) {
              add({
                ruleId: 'PERSONAL_BULLET_SUBHEADING',
                target: bTarget,
                category: 'personal_preference',
                ruleOrigin: 'personal',
                ruleTier: 2,
                severity: sev,
                message: `第 ${idx + 1} 条卖点小标题共 ${subWords.length} 个词，超过个人 SOP 上限 ${bPref.maxSubheadingWords} 词。`,
                evidence: subWords.join(' '),
              })
            }
          }
          if (bPref.forbidTrailingPunctuation && /[.!?,;:]$/.test(plain)) {
            add({
              ruleId: 'PERSONAL_BULLET_TRAILING_PUNCT',
              target: bTarget,
              category: 'personal_preference',
              ruleOrigin: 'personal',
              ruleTier: 2,
              severity: sev,
              message: `第 ${idx + 1} 条卖点末尾带有标点，个人 SOP 规范建议结尾不加标点。`,
              evidence: plain.slice(-20),
            })
          }
          if (bPref.forbidStartWithThis) {
            const body = sepIdx !== -1 ? plain.slice(sepIdx + sep.length).trim() : plain
            if (/^This\b/i.test(body)) {
              add({
                ruleId: 'PERSONAL_BULLET_START_THIS',
                target: bTarget,
                category: 'personal_preference',
                ruleOrigin: 'personal',
                ruleTier: 2,
                severity: sev,
                message: `第 ${idx + 1} 条卖点正文以 "This" 开头，个人 SOP 建议避免该句式。`,
                evidence: body.slice(0, 30),
              })
            }
          }
        })
      }

      // Description preferences
      const dPref = personal.description
      if (dPref && dPref.enabled !== false) {
        const sev = prefSev(dPref)
        if (
          (typeof dPref.minChars === 'number' && description.length < dPref.minChars) ||
          (typeof dPref.maxChars === 'number' && description.length > dPref.maxChars)
        ) {
          add({
            ruleId: 'PERSONAL_DESC_CHAR_RANGE',
            target: 'description',
            category: 'personal_preference',
            ruleOrigin: 'personal',
            ruleTier: 2,
            severity: sev,
            message: `商品长描述当前 ${description.length} 字符，不在个人 SOP 偏好的 ${dPref.minChars ?? 1700}–${dPref.maxChars ?? 2000} 字符区间内。`,
            evidence: `length=${description.length}`,
          })
        }
        if (dPref.plainTextOnly && findHtmlTags(description).length > 0) {
          add({
            ruleId: 'PERSONAL_DESC_PLAIN_TEXT',
            target: 'description',
            category: 'personal_preference',
            ruleOrigin: 'personal',
            ruleTier: 2,
            severity: sev,
            message: '个人 SOP 偏好纯文本格式长描述，不使用 HTML 标签。',
            evidence: findHtmlTags(description)
              .map((t) => t.raw)
              .join(', '),
          })
        }
        if (typeof dPref.targetParagraphCount === 'number' && description.length >= 400) {
          const paras = description
            .split(/\r?\n\s*\r?\n/)
            .map((p) => p.trim())
            .filter(Boolean)
          if (paras.length !== dPref.targetParagraphCount) {
            add({
              ruleId: 'PERSONAL_DESC_PARAGRAPH_COUNT',
              target: 'description',
              category: 'personal_preference',
              ruleOrigin: 'personal',
              ruleTier: 2,
              severity: sev,
              message: `长描述当前为 ${paras.length} 段，个人 SOP 建议按空行分为 ${dPref.targetParagraphCount} 段。`,
              evidence: `paragraphs=${paras.length}`,
            })
          }
        }
      }

      // Search terms preferences
      const stPref = personal.searchTerms
      if (stPref && stPref.enabled !== false && searchTerms.trim()) {
        const sev = prefSev(stPref)
        if (stPref.requireLowercase && /[A-Z]/.test(searchTerms)) {
          add({
            ruleId: 'PERSONAL_ST_LOWERCASE',
            target: 'searchTerms',
            category: 'personal_preference',
            ruleOrigin: 'personal',
            ruleTier: 2,
            severity: sev,
            message: '个人 SOP 要求后台搜索词全部使用小写英文。',
            evidence: searchTerms.slice(0, 80),
          })
        }
        if (stPref.forbidStandalonePrepositions) {
          const words = searchTerms.toLowerCase().split(/\s+/).filter(Boolean)
          const badPreps = [...new Set(words.filter((w) => PREPOSITIONS_AND_STOPWORDS.has(w)))]
          if (badPreps.length > 0) {
            add({
              ruleId: 'PERSONAL_ST_PREPOSITIONS',
              target: 'searchTerms',
              category: 'personal_preference',
              ruleOrigin: 'personal',
              ruleTier: 2,
              severity: sev,
              message: `后台搜索词包含个人 SOP 不建议填入的独立介词/冠词：${badPreps.join(', ')}。`,
              evidence: badPreps.join(', '),
            })
          }
        }
        if (stPref.forbidIntraLineDuplicateRoots) {
          const lines = searchTerms.split(/\r?\n/).filter((l) => l.trim())
          for (let li = 0; li < lines.length; li += 1) {
            const seen = new Set()
            const dups = new Set()
            for (const w of lines[li].toLowerCase().split(/\s+/).filter(Boolean)) {
              if (seen.has(w)) dups.add(w)
              seen.add(w)
            }
            if (dups.size > 0) {
              add({
                ruleId: 'PERSONAL_ST_DUPLICATE_ROOTS',
                target: 'searchTerms',
                category: 'personal_preference',
                ruleOrigin: 'personal',
                ruleTier: 2,
                severity: sev,
                message: `后台搜索词第 ${li + 1} 行存在重复词根：${[...dups].join(', ')}。`,
                evidence: [...dups].join(', '),
              })
            }
          }
        }
        if (stPref.mode === 'five_line_thematic') {
          const lines = searchTerms
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter(Boolean)
          const cfg = stPref.fiveLineTemplate ?? {}
          const expLines = cfg.lines ?? 5
          const minL = cfg.minCharsPerLine ?? 240
          const maxL = cfg.maxCharsPerLine ?? 250
          const outOfRange = lines
            .map((l, i) => (l.length < minL || l.length > maxL ? `L${i + 1}:${l.length}` : null))
            .filter(Boolean)
          if (lines.length !== expLines || outOfRange.length > 0) {
            add({
              ruleId: 'PERSONAL_ST_FIVE_LINE_FORMAT',
              target: 'searchTerms',
              category: 'personal_preference',
              ruleOrigin: 'personal',
              ruleTier: 2,
              severity: sev,
              message: `5 行主题搜索词模板要求 ${expLines} 行且每行 ${minL}–${maxL} 字符（当前 ${lines.length} 行${outOfRange.length ? `，超限行：${outOfRange.join(', ')}` : ''}）。`,
              evidence: `lines=${lines.length}`,
            })
          }
        }
      }
    }

    // =========================================================================
    // TASK BRIEF CONTRACT CHECKS (DESIGNATED KEYWORDS)
    // =========================================================================
    const dk = brief?.designatedKeywords
    if (dk && personal?.taskBriefEnforcement?.enabled !== false) {
      const seenKw = new Map()
      const checkDesignated = (kw, role, fieldLabel, haystack, target) => {
        const clean = String(kw ?? '').trim()
        if (!clean) return
        const norm = clean.toLowerCase()
        if (seenKw.has(norm)) {
          add({
            ruleId: 'BRIEF_KEYWORD_DUPLICATE',
            target,
            category: 'task_brief',
            ruleOrigin: 'task_brief',
            ruleTier: 2,
            severity: 'warning',
            message: `用户指定关键词 "${clean}" 在 ${seenKw.get(norm)} 与 ${fieldLabel} 中重复使用。`,
            evidence: clean,
          })
        } else {
          seenKw.set(norm, fieldLabel)
        }
        const epaConflict = findTermMatches(clean, prohibited.epaHealthClaims ?? [], {
          allowInflection: true,
        })
        if (epaConflict.length > 0) {
          add({
            ruleId: 'BRIEF_KEYWORD_EPA_CONFLICT',
            target,
            category: 'task_brief',
            ruleOrigin: 'task_brief',
            ruleTier: 2,
            severity: 'blocker',
            message: `用户指定关键词 "${clean}" 与官方 EPA 违禁词（${epaConflict.join(', ')}）冲突，禁止擅自删词，请升级交由用户决定替换方案。`,
            evidence: clean,
            replacementGuidance: classifyEpaDirection(epaConflict, prohibited.epaReplacementDirections),
          })
        }
        const embedded = String(haystack ?? '')
          .toLowerCase()
          .includes(norm)
        keywordCoverage.push({
          keyword: clean,
          role,
          embedded,
          matchedIn: embedded ? target : null,
          epaConflict: epaConflict.length > 0,
        })
        if (!embedded) {
          const ruleId =
            role === 'title'
              ? 'BRIEF_KEYWORD_TITLE_MISSING'
              : role === 'highlights'
                ? 'BRIEF_KEYWORD_HIGHLIGHTS_MISSING'
                : 'BRIEF_KEYWORD_BULLET_MISSING'
          add({
            ruleId,
            target,
            category: 'task_brief',
            ruleOrigin: 'task_brief',
            ruleTier: 2,
            severity: 'blocker',
            message: `用户指定的 ${role} 关键词 "${clean}" 未按原样（100% 保留原始形态）埋入 ${fieldLabel}。`,
            evidence: clean,
          })
        }
      }

      if (dk.title) checkDesignated(dk.title, 'title', 'title', title, 'title')
      if (dk.highlights) {
        const hlTarget = highlights ? 'highlights' : 'title'
        const hlText = highlights || title
        checkDesignated(dk.highlights, 'highlights', hlTarget, hlText, hlTarget)
      }
      if (Array.isArray(dk.bullets)) {
        const allBulletsJoined = bullets.join('\n')
        for (const kw of dk.bullets) {
          const clean = String(kw ?? '').trim()
          if (!clean) continue
          const matchIdx = bullets.findIndex((b) =>
            String(b ?? '')
              .toLowerCase()
              .includes(clean.toLowerCase()),
          )
          const target = matchIdx >= 0 ? `bullets[${matchIdx}]` : 'bullets'
          checkDesignated(clean, 'bullets', 'bullets', allBulletsJoined, target)
        }
      }
    }
  } // end if (!options.imagesOnly)

  // Image slots (optional deterministic pixel inspection)
  const inspectedImages = []
  const images = Array.isArray(listing?.images) ? listing.images : []
  const mainRules = rules.images?.main ?? {}
  const secRules = rules.images?.secondary ?? {}
  const aPlusRules = rules.images?.aPlus ?? {}
  const minPx = mainRules.minLongestSidePx ?? 1000
  const whiteThreshold = mainRules.whiteRgbThreshold ?? 245
  const minWhiteRatio = mainRules.minWhiteBorderRatio ?? 0.88
  const [minAr, maxAr] = mainRules.allowedAspectRatioRange ?? [0.8, 1.25]

  for (let i = 0; i < images.length; i += 1) {
    const img = images[i] ?? {}
    const slot = img.slot ?? i + 1
    const role = img.role ?? (slot === 1 ? 'main' : 'secondary')
    const status = img.status ?? (img.path ? 'generated' : 'planned')
    const target = `images[${i}]`

    if (role === 'a_plus' && aPlusRules.enforceStructureRules === false) {
      inspectedImages.push({
        slot,
        role: 'a_plus',
        status,
        ...(img.path ? { path: img.path } : {}),
        pixelChecked: false,
        structureCheckSkipped: true,
      })
      continue
    }

    if (!img.path) {
      inspectedImages.push({ slot, role, status, pixelChecked: false })
      continue
    }
    if (!fs) {
      inspectedImages.push({ slot, role, status, path: img.path, pixelChecked: false })
      continue
    }
    try {
      const bytes = await fs.read(img.path)
      const info = inspectImageBytes(bytes, whiteThreshold)
      inspectedImages.push({ slot, role, status, path: img.path, pixelChecked: true, ...info })
      const longestSide = Math.max(info.width, info.height)
      const reqMin = role === 'main' ? minPx : (secRules.minLongestSidePx ?? 1000)
      if (longestSide < reqMin) {
        add({
          ruleId: 'US_IMAGE_LOW_RESOLUTION',
          target,
          category: 'image_spec',
          severity: 'blocker',
          message: `图槽 #${slot}（${info.width}x${info.height}px）低于亚马逊美国站最低缩放分辨率 ${reqMin}px。`,
          evidence: `${info.width}x${info.height}`,
        })
      }
      if (role === 'main') {
        if (info.aspectRatio < minAr || info.aspectRatio > maxAr) {
          add({
            ruleId: 'US_MAIN_IMAGE_ASPECT_RATIO',
            target,
            category: 'image_spec',
            severity: 'warning',
            message: `主图长宽比 ${info.aspectRatio} 超出建议范围 ${minAr}..${maxAr}。`,
            evidence: `${info.width}x${info.height}`,
          })
        }
        if (
          mainRules.requirePureWhiteBg &&
          info.whiteBorderRatio !== null &&
          info.whiteBorderRatio < minWhiteRatio
        ) {
          add({
            ruleId: 'US_MAIN_IMAGE_NOT_WHITE_BG',
            target,
            category: 'image_spec',
            severity: 'blocker',
            message: `主图边缘纯白底占比为 ${(info.whiteBorderRatio * 100).toFixed(1)}%，低于官方要求 ${(minWhiteRatio * 100).toFixed(0)}%。`,
            evidence: `whiteBorderRatio=${info.whiteBorderRatio}`,
          })
        }
      }
    } catch (err) {
      inspectedImages.push({ slot, role, status, path: img.path, pixelChecked: false, error: err.message })
      add({
        ruleId: 'US_IMAGE_UNREADABLE',
        target,
        category: 'image_spec',
        severity: 'blocker',
        message: `图槽 #${slot}（"${img.path}"）校验失败：${err.message}`,
        evidence: img.path,
      })
    }
  }

  const blockingCount = findings.filter((f) => f.severity === 'blocker').length
  const warningCount = findings.filter((f) => f.severity === 'warning').length
  const tierSummary = summarizeByTier(findings)
  return {
    checkType: 'quick',
    blockingCount,
    warningCount,
    canDeliverAsCompliant: blockingCount === 0,
    tierSummary,
    keywordCoverage,
    metrics: {
      titleChars: title.length,
      highlightsChars: highlights.length,
      combinedTitleChars: highlights ? `${title} ${highlights}`.trim().length : title.length,
      titleMaxChars: titleRules.maxChars ?? 200,
      bulletCount: bullets.length,
      bulletChars: bullets.map((b) => String(b ?? '').length),
      descriptionChars: description.length,
      searchTermsBytesUtf8: searchBytes,
      searchTermsMaxBytesUtf8: maxBytes,
    },
    inspectedImages,
    findings,
  }
}
