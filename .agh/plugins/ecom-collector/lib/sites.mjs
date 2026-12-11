export const ASIN_REGEX = /^[A-Z0-9]{10}$/

export const AMAZON_MARKETS = Object.freeze({
  US: { market: 'US', host: 'www.amazon.com', origin: 'https://www.amazon.com', currency: 'USD', language: 'en-US' },
  UK: { market: 'UK', host: 'www.amazon.co.uk', origin: 'https://www.amazon.co.uk', currency: 'GBP', language: 'en-GB' },
  DE: { market: 'DE', host: 'www.amazon.de', origin: 'https://www.amazon.de', currency: 'EUR', language: 'de-DE' },
  JP: { market: 'JP', host: 'www.amazon.co.jp', origin: 'https://www.amazon.co.jp', currency: 'JPY', language: 'ja-JP' },
  CA: { market: 'CA', host: 'www.amazon.ca', origin: 'https://www.amazon.ca', currency: 'CAD', language: 'en-CA' },
  FR: { market: 'FR', host: 'www.amazon.fr', origin: 'https://www.amazon.fr', currency: 'EUR', language: 'fr-FR' },
  IT: { market: 'IT', host: 'www.amazon.it', origin: 'https://www.amazon.it', currency: 'EUR', language: 'it-IT' },
  ES: { market: 'ES', host: 'www.amazon.es', origin: 'https://www.amazon.es', currency: 'EUR', language: 'es-ES' },
  AU: { market: 'AU', host: 'www.amazon.com.au', origin: 'https://www.amazon.com.au', currency: 'AUD', language: 'en-AU' },
})

export const SUPPORTED_MARKETS = Object.freeze(Object.keys(AMAZON_MARKETS))

const HOST_TO_MARKET = Object.freeze({
  'amazon.com': 'US',
  'www.amazon.com': 'US',
  'smile.amazon.com': 'US',
  'amazon.co.uk': 'UK',
  'www.amazon.co.uk': 'UK',
  'amazon.de': 'DE',
  'www.amazon.de': 'DE',
  'amazon.co.jp': 'JP',
  'www.amazon.co.jp': 'JP',
  'amazon.ca': 'CA',
  'www.amazon.ca': 'CA',
  'amazon.fr': 'FR',
  'www.amazon.fr': 'FR',
  'amazon.it': 'IT',
  'www.amazon.it': 'IT',
  'amazon.es': 'ES',
  'www.amazon.es': 'ES',
  'amazon.com.au': 'AU',
  'www.amazon.com.au': 'AU',
})

export function extractAsin(input) {
  if (!input || typeof input !== 'string') return undefined
  const trimmed = input.trim()
  if (ASIN_REGEX.test(trimmed.toUpperCase())) return trimmed.toUpperCase()
  const match = trimmed.match(/(?:\/dp\/|\/gp\/product\/|asin=)([A-Za-z0-9]{10})/i)
  if (match && ASIN_REGEX.test(match[1].toUpperCase())) return match[1].toUpperCase()
  return undefined
}

export function inferMarketFromUrl(url) {
  if (!url || typeof url !== 'string') return undefined
  try {
    const parsed = new URL(url)
    return HOST_TO_MARKET[parsed.hostname.toLowerCase()]
  } catch {
    return undefined
  }
}

export function getAmazonSite(market = 'US') {
  const key = String(market || 'US').toUpperCase()
  return AMAZON_MARKETS[key] ?? null
}

export function buildAmazonProductUrl(market, asin) {
  const site = getAmazonSite(market)
  if (!site) return null
  return `${site.origin}/dp/${asin}`
}

export function resolveAmazonTarget({ asin, url, market }) {
  const resolvedAsin = asin ? extractAsin(asin) : url ? extractAsin(url) : undefined
  if (asin && !resolvedAsin) {
    return { ok: false, code: 'INVALID_ASIN', message: `"${asin}" is not a valid 10-character Amazon ASIN.` }
  }
  if (url && !resolvedAsin) {
    return {
      ok: false,
      code: 'INVALID_AMAZON_URL',
      message: `Could not extract a valid 10-character ASIN from URL "${url}".`,
    }
  }
  if (!resolvedAsin) {
    return {
      ok: false,
      code: 'MISSING_TARGET',
      message: 'Provide either asin (e.g. B085DTZQNZ) or an Amazon product url containing /dp/<ASIN>.',
    }
  }

  const inferredMarket = url ? inferMarketFromUrl(url) : undefined
  if (url && !inferredMarket) {
    return {
      ok: false,
      code: 'UNSUPPORTED_AMAZON_HOST',
      message: `URL host is not a supported Amazon marketplace (${SUPPORTED_MARKETS.join(', ')}).`,
    }
  }

  const resolvedMarket = String(market || inferredMarket || 'US').toUpperCase()
  const site = getAmazonSite(resolvedMarket)
  if (!site) {
    return {
      ok: false,
      code: 'UNSUPPORTED_MARKET',
      message: `Unsupported market "${resolvedMarket}". Supported: ${SUPPORTED_MARKETS.join(', ')}.`,
    }
  }

  return {
    ok: true,
    asin: resolvedAsin,
    market: resolvedMarket,
    site,
    targetUrl: buildAmazonProductUrl(resolvedMarket, resolvedAsin),
  }
}
