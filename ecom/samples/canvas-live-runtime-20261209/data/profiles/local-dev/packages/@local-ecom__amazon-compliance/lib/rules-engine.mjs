import { createHash } from 'node:crypto'

export const RULES_PATH = 'ecom/rules/us-listing-rules.json'
export const PREFERENCES_PATH = 'ecom/rules/personal-preferences.json'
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
    promotional: [
      'best seller',
      '#1',
      'free shipping',
      '100% guarantee',
      'limited time',
      'cheapest',
      'hot sale',
      'top rated',
      'discount',
      'money back',
    ],
    medicalClaims: [
      'cure',
      'cures',
      'treat disease',
      'fda approved',
      'clinically proven',
      'anti-cancer',
      'heal',
    ],
    restrictedSuperlatives: ["world's best", 'number one', 'guaranteed results'],
    highRiskBrands: [
      'Apple',
      'Nike',
      'YETI',
      'Hydro Flask',
      'Stanley',
      'Dyson',
      'Lego',
      'Disney',
      'Marvel',
      'Adidas',
      'Sony',
      'Samsung',
      'Amazon',
    ],
    epaHealthClaims: [
      'all natural',
      '100% natural',
      'eco-friendly',
      'environmentally safe',
      'earth-friendly',
      'green product',
      'organic',
      'plant-based protection',
      'natural defense',
      'naturally safe',
      'bio-safe',
      'biodegradable',
      'safe for kids',
      'safe for children',
      'child-safe',
      'safe for pets',
      'pet-safe',
      'safe for family',
      'safe for food',
      'harmless',
      'non-toxic',
      'toxin-free',
      'no harmful substances',
      'no hazardous materials',
      'health-friendly',
      'skin-safe',
      'allergy-free',
      'allergen-free',
      'hypoallergenic',
      'no side effects',
      'no health risks',
      'worry-free',
      'antibacterial',
      'anti-bacterial',
      'antimicrobial',
      'anti-microbial',
      'antifungal',
      'anti-fungal',
      'antiviral',
      'anti-viral',
      'anti-mold',
      'mold-proof',
      'anti-mildew',
      'mildew-proof',
      'anti-dust mite',
      'anti-allergen',
      'anti-odor',
      'anti-germ',
      'anti-pest',
      'anti-insect',
      'anti-mosquito',
      'anti-rodent',
      'bacteriostatic',
      'kills bacteria',
      'kills germs',
      'kills viruses',
      'kills bugs',
      'eliminates bacteria',
      'eliminates odor-causing bacteria',
      'destroys germs',
      'prevents bacteria',
      'prevents mold',
      'prevents mildew',
      'blocks bacteria',
      'removes bacteria',
      'removes allergens',
      'neutralizes bacteria',
      'controls bacteria',
      'inhibits bacterial growth',
      'inhibits mold',
      'stops mold',
      'stops mildew',
      'reduces bacteria',
      'reduces germs',
      'disinfect',
      'disinfectant',
      'sanitize',
      'sanitizer',
      'sterilize',
      'sterilizer',
      'germicidal',
      'purify',
      'purifying',
      'purifies',
      'decontaminate',
      'cleanse',
      'self-cleaning',
      'self-sanitizing',
      'self-disinfecting',
      'uv sterilization',
      'repels insects',
      'insect repellent',
      'repels mosquitoes',
      'mosquito repellent',
      'pest control',
      'pest repellent',
      'pest deterrent',
      'bug repellent',
      'bug killer',
      'rodent repellent',
      'rat repellent',
      'keeps bugs away',
      'deters pests',
      'fly repellent',
      'flea and tick prevention',
      'moth repellent',
      'moth deterrent',
      'preservative',
      'preservative-free',
      'keeps food fresh longer',
      'anti-spoilage',
      'prevents decay',
      'extends shelf life',
      'freshness protection',
      'silver ion',
      'copper infused',
      'nano-silver',
      'zinc-infused',
      'bamboo fiber antibacterial',
      'titanium antibacterial',
      'chemical-free',
      'no chemicals',
      'free of chemicals',
      'without chemicals',
      'zero chemicals',
      'no chemical additives',
      'no chemical treatment',
      'chemical-free material',
      'no synthetic chemicals',
      'free from harmful chemicals',
      'no toxic chemicals',
      'no chemical residue',
      'no chemical coating',
      'no chemical processing',
      '100% chemical-free',
      'coating-free',
      'no coating',
      'without coating',
      'uncoated',
      'no non-stick coating',
      'no teflon',
      'no ptfe',
      'no pfoa',
      'pfoa-free',
      'ptfe-free',
      'teflon-free',
      'no surface coating',
      'no artificial coating',
      'no spray coating',
      'free of coatings',
      'no paint',
      'unpainted',
      'pesticide-free',
      'mold-resistant',
      'mildew-resistant',
      'resists mildew',
      'removes mold',
    ],
    epaContextualTerms: ['safe', 'activated carbon', 'tourmaline', 'deodorizes', 'purifier', 'purifiers'],
    epaSafeCareExemptions: [
      'dishwasher safe',
      'dishwasher-safe',
      'microwave safe',
      'microwave-safe',
      'freezer safe',
      'freezer-safe',
      'oven safe',
      'oven-safe',
    ],
    epaReplacementDirections: {
      eco_natural:
        '请直接说明材质的真实物理来源（例如 Made from Renewable Bamboo / Sustainably Sourced Wood），不要使用未经认证的环保/天然/有机声明。',
      safety_health:
        '请描述产品的正面物理属性、人体工学设计或适用年龄/场景（例如耐温范围、圆润边角），禁止使用 safe / non-toxic / hypoallergenic 等安全健康声明。',
      antimicrobial_pest:
        '请聚焦于光滑无孔表面、易清洗结构或物理防虫网/密封圈设计，禁止使用杀菌、抑菌、防霉、驱虫等功效声明。',
      chemical_coating_free:
        '请正面写出真实材质牌号（例如 Food-Grade 304 Stainless Steel / Solid Maple Wood / Raw Cast Iron），禁止使用 chemical-free / coating-free 等“无某物”表达。',
      freshness_material:
        '请描述气密硅胶圈、真空保温时长、硬度或耐热等级等物理指标，禁止将材质与保鲜、除臭、净化或银离子/铜离子功效关联。',
    },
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
    aPlus: {
      enforceStructureRules: false,
      requirePureWhiteBg: false,
      note: 'A+ 图不设白底与分辨率结构规则限制。',
    },
  },
  similarity: {
    highRiskTitleOverlap: 0.72,
    highRiskBulletOverlap: 0.65,
    warningTitleOverlap: 0.5,
  },
  asinDuplicate: {
    priorityOrder: ['main_image', 'secondary_images', 'text_attributes'],
    levels: {
      main_image_similar: { severity: 'blocker', ruleId: 'ASIN_DUP_MAIN_IMAGE', weight: 100 },
      secondary_image_identical: { severity: 'blocker', ruleId: 'ASIN_DUP_SECONDARY_IMAGE', weight: 70 },
      text_attributes_similar: { severity: 'warning', ruleId: 'ASIN_DUP_TEXT_ATTRIBUTES', weight: 20 },
    },
  },
  asinIpAudit: {
    enabled: false,
    status: 'not_implemented',
    note: '商品 ASIN 知识产权（商标/外观专利/版权）违规检测预留槽位，待后续补充。',
  },
})

export const DEFAULT_PERSONAL_PREFERENCES = Object.freeze({
  version: '1.0.0',
  enabled: true,
  defaultSeverity: 'warning',
  strict: false,
  title: {
    enabled: true,
    strict: false,
    minChars: 60,
    maxChars: 75,
    brandFirst: true,
    requireColonSeparator: true,
    urlRootsBeforeColon: 5,
    forbidExtraChars: ['(', ')', '*', '%', '"', '—'],
  },
  highlights: {
    enabled: true,
    strict: false,
    minChars: 100,
    maxChars: 125,
    maxRootRepetitionWithTitle: 2,
    requireComplementTitle: true,
  },
  bullets: {
    enabled: true,
    strict: false,
    minCharsPerBullet: 280,
    maxCharsPerBullet: 350,
    maxCharSpread: 50,
    maxSubheadingWords: 5,
    subheadingSeparator: ': ',
    forbidTrailingPunctuation: true,
    forbidStartWithThis: true,
    requireDistinctKeywordTechniques: 5,
  },
  description: {
    enabled: true,
    strict: false,
    minChars: 1700,
    maxChars: 2000,
    plainTextOnly: true,
    forbidBulletLists: true,
    targetParagraphCount: 4,
    paragraphCharGuides: {
      opening: [400, 500],
      coreScenarios: [800, 1000],
      techSpecs: [400, 500],
      closingCta: [200, 300],
    },
    threePrinciples: ['scenario_based', 'quantified', 'emotional_resonance'],
  },
  searchTerms: {
    enabled: true,
    strict: false,
    mode: 'official_250_bytes',
    requireLowercase: true,
    forbidStandalonePrepositions: true,
    forbidIntraLineDuplicateRoots: true,
    maxCrossLineRootCount: 2,
    fiveLineTemplate: {
      lines: 5,
      minCharsPerLine: 240,
      maxCharsPerLine: 250,
    },
  },
  style: {
    naturalProfessional: true,
    buyerPerspectiveYouYour: true,
    maxSentenceWords: 25,
    maxPassiveVoiceRatio: 0.2,
    aiFriendlinessPrinciples: ['structured', 'specific_quantified', 'verifiable'],
    crossModuleDataConsistency: true,
  },
  prohibitedTerms: {
    personalBannedWords: [],
    strict: false,
  },
  taskBriefEnforcement: {
    enabled: true,
    requireExactDesignatedKeywords: true,
    forbidDuplicateDesignatedKeywords: true,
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

async function loadOptionalPreferences(fs) {
  try {
    const bytes = await fs.read(PREFERENCES_PATH)
    const rawText = decoder.decode(bytes)
    let parsed
    try {
      parsed = JSON.parse(rawText)
    } catch (syntaxErr) {
      throw new Error(`CORRUPT_PREFERENCES_FILE: ${PREFERENCES_PATH} has invalid JSON (${syntaxErr.message})`)
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(`CORRUPT_PREFERENCES_FILE: ${PREFERENCES_PATH} must be a JSON object`)
    }
    return { personalPreferences: parsed, preferencesSource: 'workspace' }
  } catch (err) {
    if (String(err?.message ?? '').startsWith('CORRUPT_PREFERENCES_FILE:')) {
      throw err
    }
    if (isNotFoundError(err)) {
      return { personalPreferences: DEFAULT_PERSONAL_PREFERENCES, preferencesSource: 'default' }
    }
    throw err
  }
}

export async function loadSharedRules(fs) {
  let rules
  let rulesSource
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
    rules = parsed
    rulesSource = 'workspace'
  } catch (err) {
    if (String(err?.message ?? '').startsWith('CORRUPT_RULES_FILE:')) {
      throw err
    }
    if (isNotFoundError(err)) {
      rules = DEFAULT_US_RULES
      rulesSource = 'default'
    } else {
      throw err
    }
  }

  const { personalPreferences, preferencesSource } = await loadOptionalPreferences(fs)
  const officialCanonical = JSON.stringify(rules)
  const personalCanonical = JSON.stringify(personalPreferences)
  const officialRulesHash = sha256Hex(officialCanonical)
  const personalRulesHash = sha256Hex(personalCanonical)
  const rulesHash = sha256Hex(`${officialCanonical}\n${personalCanonical}`)

  return {
    rules,
    officialRules: rules,
    personalPreferences,
    rulesSource,
    preferencesSource,
    rulesPath: RULES_PATH,
    preferencesPath: PREFERENCES_PATH,
    officialRulesHash,
    personalRulesHash,
    rulesHash,
  }
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function findTermMatches(text, terms, options = {}) {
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

export function classifyEpaDirection(hits, directions = {}) {
  const joined = hits.join(' ').toLowerCase()
  if (/natural|eco|earth|green|organic|biodegradable|plant|bio/.test(joined)) {
    return directions.eco_natural ?? 'State physical material origin without uncertified eco/natural claims.'
  }
  if (/chemical|coating|teflon|ptfe|pfoa|paint|uncoated/.test(joined)) {
    return (
      directions.chemical_coating_free ??
      'State positive material grade directly instead of chemical-free/coating-free.'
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

export function summarizeByTier(findings) {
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

export function evaluateDeterministicRules(listing, rules, options = {}) {
  const findings = []
  let seq = 1
  const add = (item) => {
    findings.push({
      id: `rule-${seq++}`,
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
  const personal = options.personalPreferences ?? null
  const brief = options.brief ?? null
  const keywordCoverage = []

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
      evidence: `length=${combinedTitle.length}, max=${titleRules.maxChars ?? 200}`,
      ...(highlights
        ? {}
        : {
            suggestedPatch: {
              target: 'title',
              value: title.slice(0, titleRules.maxChars ?? 200).trim(),
              reason: `将标题精简至不超过 ${titleRules.maxChars ?? 200} 字符。`,
            },
          }),
    })
  }
  if (title.length < (titleRules.minChars ?? 40)) {
    add({
      ruleId: 'US_TITLE_MIN_CHARS',
      target: 'title',
      category: 'amazon_policy',
      severity: 'warning',
      message: `标题当前 ${title.length} 字符，低于建议下限 ${titleRules.minChars ?? 40} 字符。`,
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

  // 2. Bullets checks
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
  })

  // 3. Description checks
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
  const descTags = findHtmlTags(description)
  const disallowedDescTags = descTags.filter((t) => !allowedTags.has(t.tag))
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

  // 4. Search Terms checks (UTF-8 exact byte length!)
  const maxBytes = searchRules.maxBytesUtf8 ?? 250
  const searchBytes = Buffer.byteLength(searchTerms, 'utf8')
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

  // =========================================================================
  // TIER 2: PERSONAL PREFERENCES (SOP SOFT RULES)
  // =========================================================================
  if (personal && personal.enabled !== false) {
    const prefSev = (section) =>
      personal.strict || section?.strict ? 'blocker' : (personal.defaultSeverity ?? 'warning')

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

  const metrics = {
    titleChars: title.length,
    highlightsChars: highlights.length,
    combinedTitleChars: highlights ? `${title} ${highlights}`.trim().length : title.length,
    titleMaxChars: titleRules.maxChars ?? 200,
    bulletCount: bullets.length,
    bulletChars: bullets.map((b) => String(b ?? '').length),
    descriptionChars: description.length,
    searchTermsBytesUtf8: searchBytes,
    searchTermsMaxBytesUtf8: maxBytes,
  }

  const blockingCount = findings.filter((f) => f.severity === 'blocker').length
  const warningCount = findings.filter((f) => f.severity === 'warning').length
  const tierSummary = summarizeByTier(findings)
  return { findings, metrics, blockingCount, warningCount, tierSummary, keywordCoverage }
}
