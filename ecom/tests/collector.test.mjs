import { createPluginTestHost } from '@agnes/host/author-testkit'
import { afterEach, describe, expect, it } from 'vitest'
import { createCollectorPlugin } from '../../.agh/plugins/ecom-collector/index.mjs'
import { AMAZON_PDP_PARSER_ID, parseAmazonPdpHtml } from '../../.agh/plugins/ecom-collector/lib/parsers/amazon-pdp.mjs'
import { resolveAmazonTarget } from '../../.agh/plugins/ecom-collector/lib/sites.mjs'
import { COLLECTOR_DIR, createIsolatedEcomWorkspace } from './harness.mjs'

const cleanups = []
afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()()
  }
})

const SAMPLE_AMAZON_HTML = `<!doctype html>
<html>
  <head>
    <title>Amazon.com: TrailPro 32oz Insulated Water Bottle</title>
  </head>
  <body>
    <div id="wayfinding-breadcrumbs_feature_div">
      <ul>
        <li><a href="/sports">Sports &amp; Outdoors</a></li>
        <li><a href="/bottles">Water Bottles</a></li>
      </ul>
    </div>
    <span id="productTitle">TrailPro 32oz Insulated Stainless Steel Water Bottle &amp; Straw</span>
    <a id="bylineInfo">Visit the TrailPro Store</a>
    <div id="corePrice_feature_div">
      <span class="a-price"><span class="a-offscreen">$29.99</span></span>
    </div>
    <span id="acrPopover" title="4.7 out of 5 stars"></span>
    <span id="acrCustomerReviewText">12,345 ratings</span>
    <div id="availability"><span>In Stock</span></div>
    <div id="feature-bullets">
      <ul>
        <li id="replacementPartsFitmentBullet"><span>Make sure this fits by entering your model number.</span></li>
        <li><span class="a-list-item">Double-wall vacuum insulation keeps drinks cold for 24 hours.</span></li>
        <li><span class="a-list-item">Food-grade 18/8 stainless steel, BPA-free flip straw lid.</span></li>
        <li><span class="a-list-item">Leakproof carry loop for gym, hiking, and daily commute.</span></li>
        <li><span class="a-list-item">Wide mouth opening fits ice cubes easily.</span></li>
        <li><span class="a-list-item">Dishwasher-safe lid for quick cleaning.</span></li>
      </ul>
    </div>
    <div id="productDescription">
      <p>Built for outdoor hydration &amp; everyday travel.</p>
    </div>
    <table id="productDetails_techSpec_section_1">
      <tr><th>Brand</th><td>TrailPro</td></tr>
      <tr><th>Capacity</th><td>32 Fluid Ounces</td></tr>
      <tr><th>Material</th><td>Stainless Steel</td></tr>
      <tr><th>Color</th><td>Matte Black</td></tr>
    </table>
    <img id="landingImage"
      alt="TrailPro 32oz Bottle Main"
      data-old-hires="https://m.media-amazon.com/images/I/71sampleMain._AC_SL1500_.jpg"
      src="https://m.media-amazon.com/images/I/71sampleMain._AC_SX679_.jpg" />
  </body>
</html>`

function createMemoryStore() {
  const data = new Map()
  return {
    get: (k) => data.get(k),
    set: (k, v) => data.set(k, v),
    delete: (k) => data.delete(k),
    scan: ({ prefix }) => ({
      rows: [...data.entries()].filter(([k]) => k.startsWith(prefix)).map(([key, value]) => ({ key, value })),
    }),
    transaction: (fn) => fn(),
  }
}

describe('Pluggable E-commerce Data Collector (@local-ecom/collector)', () => {
  it('resolves ASIN and market across supported Amazon marketplaces', () => {
    const us = resolveAmazonTarget({ asin: 'b085dtzqnz', market: 'US' })
    expect(us).toMatchObject({
      ok: true,
      asin: 'B085DTZQNZ',
      market: 'US',
      targetUrl: 'https://www.amazon.com/dp/B085DTZQNZ',
    })

    const de = resolveAmazonTarget({ url: 'https://www.amazon.de/dp/B085DTZQNZ/ref=sr_1_1' })
    expect(de).toMatchObject({
      ok: true,
      asin: 'B085DTZQNZ',
      market: 'DE',
      targetUrl: 'https://www.amazon.de/dp/B085DTZQNZ',
    })

    expect(resolveAmazonTarget({ asin: 'bad' }).ok).toBe(false)
    expect(resolveAmazonTarget({ url: 'https://example.com/dp/B085DTZQNZ' }).code).toBe('UNSUPPORTED_AMAZON_HOST')
  })

  it('parses Amazon PDP HTML into structured product schema compatible with ecom fixtures', () => {
    const parsed = parseAmazonPdpHtml(SAMPLE_AMAZON_HTML, {
      asin: 'B0TEST1234',
      market: 'US',
      targetUrl: 'https://www.amazon.com/dp/B0TEST1234',
    })
    expect(parsed.parserId).toBe(AMAZON_PDP_PARSER_ID)
    expect(parsed.product).toMatchObject({
      asin: 'B0TEST1234',
      market: 'US',
      dataOrigin: 'crawler-public-html',
      brand: 'TrailPro',
      price: '$29.99',
      rating: 4.7,
      reviewCount: 12345,
      availability: 'In Stock',
      categoryBreadcrumb: 'Sports & Outdoors > Water Bottles',
      title: 'TrailPro 32oz Insulated Stainless Steel Water Bottle & Straw',
    })
    expect(parsed.product.bullets).toHaveLength(5)
    expect(parsed.product.technicalSpecs).toMatchObject({
      Capacity: '32 Fluid Ounces',
      Material: 'Stainless Steel',
    })
    expect(parsed.product.images[0]).toMatchObject({
      slot: 1,
      role: 'main',
      url: 'https://m.media-amazon.com/images/I/71sampleMain._AC_SL1500_.jpg',
    })
    expect(parsed.product.rawProductFacts).toMatchObject({
      sourceAsinOmittedForBlankGeneration: true,
      capacity: '32 Fluid Ounces',
      material: 'Stainless Steel',
    })
    // Brand must be stripped from rawProductFacts.technicalSpecs
    expect(parsed.product.rawProductFacts.technicalSpecs.Brand).toBeUndefined()
  })

  it('fetches via crawler, caches to ecom/data/asin-cache, and serves ecom_source_read without network', async () => {
    const ws = await createIsolatedEcomWorkspace()
    cleanups.push(() => ws.cleanup())

    const fetchCalls = []
    const collector = createCollectorPlugin()
    const host = await createPluginTestHost(collector.plugin, {
      packageDir: COLLECTOR_DIR,
      context: {
        fs: ws.fs,
        store: createMemoryStore(),
        net: {
          async fetchPublic(url) {
            fetchCalls.push(url)
            return {
              url,
              statusCode: 200,
              contentType: 'text/html; charset=utf-8',
              body: { kind: 'html', content: SAMPLE_AMAZON_HTML },
              truncation: { bytes: false, decoded: false },
            }
          },
        },
      },
    })
    cleanups.push(() => host.dispose())

    // 1. Read before fetch -> CACHE_MISS
    const miss = (await host.invoke('ecom_source_read', { asin: 'B0TEST1234', market: 'US' })).structured
    expect(miss.found).toBe(false)
    expect(miss.status).toBe('CACHE_MISS')

    // 2. Fetch via crawler -> parses & persists to cache
    const fetched = (await host.invoke('ecom_source_fetch', { asin: 'B0TEST1234', market: 'US' })).structured
    expect(fetched.found).toBe(true)
    expect(fetched.cacheHit).toBe(false)
    expect(fetched.cachePath).toBe('ecom/data/asin-cache/US/B0TEST1234.json')
    expect(fetched.provenance.providerId).toBe('amazon-html-crawler')
    expect(fetchCalls).toEqual(['https://www.amazon.com/dp/B0TEST1234'])

    // 3. Subsequent read -> hits cache, no extra fetch
    const cachedRead = (
      await host.invoke('ecom_source_read', {
        asin: 'B0TEST1234',
        market: 'US',
        extractBlankFactsOnly: true,
      })
    ).structured
    expect(cachedRead.found).toBe(true)
    expect(cachedRead.cacheHit).toBe(true)
    expect(cachedRead.product).toBeNull()
    expect(cachedRead.rawProductFacts.sourceAsinOmittedForBlankGeneration).toBe(true)
    expect(fetchCalls).toHaveLength(1)
  })

  it('opens circuit breaker on CAPTCHA/block and never retries', async () => {
    const ws = await createIsolatedEcomWorkspace()
    cleanups.push(() => ws.cleanup())

    let fetchCount = 0
    const collector = createCollectorPlugin()
    const host = await createPluginTestHost(collector.plugin, {
      packageDir: COLLECTOR_DIR,
      context: {
        fs: ws.fs,
        store: createMemoryStore(),
        net: {
          async fetchPublic(url) {
            fetchCount += 1
            return {
              url,
              statusCode: 200,
              contentType: 'text/html',
              body: {
                kind: 'html',
                content: '<html><body><form action="/errors/validateCaptcha">Type the characters you see in this image</form></body></html>',
              },
              truncation: { bytes: false, decoded: false },
            }
          },
        },
      },
    })
    cleanups.push(() => host.dispose())

    const first = (await host.invoke('ecom_source_fetch', { asin: 'B0BLOCK123', market: 'US' })).structured
    expect(first.found).toBe(false)
    expect(first.status).toBe('BLOCKED')
    expect(first.reason).toBe('CAPTCHA_OR_ROBOT_CHECK')
    expect(fetchCount).toBe(1)

    // Second call hits circuit breaker immediately without calling fetchPublic
    const second = (await host.invoke('ecom_source_fetch', { asin: 'B0BLOCK123', market: 'US' })).structured
    expect(second.found).toBe(false)
    expect(second.status).toBe('BLOCKED')
    expect(second.reason).toBe('CIRCUIT_OPEN')
    expect(fetchCount).toBe(1)
  })

  it('supports plugging in an API provider later and prioritizing it over the crawler', async () => {
    const ws = await createIsolatedEcomWorkspace()
    cleanups.push(() => ws.cleanup())

    const collector = createCollectorPlugin()
    let crawlerCalled = false

    // Plug in a custom API provider
    collector.providerRegistry.register({
      id: 'sp-api',
      kind: 'api',
      priority: 300,
      supports: () => true,
      isAvailable: () => true,
      async collect(req) {
        return {
          ok: true,
          status: 'OK',
          providerId: 'sp-api',
          kind: 'api',
          dataOrigin: 'licensed-api',
          product: {
            asin: req.asin,
            market: req.market,
            dataOrigin: 'licensed-api',
            sourceUrls: [req.targetUrl],
            capturedAt: new Date().toISOString(),
            title: 'API Supplied Title',
            brand: 'ApiBrand',
            bullets: ['B1', 'B2', 'B3', 'B4', 'B5'],
            description: 'API description',
            searchTerms: null,
            technicalSpecs: {},
            images: [],
          },
          provenance: { providerId: 'sp-api', kind: 'api' },
        }
      },
    })

    const host = await createPluginTestHost(collector.plugin, {
      packageDir: COLLECTOR_DIR,
      context: {
        fs: ws.fs,
        store: createMemoryStore(),
        net: {
          async fetchPublic() {
            crawlerCalled = true
            throw new Error('Should not call crawler when API provider is available')
          },
        },
      },
    })
    cleanups.push(() => host.dispose())

    const res = (await host.invoke('ecom_source_fetch', { asin: 'B0API00001', market: 'JP' })).structured
    expect(res.found).toBe(true)
    expect(res.dataOrigin).toBe('licensed-api')
    expect(res.provenance.providerId).toBe('sp-api')
    expect(res.product.title).toBe('API Supplied Title')
    expect(crawlerCalled).toBe(false)
  })
})
