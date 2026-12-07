import { createHash } from 'node:crypto'

export const RULES_PATH = 'ecom/rules/us-listing-rules.json'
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

/**
 * Load shared rules from `ecom/rules/us-listing-rules.json`.
 * Fails closed on malformed JSON or invalid structure; falls back to DEFAULT_US_RULES
 * ONLY if the workspace file genuinely does not exist.
 */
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
  const bullets = Array.isArray(draft?.bullets) ? draft.bullets : []
  const description = typeof draft?.description === 'string' ? draft.description : ''
  const searchTerms = typeof draft?.searchTerms === 'string' ? draft.searchTerms : ''
  const images = Array.isArray(draft?.images) ? draft.images : []

  const titleChars = title.length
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
    titleMaxChars: maxTitle,
    titleMinChars: minTitle,
    titleOverLimit: titleChars > maxTitle,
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
