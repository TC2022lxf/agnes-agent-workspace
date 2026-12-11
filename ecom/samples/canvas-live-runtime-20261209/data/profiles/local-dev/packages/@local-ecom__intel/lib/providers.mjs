const decoder = new TextDecoder()

export const ASIN_REGEX = /^[A-Z0-9]{10}$/
export const FIXTURE_DIR = 'ecom/fixtures/asins'

export const STOPWORDS = new Set([
  'a',
  'an',
  'and',
  'are',
  'as',
  'at',
  'be',
  'by',
  'for',
  'from',
  'in',
  'into',
  'is',
  'it',
  'of',
  'on',
  'or',
  'the',
  'to',
  'with',
  'without',
  'your',
])

/** Normalize and extract ASIN from raw ASIN string or Amazon product URL. */
export function extractAsin(input) {
  if (!input || typeof input !== 'string') return undefined
  const trimmed = input.trim()
  if (ASIN_REGEX.test(trimmed.toUpperCase())) return trimmed.toUpperCase()
  const match = trimmed.match(/(?:\/dp\/|\/gp\/product\/|asin=)([A-Za-z0-9]{10})/i)
  if (match && ASIN_REGEX.test(match[1].toUpperCase())) return match[1].toUpperCase()
  return undefined
}

export function tokenize(text) {
  if (!text || typeof text !== 'string') return []
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .map((token) => token.trim())
    .filter((token) => token.length >= 2 && !STOPWORDS.has(token))
}

export function bigrams(tokens) {
  const out = new Set()
  for (let i = 0; i < tokens.length - 1; i += 1) out.add(`${tokens[i]} ${tokens[i + 1]}`)
  return out
}

export function jaccard(setA, setB) {
  if (setA.size === 0 || setB.size === 0) return 0
  let intersection = 0
  for (const item of setA) {
    if (setB.has(item)) intersection += 1
  }
  const union = setA.size + setB.size - intersection
  return union === 0 ? 0 : intersection / union
}

export function computeTextSimilarity(textA, textB) {
  const tokensA = tokenize(textA)
  const tokensB = tokenize(textB)
  const unigramScore = jaccard(new Set(tokensA), new Set(tokensB))
  const bigramScore = jaccard(bigrams(tokensA), bigrams(tokensB))
  return Number((unigramScore * 0.7 + bigramScore * 0.3).toFixed(4))
}

/**
 * Strip brand/copywriting bias from a collected ASIN record so it can serve as
 * neutral raw physical product facts for a blank 0->1 listing generation.
 */
export function extractProductFacts(record) {
  const raw = record?.rawProductFacts && typeof record.rawProductFacts === 'object' ? record.rawProductFacts : {}
  const specs = record?.technicalSpecs && typeof record.technicalSpecs === 'object' ? record.technicalSpecs : {}
  const filteredSpecs = Object.fromEntries(
    Object.entries(specs).filter(([key]) => key.toLowerCase() !== 'brand'),
  )
  return {
    sourceAsinOmittedForBlankGeneration: true,
    categoryBreadcrumb: record?.categoryBreadcrumb ?? null,
    productType: raw.productType ?? null,
    capacity: raw.capacity ?? filteredSpecs.Capacity ?? null,
    material: raw.material ?? filteredSpecs.Material ?? null,
    dimensionsExpanded: raw.dimensionsExpanded ?? filteredSpecs['Dimensions (Expanded)'] ?? null,
    dimensionsCollapsed: raw.dimensionsCollapsed ?? filteredSpecs['Dimensions (Collapsed)'] ?? null,
    weight: raw.weight ?? filteredSpecs['Item Weight'] ?? null,
    temperatureRange: raw.temperatureRange ?? null,
    colorOptions: Array.isArray(raw.colorOptions) ? raw.colorOptions : [],
    coreFeatures: Array.isArray(raw.coreFeatures) ? raw.coreFeatures : [],
    targetAudience: Array.isArray(raw.targetAudience) ? raw.targetAudience : [],
    packageContents: Array.isArray(raw.packageContents) ? raw.packageContents : [],
    technicalSpecs: filteredSpecs,
  }
}

export async function readWorkspaceJson(fs, relPath) {
  const bytes = await fs.read(relPath)
  const text = decoder.decode(bytes)
  return JSON.parse(text)
}

export async function loadFixtureAsin(fs, asin) {
  const path = `${FIXTURE_DIR}/${asin}.json`
  try {
    const data = await readWorkspaceJson(fs, path)
    return { found: true, path, data }
  } catch (err) {
    if (err instanceof SyntaxError) {
      throw new Error(`CORRUPT_FIXTURE: ${path} contains invalid JSON (${err.message})`)
    }
    return { found: false, path, data: null }
  }
}

export async function listWorkspaceFixtures(fs) {
  let entries = []
  try {
    entries = await fs.list(FIXTURE_DIR)
  } catch {
    return []
  }
  const results = []
  for (const entry of entries) {
    const name = typeof entry === 'string' ? entry : entry?.name
    if (!name || !name.endsWith('.json')) continue
    const path = `${FIXTURE_DIR}/${name}`
    try {
      const data = await readWorkspaceJson(fs, path)
      if (data && typeof data === 'object' && typeof data.asin === 'string') {
        results.push({ path, data })
      }
    } catch {
      // Skip unreadable individual fixture while keeping listing resilient
    }
  }
  return results
}

export function computeMissingFields(product) {
  const missing = []
  if (!product?.title) missing.push('title')
  if (!Array.isArray(product?.bullets) || product.bullets.length < 5) missing.push('bullets')
  if (!product?.description) missing.push('description')
  if (!product?.searchTerms) missing.push('searchTerms')
  if (!Array.isArray(product?.images) || product.images.length === 0) missing.push('images')
  return missing
}
