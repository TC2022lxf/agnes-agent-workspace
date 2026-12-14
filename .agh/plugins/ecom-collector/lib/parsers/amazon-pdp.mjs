export const AMAZON_PDP_PARSER_ID = 'amazon-pdp@1'

const NAMED_ENTITIES = Object.freeze({
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  reg: '®',
  trade: '™',
  copy: '©',
})

export function decodeHtmlEntities(input) {
  if (!input || typeof input !== 'string') return ''
  return input
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = Number.parseInt(dec, 10)
      return Number.isFinite(code) ? String.fromCodePoint(code) : _
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      const code = Number.parseInt(hex, 16)
      return Number.isFinite(code) ? String.fromCodePoint(code) : _
    })
    .replace(/&([a-zA-Z]+);/g, (full, name) => NAMED_ENTITIES[name.toLowerCase()] ?? full)
}

export function cleanText(htmlOrText) {
  if (!htmlOrText || typeof htmlOrText !== 'string') return ''
  const withoutScripts = htmlOrText
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, ' ')
  const stripped = withoutScripts.replace(/<[^>]+>/g, ' ')
  return decodeHtmlEntities(stripped).replace(/\s+/g, ' ').trim()
}

export function detectAmazonBlock(html, statusCode) {
  if (statusCode === 403 || statusCode === 429 || statusCode === 503) {
    return {
      blocked: true,
      reason: 'HTTP_BLOCKED',
      statusCode,
    }
  }
  const text = typeof html === 'string' ? html : ''
  const captchaSignals = [
    '/errors/validateCaptcha',
    'Type the characters you see in this image',
    'Enter the characters you see below',
    'Sorry, we just need to make sure you\'re not a robot',
    'api-services-support@amazon.com',
    'opfcaptcha',
  ]
  for (const signal of captchaSignals) {
    if (text.includes(signal)) {
      return {
        blocked: true,
        reason: 'CAPTCHA_OR_ROBOT_CHECK',
        statusCode,
        signal,
      }
    }
  }
  return { blocked: false, statusCode }
}

/**
 * Extract balanced inner HTML of an element with a matching id="..." attribute.
 * Falls back gracefully on malformed HTML without external DOM dependencies.
 */
function extractElementById(html, id) {
  const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const openRe = new RegExp(`<([a-zA-Z][a-zA-Z0-9-]*)\\b[^>]*\\bid\\s*=\\s*["']${escaped}["'][^>]*>`, 'i')
  const match = openRe.exec(html)
  if (!match) return null

  const tagName = match[1].toLowerCase()
  const contentStart = match.index + match[0].length
  const tagRe = new RegExp(`<(\\/)?${tagName}\\b[^>]*>`, 'gi')
  tagRe.lastIndex = contentStart

  let depth = 1
  let m
  while ((m = tagRe.exec(html)) !== null) {
    if (m[1]) {
      depth -= 1
      if (depth === 0) {
        return html.slice(contentStart, m.index)
      }
    } else if (!m[0].endsWith('/>')) {
      depth += 1
    }
  }
  return html.slice(contentStart, Math.min(html.length, contentStart + 40_000))
}

function matchMetaContent(html, nameOrProp) {
  const escaped = nameOrProp.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re1 = new RegExp(
    `<meta\\b[^>]*\\b(?:name|property)\\s*=\\s*["']${escaped}["'][^>]*\\bcontent\\s*=\\s*["']([^"']*)["'][^>]*>`,
    'i',
  )
  const re2 = new RegExp(
    `<meta\\b[^>]*\\bcontent\\s*=\\s*["']([^"']*)["'][^>]*\\b(?:name|property)\\s*=\\s*["']${escaped}["'][^>]*>`,
    'i',
  )
  const m = re1.exec(html) ?? re2.exec(html)
  return m ? decodeHtmlEntities(m[1]).trim() : null
}

function cleanBrandText(raw) {
  if (!raw) return null
  let text = cleanText(raw)
  text = text
    .replace(/^Visit the\s+/i, '')
    .replace(/\s+Store$/i, '')
    .replace(/^Brand:\s*/i, '')
    .replace(/^Marke:\s*/i, '')
    .replace(/^ブランド:\s*/i, '')
    .trim()
  return text || null
}

function extractBrand(html, technicalSpecs) {
  const byline = cleanBrandText(extractElementById(html, 'bylineInfo') ?? extractElementById(html, 'brand'))
  if (byline && !/^no content\b/i.test(byline)) return byline

  const logo = html.match(/<img\b[^>]*\bid\s*=\s*["']brandLogoHiResByline["'][^>]*>/i)
  const alt = logo?.[0].match(/\balt\s*=\s*["']([^"']+)["']/i)
  const fromLogo = cleanBrandText(alt?.[1] ?? '')
  if (fromLogo) return fromLogo

  const store = html.match(/\btitle\s*=\s*["']Visit the\s+(.+?)\s+Store["']/i)
  if (store?.[1]) return cleanText(store[1])
  return technicalSpecs.Brand ?? null
}

function extractTitle(html) {
  const byId = extractElementById(html, 'productTitle') ?? extractElementById(html, 'title')
  const fromId = cleanText(byId)
  if (fromId) return fromId

  const metaTitle = matchMetaContent(html, 'title') ?? matchMetaContent(html, 'og:title')
  if (metaTitle) return metaTitle.replace(/^Amazon\.com\s*:\s*/i, '').trim()

  const titleMatch = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)
  if (titleMatch) {
    return cleanText(titleMatch[1]).replace(/^Amazon\.[^:]+:\s*/i, '').trim() || null
  }
  return null
}

function extractPrice(html) {
  const coreBlock =
    extractElementById(html, 'corePrice_feature_div') ??
    extractElementById(html, 'corePriceDisplay_desktop_feature_div') ??
    extractElementById(html, 'apex_desktop') ??
    html

  const offscreenMatch = coreBlock.match(/<span\b[^>]*class\s*=\s*["'][^"']*\ba-offscreen\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i)
  if (offscreenMatch) {
    const val = cleanText(offscreenMatch[1])
    if (val) return val
  }

  for (const id of ['priceblock_ourprice', 'priceblock_dealprice', 'priceblock_saleprice']) {
    const el = extractElementById(html, id)
    const val = cleanText(el)
    if (val) return val
  }
  return null
}

function extractRatingAndReviews(html) {
  let rating = null
  const popoverMatch = html.match(/<[^>]*\bid\s*=\s*["']acrPopover["'][^>]*\btitle\s*=\s*["']([^"']+)["']/i)
  const starAltMatch =
    popoverMatch ??
    html.match(/<span\b[^>]*class\s*=\s*["'][^"']*\ba-icon-alt\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i)

  if (starAltMatch) {
    const numMatch = decodeHtmlEntities(starAltMatch[1]).match(/(\d+(?:[.,]\d+)?)/)
    if (numMatch) {
      const parsed = Number.parseFloat(numMatch[1].replace(',', '.'))
      if (Number.isFinite(parsed) && parsed > 0 && parsed <= 5) rating = parsed
    }
  }

  let reviewCount = null
  const reviewEl = extractElementById(html, 'acrCustomerReviewText')
  if (reviewEl) {
    const digits = cleanText(reviewEl).replace(/[^\d]/g, '')
    if (digits) {
      const parsed = Number.parseInt(digits, 10)
      if (Number.isFinite(parsed)) reviewCount = parsed
    }
  }

  return { rating, reviewCount }
}

function extractBreadcrumbs(html) {
  const block = extractElementById(html, 'wayfinding-breadcrumbs_feature_div')
  if (!block) return null
  const items = []
  const linkRe = /<a\b[^>]*>([\s\S]*?)<\/a>/gi
  let m
  while ((m = linkRe.exec(block)) !== null) {
    const text = cleanText(m[1])
    if (text) items.push(text)
  }
  return items.length > 0 ? items.join(' > ') : null
}

function extractBullets(html) {
  const block = extractElementById(html, 'feature-bullets')
  if (!block) return []
  const bullets = []
  const itemRe = /<li\b[^>]*>([\s\S]*?)<\/li>/gi
  let m
  while ((m = itemRe.exec(block)) !== null) {
    if (/id\s*=\s*["']replacementPartsFitmentBullet["']/i.test(m[0])) continue
    const text = cleanText(m[1])
    if (!text) continue
    if (/^Make sure this fits by entering your model number/i.test(text)) continue
    bullets.push(text)
  }
  return bullets
}

function extractDescription(html) {
  const block = extractElementById(html, 'productDescription') ?? extractElementById(html, 'aplus')
  if (!block) {
    const metaDesc = matchMetaContent(html, 'description')
    return metaDesc || null
  }
  const text = cleanText(block)
  return text || null
}

function extractTechnicalSpecs(html) {
  const specs = {}
  const sectionIds = [
    'productDetails_techSpec_section_1',
    'productDetails_techSpec_section_2',
    'productDetails_detailBullets_sections1',
    'technicalSpecifications_section_1',
  ]

  for (const id of sectionIds) {
    const table = extractElementById(html, id)
    if (!table) continue
    const rowRe = /<tr\b[^>]*>[\s\S]*?<th\b[^>]*>([\s\S]*?)<\/th>[\s\S]*?<td\b[^>]*>([\s\S]*?)<\/td>[\s\S]*?<\/tr>/gi
    let m
    while ((m = rowRe.exec(table)) !== null) {
      const key = cleanText(m[1]).replace(/[:：]+$/, '').trim()
      const val = cleanText(m[2]).replace(/^[\u200e\u200f]+/, '').trim()
      if (key && val && !(key in specs)) {
        specs[key] = val
      }
    }
  }

  const detailBullets = extractElementById(html, 'detailBullets_feature_div')
  if (detailBullets) {
    const liRe = /<li\b[^>]*>([\s\S]*?)<\/li>/gi
    let m
    while ((m = liRe.exec(detailBullets)) !== null) {
      const text = cleanText(m[1]).replace(/[\u200e\u200f]/g, '')
      const colonIdx = text.indexOf(':')
      if (colonIdx > 0 && colonIdx < 60) {
        const key = text.slice(0, colonIdx).trim()
        const val = text.slice(colonIdx + 1).trim()
        if (key && val && !(key in specs)) {
          specs[key] = val
        }
      }
    }
  }

  return specs
}

function extractImages(html) {
  const images = []
  const seenUrls = new Set()

  const pushImage = (url, meta = {}) => {
    if (!url || typeof url !== 'string') return
    const normalized = url.trim()
    if (!normalized.startsWith('http') || seenUrls.has(normalized)) return
    seenUrls.add(normalized)
    images.push({
      slot: images.length + 1,
      role: images.length === 0 ? 'main' : 'secondary',
      url: normalized,
      alt: meta.alt ?? null,
      width: meta.width ?? null,
      height: meta.height ?? null,
    })
  }

  // 1. #landingImage attributes
  const landingTag = html.match(/<img\b[^>]*\bid\s*=\s*["']landingImage["'][^>]*>/i)
  if (landingTag) {
    const tag = landingTag[0]
    const altMatch = tag.match(/\balt\s*=\s*["']([^"']*)["']/i)
    const alt = altMatch ? decodeHtmlEntities(altMatch[1]).trim() : null
    const oldHires = tag.match(/\bdata-old-hires\s*=\s*["']([^"']+)["']/i)
    if (oldHires) pushImage(oldHires[1], { alt })

    const dynMatch = tag.match(/\bdata-a-dynamic-image\s*=\s*["']([^"']+)["']/i)
    if (dynMatch) {
      try {
        const parsed = JSON.parse(decodeHtmlEntities(dynMatch[1]))
        const entries = Object.entries(parsed).sort((a, b) => (b[1]?.[0] ?? 0) - (a[1]?.[0] ?? 0))
        if (entries[0]) {
          const [bestUrl, dims] = entries[0]
          pushImage(bestUrl, { alt, width: dims?.[0] ?? null, height: dims?.[1] ?? null })
        }
      } catch {
        // Ignore malformed dynamic image JSON
      }
    }
    const srcMatch = tag.match(/\bsrc\s*=\s*["'](https?:\/\/[^"']+)["']/i)
    if (srcMatch) pushImage(srcMatch[1], { alt })
  }

  // 2. Embedded colorImages / ImageBlockATF JSON
  const hiResRe = /"(?:hiRes|large)"\s*:\s*"(https?:\\?\/\\?\/[^"]+)"/g
  let m
  while ((m = hiResRe.exec(html)) !== null && images.length < 9) {
    const url = m[1].replace(/\\\//g, '/')
    pushImage(url)
  }

  return images
}

export function extractProductFacts(record) {
  const specs = record?.technicalSpecs && typeof record.technicalSpecs === 'object' ? record.technicalSpecs : {}
  const filteredSpecs = Object.fromEntries(
    Object.entries(specs).filter(([key]) => key.toLowerCase() !== 'brand'),
  )
  return {
    sourceAsinOmittedForBlankGeneration: true,
    categoryBreadcrumb: record?.categoryBreadcrumb ?? null,
    productType: null,
    capacity: filteredSpecs.Capacity ?? filteredSpecs['Volume Capacity'] ?? null,
    material: filteredSpecs.Material ?? null,
    dimensionsExpanded: filteredSpecs['Product Dimensions'] ?? filteredSpecs.Dimensions ?? null,
    dimensionsCollapsed: null,
    weight: filteredSpecs['Item Weight'] ?? null,
    temperatureRange: null,
    colorOptions: filteredSpecs.Color ? [filteredSpecs.Color] : [],
    coreFeatures: Array.isArray(record?.bullets) ? record.bullets.slice(0, 5) : [],
    targetAudience: [],
    packageContents: filteredSpecs['Included Components'] ? [filteredSpecs['Included Components']] : [],
    technicalSpecs: filteredSpecs,
  }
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

export function parseAmazonPdpHtml(html, { asin, market, targetUrl }) {
  const title = extractTitle(html)
  const technicalSpecs = extractTechnicalSpecs(html)
  const brand = extractBrand(html, technicalSpecs)
  const price = extractPrice(html)
  const { rating, reviewCount } = extractRatingAndReviews(html)
  const categoryBreadcrumb = extractBreadcrumbs(html)
  const bullets = extractBullets(html)
  const description = extractDescription(html)
  const images = extractImages(html)
  const availability = cleanText(extractElementById(html, 'availability')) || null
  const capturedAt = new Date().toISOString()

  const product = {
    asin,
    market,
    dataOrigin: 'crawler-public-html',
    sourceUrls: [targetUrl],
    capturedAt,
    categoryBreadcrumb,
    brand,
    price,
    rating,
    reviewCount,
    availability,
    title,
    bullets,
    description,
    technicalSpecs,
    searchTerms: null,
    images,
  }
  product.rawProductFacts = extractProductFacts(product)

  return {
    parserId: AMAZON_PDP_PARSER_ID,
    product,
    missingFields: computeMissingFields(product),
  }
}

export const amazonPdpParser = Object.freeze({
  id: AMAZON_PDP_PARSER_ID,
  platform: 'amazon',
  pageType: 'pdp',
  parse: parseAmazonPdpHtml,
})
