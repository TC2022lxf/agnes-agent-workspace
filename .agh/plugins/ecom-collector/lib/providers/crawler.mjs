import { detectAmazonBlock } from '../parsers/amazon-pdp.mjs'

export const amazonHtmlCrawlerProvider = Object.freeze({
  id: 'amazon-html-crawler',
  kind: 'crawler',
  priority: 100,
  supports({ platform = 'amazon' }) {
    return platform === 'amazon'
  },
  isAvailable(ctx) {
    return typeof ctx?.net?.fetchPublic === 'function'
  },
  async collect(req, runtime) {
    const { ctx, parserRegistry } = runtime
    if (typeof ctx?.net?.fetchPublic !== 'function') {
      return {
        ok: false,
        status: 'UNAVAILABLE',
        reason: 'WEB_FETCH_UNAVAILABLE',
        providerId: 'amazon-html-crawler',
        message: 'Host does not provide net.fetchPublic (check network.publicRead capability).',
      }
    }

    let response
    try {
      response = await ctx.net.fetchPublic(req.targetUrl)
    } catch (err) {
      if (ctx.signal?.aborted) throw err
      const code = err && typeof err === 'object' && 'code' in err ? String(err.code) : 'WEB_NETWORK_ERROR'
      if (code === 'E_CAPABILITY_UNDECLARED') throw err
      return {
        ok: false,
        status: 'ERROR',
        reason: code,
        providerId: 'amazon-html-crawler',
        message: err instanceof Error ? err.message : String(err),
      }
    }
    ctx.signal?.throwIfAborted?.()

    if (response.body?.kind === 'zip') {
      return {
        ok: false,
        status: 'ERROR',
        reason: 'UNEXPECTED_BINARY_RESPONSE',
        providerId: 'amazon-html-crawler',
        statusCode: response.statusCode,
        message: 'Amazon product page returned unexpected binary/zip content.',
      }
    }

    const html = typeof response.body?.content === 'string' ? response.body.content : ''
    const block = detectAmazonBlock(html, response.statusCode)
    if (block.blocked) {
      return {
        ok: false,
        status: 'BLOCKED',
        reason: block.reason,
        providerId: 'amazon-html-crawler',
        statusCode: response.statusCode,
        message: `Blocked by ${req.site.host} (${block.reason}, HTTP ${response.statusCode}). Do not bypass CAPTCHA; use @agnes/browser for human-in-the-loop inspection or configure an API provider.`,
      }
    }

    if (response.statusCode < 200 || response.statusCode >= 300) {
      return {
        ok: false,
        status: 'ERROR',
        reason: 'HTTP_ERROR',
        providerId: 'amazon-html-crawler',
        statusCode: response.statusCode,
        message: `HTTP ${response.statusCode} while fetching ${req.targetUrl}`,
      }
    }

    const parser = parserRegistry.resolve('amazon', 'pdp')
    if (!parser) {
      return {
        ok: false,
        status: 'ERROR',
        reason: 'PARSER_NOT_FOUND',
        providerId: 'amazon-html-crawler',
        message: 'No parser registered for amazon:pdp.',
      }
    }

    const parsed = parser.parse(html, {
      asin: req.asin,
      market: req.market,
      targetUrl: response.url || req.targetUrl,
      site: req.site,
    })

    const truncated = Boolean(response.truncation?.bytes || response.truncation?.decoded)
    const bulletCount = Array.isArray(parsed.product?.bullets) ? parsed.product.bullets.length : 0
    if (truncated && bulletCount === 0) {
      return {
        ok: false,
        status: 'INCOMPLETE',
        reason: 'PUBLIC_FETCH_TRUNCATED',
        providerId: 'amazon-html-crawler',
        statusCode: response.statusCode,
        message:
          'Public fetch stopped before the product body (no feature bullets). The partial page was not cached.',
      }
    }

    return {
      ok: true,
      status: 'OK',
      providerId: 'amazon-html-crawler',
      kind: 'crawler',
      dataOrigin: 'crawler-public-html',
      product: parsed.product,
      missingFields: parsed.missingFields,
      provenance: {
        providerId: 'amazon-html-crawler',
        kind: 'crawler',
        parserId: parsed.parserId,
        fetchedUrl: response.url || req.targetUrl,
        statusCode: response.statusCode,
        truncated: Boolean(response.truncation?.bytes || response.truncation?.decoded),
        fetchedAt: parsed.product.capturedAt,
      },
    }
  },
})
