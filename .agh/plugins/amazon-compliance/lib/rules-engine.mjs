import { createHash } from 'node:crypto'

export const RULES_PATH = 'ecom/rules/us-listing-rules.json'
export const DRAFTS_DIR = 'ecom/drafts'
export const DRAFT_ID_REGEX = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

const decoder = new TextDecoder()

export const STANDARD_ACRONYMS = new Set([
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

export const DEFAULT_US_RULES = Object.freeze({
  version: '1.0.0',
  market: 'US',
  language: 'en-US',
  workflow: {
    maxAutoFixRounds: 2,
    defaultImageMode: 'planned',
    requireUserApprovalForExistingAsinEdit: true,
  },
  title: {
    minChars: 40,
    maxChars: 200,
    maxAllCapsWords: 1,
    forbidChars: ['!', '$', '?', '_', '{', '}', '^', '¬', '¦'],
    forbidHtml: true,
  },
  bullets: {
    minCount: 5,
    maxCount: 5,
    minCharsPerBullet: 30,
    maxCharsPerBullet: 500,
    recommendedMaxChars: 250,
    forbidHtml: true,
    forbidEmoji: true,
  },
  description: {
    minChars: 100,
    maxChars: 2000,
    allowedHtmlTags: ['p', 'br', 'b', 'strong', 'ul', 'li'],
    forbidScripts: true,
  },
  searchTerms: {
    maxBytesUtf8: 250,
    forbidPunctuation: true,
    forbidAsins: true,
    forbidBrandNames: true,
  },
  prohibitedTerms: {
    promotional: ['best seller', '#1', 'free shipping', '100% guarantee', 'limited time', 'cheapest', 'hot sale', 'top rated', 'discount', 'money back'],
    medicalClaims: ['cure', 'cures', 'treat disease', 'fda approved', 'clinically proven', 'anti-cancer', 'heal'],
    restrictedSuperlatives: ["world's best", 'number one', 'guaranteed results'],
    highRiskBrands: ['Apple', 'Nike', 'YETI', 'Hydro Flask', 'Stanley', 'Dyson', 'Lego', 'Disney', 'Marvel', 'Adidas', 'Sony', 'Samsung', 'Amazon'],
  },
  images: {
    main: {
      minLongestSidePx: 1000,
      recommendedMinPx: 1600,
      maxSidePx: 10000,
      allowedAspectRatioRange: [0.8, 1.25],
      requirePureWhiteBg: true,
      whiteRgbThreshold: 245,
      minWhiteBorderRatio: 0.88,
      forbidTextOverlay: true,
      forbidBadges: true,
      forbidWatermarks: true,
    },
    secondary: {
      minLongestSidePx: 1000,
      maxCount: 8,
    },
  },
  similarity: {
    highRiskTitleOverlap: 0.72,
    highRiskBulletOverlap: 0.65,
    warningTitleOverlap: 0.5,
  },
})

function isNotFoundError(err) {
  if (!err || typeof err !== 'object') return false
  if (err.code === 'ENOENT' || err.code === 'FS_NOT_FOUND') return true
  const msg = String(err.message ?? '').toLowerCase()
  return msg.includes('enoent') || msg.includes('not found') || msg.includes('no such file')
}

export function sha256Hex(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

export async function loadSharedRules(fs) {
  try {
    const bytes = await fs.read(RULES_PATH)
    const rawText = decoder.decode(bytes)
    let parsed
    try {
      parsed = JSON.parse(rawText)
    } catch (syntaxErr) {
      throw new Error(`CORRUPT_RULES_FILE: ${RULES_PATH} has invalid JSON (${syntaxErr.message})`)
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(`CORRUPT_RULES_FILE: ${RULES_PATH} must be a JSON object`)
    }
    if (!parsed.title || !parsed.bullets || !parsed.searchTerms || !parsed.workflow) {
      throw new Error(`CORRUPT_RULES_FILE: ${RULES_PATH} is missing required rule sections`)
    }
    const canonical = JSON.stringify(parsed)
    return {
      rules: parsed,
      rulesSource: 'workspace',
      rulesPath: RULES_PATH,
      rulesHash: sha256Hex(canonical),
    }
  } catch (err) {
    if (String(err?.message ?? '').startsWith('CORRUPT_RULES_FILE:')) {
      throw err
    }
    if (isNotFoundError(err)) {
      const canonical = JSON.stringify(DEFAULT_US_RULES)
      return {
        rules: DEFAULT_US_RULES,
        rulesSource: 'default',
        rulesPath: RULES_PATH,
        rulesHash: sha256Hex(canonical),
      }
    }
    throw err
  }
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function findTermMatches(text, terms) {
  const hits = []
  const lower = String(text ?? '').toLowerCase()
  for (const term of terms ?? []) {
    const clean = String(term).trim().toLowerCase()
    if (!clean) continue
    const pattern = /^[a-z0-9]/.test(clean) && /[a-z0-9]$/.test(clean)
      ? new RegExp(`\\b${escapeRegExp(clean)}\\b`, 'i')
      : new RegExp(escapeRegExp(clean), 'i')
    if (pattern.test(lower)) hits.push(term)
  }
  return hits
}

function stripTerm(text, term) {
  const clean = String(term).trim()
  const pattern = /^[a-z0-9]/.test(clean) && /[a-z0-9]$/.test(clean)
    ? new RegExp(`\\b${escapeRegExp(clean)}\\b`, 'gi')
    : new RegExp(escapeRegExp(clean), 'gi')
  return String(text ?? '')
    .replace(pattern, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([,.;:!?])/g, '$1')
    .trim()
}

function trimSearchTermsToBytes(text, maxBytes) {
  const words = String(text ?? '').split(/\s+/).filter(Boolean)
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
  let m
  while ((m = re.exec(String(text ?? ''))) !== null) {
    matches.push({ tag: m[1].toLowerCase(), raw: m[0] })
  }
  return matches
}

function hasEmoji(text) {
  return /[\p{Extended_Pictographic}]/u.test(String(text ?? ''))
}

export function evaluateDeterministicRules(listing, rules) {
  const findings = []
  let seq = 1
  const add = (item) => {
    findings.push({ id: `rule-${seq++}`, ...item })
  }

  const title = typeof listing?.title === 'string' ? listing.title : ''
  const bullets = Array.isArray(listing?.bullets) ? listing.bullets : []
  const description = typeof listing?.description === 'string' ? listing.description : ''
  const searchTerms = typeof listing?.searchTerms === 'string' ? listing.searchTerms : ''

  const titleRules = rules.title ?? {}
  const bulletRules = rules.bullets ?? {}
  const descRules = rules.description ?? {}
  const searchRules = rules.searchTerms ?? {}
  const prohibited = rules.prohibitedTerms ?? {}

  // 1. Title checks
  if (title.length > (titleRules.maxChars ?? 200)) {
    add({
      ruleId: 'US_TITLE_MAX_CHARS',
      target: 'title',
      category: 'amazon_policy',
      severity: 'blocker',
      message: `Title is ${title.length} chars, exceeding Amazon US max ${titleRules.maxChars ?? 200} chars.`,
      evidence: `length=${title.length}, max=${titleRules.maxChars ?? 200}`,
      suggestedPatch: {
        target: 'title',
        value: title.slice(0, titleRules.maxChars ?? 200).trim(),
        reason: `Trim title to <= ${titleRules.maxChars ?? 200} characters while keeping core keywords.`,
      },
    })
  }
  if (title.length < (titleRules.minChars ?? 40)) {
    add({
      ruleId: 'US_TITLE_MIN_CHARS',
      target: 'title',
      category: 'amazon_policy',
      severity: 'warning',
      message: `Title is ${title.length} chars, below recommended minimum ${titleRules.minChars ?? 40} chars.`,
      evidence: `length=${title.length}, min=${titleRules.minChars ?? 40}`,
    })
  }
  const capsWords = countAllCapsWords(title)
  if (capsWords.length > (titleRules.maxAllCapsWords ?? 1)) {
    add({
      ruleId: 'US_TITLE_ALL_CAPS',
      target: 'title',
      category: 'amazon_policy',
      severity: 'blocker',
      message: `Title contains ${capsWords.length} ALL-CAPS words (${capsWords.join(', ')}), exceeding limit ${titleRules.maxAllCapsWords ?? 1}.`,
      evidence: capsWords.join(', '),
      suggestedPatch: {
        target: 'title',
        value: title.replace(/\b([A-Z]{2,})\b/g, (w) =>
          STANDARD_ACRONYMS.has(w) ? w : w[0] + w.slice(1).toLowerCase(),
        ),
        reason: 'Convert shouting ALL-CAPS words to Title Case.',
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
      message: `Title contains forbidden characters: ${badCharsFound.join(' ')}.`,
      evidence: badCharsFound.join(' '),
      suggestedPatch: {
        target: 'title',
        value: cleaned.replace(/\s{2,}/g, ' ').trim(),
        reason: 'Remove forbidden punctuation characters from title.',
      },
    })
  }
  if (titleRules.forbidHtml && findHtmlTags(title).length > 0) {
    add({
      ruleId: 'US_TITLE_HTML',
      target: 'title',
      category: 'amazon_policy',
      severity: 'blocker',
      message: 'Title must not contain HTML tags.',
      evidence: findHtmlTags(title).map((t) => t.raw).join(', '),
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
        message: `Title contains prohibited ${groupName} term(s): ${hits.join(', ')}.`,
        evidence: hits.join(', '),
        suggestedPatch: {
          target: 'title',
          value: cleaned,
          reason: `Remove prohibited ${groupName} term(s): ${hits.join(', ')}`,
        },
      })
    }
  }

  // 2. Bullets checks
  const minBullets = bulletRules.minCount ?? 5
  const maxBullets = bulletRules.maxCount ?? 5
  if (bullets.length < minBullets || bullets.length > maxBullets) {
    add({
      ruleId: 'US_BULLETS_COUNT',
      target: 'bullets',
      category: 'amazon_policy',
      severity: 'blocker',
      message: `Expected ${minBullets}..${maxBullets} bullet points, got ${bullets.length}.`,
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
        message: `Bullet ${idx + 1} is ${text.length} chars, below recommended ${bulletRules.minCharsPerBullet ?? 30} chars.`,
        evidence: `length=${text.length}`,
      })
    }
    if (text.length > (bulletRules.maxCharsPerBullet ?? 500)) {
      add({
        ruleId: 'US_BULLET_MAX_CHARS',
        target,
        category: 'amazon_policy',
        severity: 'blocker',
        message: `Bullet ${idx + 1} is ${text.length} chars, exceeding max ${bulletRules.maxCharsPerBullet ?? 500} chars.`,
        evidence: `length=${text.length}`,
        suggestedPatch: {
          target,
          value: text.slice(0, bulletRules.maxCharsPerBullet ?? 500).trim(),
          reason: `Shorten bullet ${idx + 1} to <= ${bulletRules.maxCharsPerBullet ?? 500} chars.`,
        },
      })
    }
    if (bulletRules.forbidHtml && findHtmlTags(text).length > 0) {
      add({
        ruleId: 'US_BULLET_HTML',
        target,
        category: 'amazon_policy',
        severity: 'blocker',
        message: `Bullet ${idx + 1} must not contain HTML tags.`,
        evidence: findHtmlTags(text).map((t) => t.raw).join(', '),
      })
    }
    if (bulletRules.forbidEmoji && hasEmoji(text)) {
      add({
        ruleId: 'US_BULLET_EMOJI',
        target,
        category: 'amazon_policy',
        severity: 'blocker',
        message: `Bullet ${idx + 1} contains emoji symbols, which violate Amazon US bullet policy.`,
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
          message: `Bullet ${idx + 1} contains prohibited ${groupName} term(s): ${hits.join(', ')}.`,
          evidence: hits.join(', '),
          suggestedPatch: {
            target,
            value: cleaned,
            reason: `Remove prohibited ${groupName} term(s) from bullet ${idx + 1}.`,
          },
        })
      }
    }
  })

  // 3. Description checks
  if (description.length < (descRules.minChars ?? 100)) {
    add({
      ruleId: 'US_DESCRIPTION_MIN_CHARS',
      target: 'description',
      category: 'amazon_policy',
      severity: 'warning',
      message: `Description is ${description.length} chars, below recommended ${descRules.minChars ?? 100} chars.`,
      evidence: `length=${description.length}`,
    })
  }
  if (description.length > (descRules.maxChars ?? 2000)) {
    add({
      ruleId: 'US_DESCRIPTION_MAX_CHARS',
      target: 'description',
      category: 'amazon_policy',
      severity: 'blocker',
      message: `Description is ${description.length} chars, exceeding max ${descRules.maxChars ?? 2000} chars.`,
      evidence: `length=${description.length}`,
      suggestedPatch: {
        target: 'description',
        value: description.slice(0, descRules.maxChars ?? 2000).trim(),
        reason: `Trim description to <= ${descRules.maxChars ?? 2000} chars.`,
      },
    })
  }
  const allowedTags = new Set((descRules.allowedHtmlTags ?? []).map((t) => t.toLowerCase()))
  const descTags = findHtmlTags(description)
  const disallowedDescTags = descTags.filter((t) => !allowedTags.has(t.tag))
  if (disallowedDescTags.length > 0) {
    add({
      ruleId: 'US_DESCRIPTION_DISALLOWED_HTML',
      target: 'description',
      category: 'amazon_policy',
      severity: 'blocker',
      message: `Description contains disallowed HTML tags: ${disallowedDescTags.map((t) => `<${t.tag}>`).join(', ')}.`,
      evidence: disallowedDescTags.map((t) => t.raw).join(', '),
      suggestedPatch: {
        target: 'description',
        value: description.replace(/<\s*\/?\s*(?!(?:p|br|b|strong|ul|li)\b)[a-zA-Z0-9]+[^>]*>/gi, ''),
        reason: 'Strip disallowed HTML tags from product description.',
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
        message: `Description contains prohibited ${groupName} term(s): ${hits.join(', ')}.`,
        evidence: hits.join(', '),
      })
    }
  }

  // 4. Search Terms checks (UTF-8 exact byte length!)
  const maxBytes = searchRules.maxBytesUtf8 ?? 250
  const searchBytes = Buffer.byteLength(searchTerms, 'utf8')
  if (searchBytes > maxBytes) {
    add({
      ruleId: 'US_SEARCH_TERMS_MAX_BYTES',
      target: 'searchTerms',
      category: 'amazon_policy',
      severity: 'blocker',
      message: `Search terms are ${searchBytes} UTF-8 bytes, exceeding Amazon US limit of ${maxBytes} bytes.`,
      evidence: `bytes=${searchBytes}, maxBytes=${maxBytes}`,
      suggestedPatch: {
        target: 'searchTerms',
        value: trimSearchTermsToBytes(searchTerms, maxBytes),
        reason: `Trim backend search terms to <= ${maxBytes} UTF-8 bytes.`,
      },
    })
  }
  if (searchRules.forbidPunctuation && /[,;:.!?]/.test(searchTerms)) {
    add({
      ruleId: 'US_SEARCH_TERMS_PUNCTUATION',
      target: 'searchTerms',
      category: 'amazon_policy',
      severity: 'warning',
      message: 'Backend search terms should be space-separated without punctuation.',
      evidence: searchTerms,
      suggestedPatch: {
        target: 'searchTerms',
        value: searchTerms.replace(/[,;:.!?]+/g, ' ').replace(/\s{2,}/g, ' ').trim(),
        reason: 'Remove punctuation from backend search terms.',
      },
    })
  }
  if (searchRules.forbidAsins && /\bB0[A-Z0-9]{8}\b/i.test(searchTerms)) {
    add({
      ruleId: 'US_SEARCH_TERMS_ASIN',
      target: 'searchTerms',
      category: 'amazon_policy',
      severity: 'blocker',
      message: 'Backend search terms must not contain ASINs.',
      evidence: (searchTerms.match(/\bB0[A-Z0-9]{8}\b/gi) ?? []).join(', '),
      suggestedPatch: {
        target: 'searchTerms',
        value: searchTerms.replace(/\bB0[A-Z0-9]{8}\b/gi, '').replace(/\s{2,}/g, ' ').trim(),
        reason: 'Remove ASIN codes from backend search terms.',
      },
    })
  }

  const metrics = {
    titleChars: title.length,
    titleMaxChars: titleRules.maxChars ?? 200,
    bulletCount: bullets.length,
    bulletChars: bullets.map((b) => String(b ?? '').length),
    descriptionChars: description.length,
    searchTermsBytesUtf8: searchBytes,
    searchTermsMaxBytesUtf8: maxBytes,
  }

  const blockingCount = findings.filter((f) => f.severity === 'blocker').length
  const warningCount = findings.filter((f) => f.severity === 'warning').length
  return { findings, metrics, blockingCount, warningCount }
}
