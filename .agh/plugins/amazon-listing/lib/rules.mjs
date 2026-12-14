import { createHash } from 'node:crypto'

export const RULES_PATH = 'ecom/rules/us-listing-rules.json'
export const PREFERENCES_PATH = 'ecom/rules/personal-preferences.json'
export const DRAFTS_DIR = 'ecom/drafts'
export const DRAFT_ID_REGEX = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

const decoder = new TextDecoder()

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

/**
 * Load shared Tier-1 official rules (`ecom/rules/us-listing-rules.json`) and
 * Tier-2 personal preferences (`ecom/rules/personal-preferences.json`).
 * Fails closed on malformed JSON or invalid structure; falls back to defaults ONLY on ENOENT.
 */
let sharedRulesCache = null
let sharedRulesCacheAt = 0
const SHARED_RULES_CACHE_MS = 2000

export async function loadSharedRules(fs) {
  const now = Date.now()
  if (sharedRulesCache && now - sharedRulesCacheAt < SHARED_RULES_CACHE_MS) {
    return sharedRulesCache
  }
  const loaded = await loadSharedRulesFromDisk(fs)
  sharedRulesCache = loaded
  sharedRulesCacheAt = now
  return loaded
}

async function loadSharedRulesFromDisk(fs) {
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

export function assertSafeDraftId(draftId) {
  if (
    typeof draftId !== 'string' ||
    !DRAFT_ID_REGEX.test(draftId) ||
    draftId.includes('..') ||
    draftId.includes('/') ||
    draftId.includes('\\')
  ) {
    throw new Error(
      `INVALID_DRAFT_ID: "${String(draftId)}" must match ${DRAFT_ID_REGEX.source} without path separators or traversal.`,
    )
  }
}

export function computeListingMetrics(draft, rules) {
  const title = typeof draft?.title === 'string' ? draft.title : ''
  const highlights = typeof draft?.highlights === 'string' ? draft.highlights : ''
  const bullets = Array.isArray(draft?.bullets) ? draft.bullets : []
  const description = typeof draft?.description === 'string' ? draft.description : ''
  const searchTerms = typeof draft?.searchTerms === 'string' ? draft.searchTerms : ''
  const images = Array.isArray(draft?.images) ? draft.images : []

  const titleChars = title.length
  const highlightsChars = highlights.length
  const combinedTitleChars = highlights ? `${title} ${highlights}`.trim().length : titleChars
  const bulletChars = bullets.map((b) => (typeof b === 'string' ? b.length : 0))
  const descriptionChars = description.length
  const searchTermsBytesUtf8 = Buffer.byteLength(searchTerms, 'utf8')
  const imagePlanCount = images.filter((img) => img?.status === 'planned').length
  const generatedImageCount = images.filter(
    (img) => img?.status === 'generated' || img?.status === 'uploaded',
  ).length

  const maxTitle = rules?.title?.maxChars ?? 200
  const minTitle = rules?.title?.minChars ?? 40
  const minBullets = rules?.bullets?.minCount ?? 5
  const maxBullets = rules?.bullets?.maxCount ?? 5
  const maxSearchBytes = rules?.searchTerms?.maxBytesUtf8 ?? 250

  return {
    titleChars,
    highlightsChars,
    combinedTitleChars,
    titleMaxChars: maxTitle,
    titleMinChars: minTitle,
    titleOverLimit: combinedTitleChars > maxTitle,
    titleUnderMin: titleChars < minTitle,
    bulletCount: bullets.length,
    bulletExpectedRange: [minBullets, maxBullets],
    bulletCountValid: bullets.length >= minBullets && bullets.length <= maxBullets,
    bulletChars,
    descriptionChars,
    descriptionMaxChars: rules?.description?.maxChars ?? 2000,
    searchTermsBytesUtf8,
    searchTermsMaxBytesUtf8: maxSearchBytes,
    searchTermsOverBytes: searchTermsBytesUtf8 > maxSearchBytes,
    totalImages: images.length,
    imagePlanCount,
    generatedImageCount,
  }
}
