import { readFileSync } from 'node:fs'
import { defineAgnesPlugin, defineTool, readOnlyTool, toolError } from '@agnes/plugin-runtime'
import { Type } from '@sinclair/typebox'
import { checkHostBudget, createMemoryStoreFallback, recordHostBlocked, recordHostSuccess } from './lib/budget.mjs'
import { DEFAULT_CACHE_MAX_AGE_MS, readCachedAsin, readFixtureAsin, writeCachedAsin } from './lib/cache.mjs'
import { computeMissingFields, extractProductFacts } from './lib/parsers/amazon-pdp.mjs'
import { createParserRegistry } from './lib/parsers/registry.mjs'
import { createProviderRegistry } from './lib/providers/registry.mjs'
import { resolveAmazonTarget, SUPPORTED_MARKETS } from './lib/sites.mjs'

const MarketSchema = Type.Union(
  SUPPORTED_MARKETS.map((m) => Type.Literal(m)),
  { description: `Target Amazon marketplace (${SUPPORTED_MARKETS.join(', ')}). Defaults to US.` },
)

const readParams = Type.Object(
  {
    asin: Type.Optional(Type.String({ minLength: 1, maxLength: 32, description: 'Amazon 10-character ASIN.' })),
    url: Type.Optional(Type.String({ minLength: 1, maxLength: 1024, description: 'Amazon product URL containing /dp/<ASIN>.' })),
    market: Type.Optional(MarketSchema),
    maxAgeMs: Type.Optional(
      Type.Integer({ minimum: 0, description: 'Maximum cache age in ms before treating cache as stale (default 24h).' }),
    ),
    extractBlankFactsOnly: Type.Optional(
      Type.Boolean({ description: 'When true, strips brand/copy and returns neutral rawProductFacts.' }),
    ),
  },
  { additionalProperties: false },
)

const fetchParams = Type.Object(
  {
    asin: Type.Optional(Type.String({ minLength: 1, maxLength: 32, description: 'Amazon 10-character ASIN.' })),
    url: Type.Optional(Type.String({ minLength: 1, maxLength: 1024, description: 'Amazon product URL containing /dp/<ASIN>.' })),
    market: Type.Optional(MarketSchema),
    provider: Type.Optional(
      Type.Union(
        [
          Type.Literal('auto'),
          Type.Literal('crawler'),
          Type.Literal('api'),
          Type.Literal('fixture'),
          Type.Literal('amazon-html-crawler'),
          Type.Literal('sp-api'),
          Type.Literal('sellersprite'),
          Type.Literal('workspace-fixture'),
        ],
        { description: 'Collection provider or kind. "auto" uses configured APIs first, then public HTML crawler.' },
      ),
    ),
    forceRefresh: Type.Optional(
      Type.Boolean({ description: 'Bypass fresh cache and fetch from provider directly.' }),
    ),
    maxAgeMs: Type.Optional(
      Type.Integer({ minimum: 0, description: 'Cache freshness window in ms (default 24h).' }),
    ),
    saveToCache: Type.Optional(
      Type.Boolean({ description: 'Persist normalized product JSON to ecom/data/asin-cache/<MARKET>/<ASIN>.json (default true).' }),
    ),
    extractBlankFactsOnly: Type.Optional(
      Type.Boolean({ description: 'When true, strips brand/copy and returns neutral rawProductFacts.' }),
    ),
  },
  { additionalProperties: false },
)

function formatSuccessPayload({
  asin,
  market,
  targetUrl,
  product,
  dataOrigin,
  cacheHit,
  cachePath,
  provenance,
  extractBlankFactsOnly,
  providers,
}) {
  const rawProductFacts = product.rawProductFacts ?? extractProductFacts(product)
  const payload = {
    found: true,
    status: 'OK',
    market,
    asin,
    targetUrl,
    dataOrigin,
    cacheHit: Boolean(cacheHit),
    cachePath: cachePath ?? null,
    extractBlankFactsOnly: Boolean(extractBlankFactsOnly),
    product: extractBlankFactsOnly ? null : product,
    rawProductFacts,
    missingFields: extractBlankFactsOnly ? [] : computeMissingFields(product),
    provenance,
    availableProviders: providers,
  }
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    structured: payload,
  }
}

export function createCollectorPlugin({
  providerRegistry = createProviderRegistry(),
  parserRegistry = createParserRegistry(),
  fallbackStore = createMemoryStoreFallback(),
} = {}) {
  const ecomSourceReadTool = defineTool({
    name: 'ecom_source_read',
    description:
      'Read cached Amazon product data (ecom/data/asin-cache) or workspace fixtures without making network calls.',
    parameters: readParams,
    meta: {
      ...readOnlyTool,
      discoveryGroup: 'ecom-collector',
    },
    async execute(args, ctx) {
      ctx.signal?.throwIfAborted?.()
      const target = resolveAmazonTarget(args)
      if (!target.ok) return toolError(`${target.code}: ${target.message}`)

      const maxAgeMs = args.maxAgeMs ?? DEFAULT_CACHE_MAX_AGE_MS
      const cached = await readCachedAsin(ctx.fs, target.market, target.asin, maxAgeMs)
      if (cached.found && cached.record) {
        return formatSuccessPayload({
          asin: target.asin,
          market: target.market,
          targetUrl: target.targetUrl,
          product: cached.record,
          dataOrigin: cached.record.dataOrigin ?? 'crawler-public-html',
          cacheHit: true,
          cachePath: cached.path,
          provenance: {
            providerId: 'workspace-cache',
            fresh: cached.fresh,
            ageMs: cached.ageMs,
          },
          extractBlankFactsOnly: args.extractBlankFactsOnly,
          providers: providerRegistry.list(),
        })
      }

      const fixture = await readFixtureAsin(ctx.fs, target.asin)
      if (fixture.found && fixture.data) {
        return formatSuccessPayload({
          asin: target.asin,
          market: target.market,
          targetUrl: target.targetUrl,
          product: fixture.data,
          dataOrigin: fixture.data.dataOrigin ?? 'workspace-fixture',
          cacheHit: false,
          cachePath: fixture.path,
          provenance: { providerId: 'workspace-fixture', fixturePath: fixture.path },
          extractBlankFactsOnly: args.extractBlankFactsOnly,
          providers: providerRegistry.list(),
        })
      }

      const miss = {
        found: false,
        status: 'CACHE_MISS',
        market: target.market,
        asin: target.asin,
        targetUrl: target.targetUrl,
        cachePath: cached.path,
        guidance: 'Not in local cache or fixtures. Call ecom_source_fetch to crawl or query an API provider.',
        availableProviders: providerRegistry.list(),
      }
      return {
        content: [{ type: 'text', text: JSON.stringify(miss, null, 2) }],
        structured: miss,
      }
    },
  })

  const ecomSourceFetchTool = defineTool({
    name: 'ecom_source_fetch',
    description:
      'Collect and parse Amazon product data by market and ASIN/URL via pluggable providers (HTML crawler first, API providers pluggable later). Persists structured product data to workspace cache.',
    parameters: fetchParams,
    meta: {
      isReadOnly: false,
      isDestructive: false,
      isConcurrencySafe: false,
      isOpenWorld: true,
      replay: 'never',
      requiresApproval: 'destructive',
      costHint: { wallMs: 30_000 },
      discoveryGroup: 'ecom-collector',
    },
    async execute(args, ctx) {
      ctx.signal?.throwIfAborted?.()
      const target = resolveAmazonTarget(args)
      if (!target.ok) return toolError(`${target.code}: ${target.message}`)

      const store = ctx.store ?? fallbackStore
      const maxAgeMs = args.maxAgeMs ?? DEFAULT_CACHE_MAX_AGE_MS
      const selector = args.provider ?? 'auto'
      const saveToCache = args.saveToCache !== false

      const cacheMaySatisfy =
        selector === 'auto' || selector === 'amazon-html-crawler' || selector === 'crawler'
      if (!args.forceRefresh && cacheMaySatisfy) {
        const cached = await readCachedAsin(ctx.fs, target.market, target.asin, maxAgeMs)
        if (cached.found && cached.fresh && cached.record) {
          return formatSuccessPayload({
            asin: target.asin,
            market: target.market,
            targetUrl: target.targetUrl,
            product: cached.record,
            dataOrigin: cached.record.dataOrigin ?? 'crawler-public-html',
            cacheHit: true,
            cachePath: cached.path,
            provenance: {
              providerId: 'workspace-cache',
              fresh: true,
              ageMs: cached.ageMs,
            },
            extractBlankFactsOnly: args.extractBlankFactsOnly,
            providers: providerRegistry.list(),
          })
        }
      }

      const candidates = providerRegistry.resolveCandidates(selector, {
        ctx,
        platform: 'amazon',
        market: target.market,
      })

      if (candidates.length === 0) {
        const noProvider = {
          found: false,
          status: 'NO_PROVIDER_AVAILABLE',
          market: target.market,
          asin: target.asin,
          targetUrl: target.targetUrl,
          requestedProvider: selector,
          availableProviders: providerRegistry.list(),
          guidance:
            'No matching available provider. Ensure network.publicRead is granted for crawler, or configure an API provider.',
        }
        return {
          content: [{ type: 'text', text: JSON.stringify(noProvider, null, 2) }],
          structured: noProvider,
        }
      }

      const attempts = []
      for (const provider of candidates) {
        if (provider.kind === 'crawler') {
          const budget = checkHostBudget(store, target.site.host)
          if (!budget.allowed) {
            const blocked = {
              found: false,
              status: 'BLOCKED',
              reason: budget.reason,
              retryAfterMs: budget.retryAfterMs,
              market: target.market,
              asin: target.asin,
              targetUrl: target.targetUrl,
              providerId: provider.id,
              guidance:
                'Host is in circuit-breaker backoff or daily quota reached. Wait or use @agnes/browser / API provider.',
            }
            return {
              content: [{ type: 'text', text: JSON.stringify(blocked, null, 2) }],
              structured: blocked,
            }
          }
        }

        const res = await provider.collect(target, { ctx, parserRegistry })
        attempts.push({ providerId: provider.id, status: res.status, reason: res.reason ?? null })

        if (res.ok) {
          if (provider.kind === 'crawler') {
            recordHostSuccess(store, target.site.host)
          }
          let cachePath = null
          if (saveToCache && ctx.fs?.write && provider.kind !== 'fixture') {
            cachePath = await writeCachedAsin(ctx.fs, target.market, target.asin, res.product)
          }
          return formatSuccessPayload({
            asin: target.asin,
            market: target.market,
            targetUrl: target.targetUrl,
            product: res.product,
            dataOrigin: res.dataOrigin,
            cacheHit: false,
            cachePath: cachePath ?? res.fixturePath ?? null,
            provenance: res.provenance,
            extractBlankFactsOnly: args.extractBlankFactsOnly,
            providers: providerRegistry.list(),
          })
        }

        if (res.status === 'BLOCKED') {
          const retryAfterMs =
            provider.kind === 'crawler' ? recordHostBlocked(store, target.site.host, res.reason) : null
          const blocked = {
            found: false,
            status: 'BLOCKED',
            reason: res.reason,
            statusCode: res.statusCode ?? null,
            retryAfterMs,
            market: target.market,
            asin: target.asin,
            targetUrl: target.targetUrl,
            providerId: provider.id,
            message: res.message,
            attempts,
          }
          return {
            content: [{ type: 'text', text: JSON.stringify(blocked, null, 2) }],
            structured: blocked,
          }
        }

        // Only continue to next candidate if provider wasn't configured or returned non-fatal miss
        if (selector !== 'auto' && candidates.length === 1) {
          const fail = {
            found: false,
            status: res.status,
            reason: res.reason ?? null,
            market: target.market,
            asin: target.asin,
            targetUrl: target.targetUrl,
            providerId: provider.id,
            message: res.message,
            attempts,
          }
          return {
            content: [{ type: 'text', text: JSON.stringify(fail, null, 2) }],
            structured: fail,
          }
        }
      }

      const failed = {
        found: false,
        status: 'COLLECTION_FAILED',
        market: target.market,
        asin: target.asin,
        targetUrl: target.targetUrl,
        attempts,
        availableProviders: providerRegistry.list(),
      }
      return {
        content: [{ type: 'text', text: JSON.stringify(failed, null, 2) }],
        structured: failed,
      }
    },
  })

  const plugin = defineAgnesPlugin({
    name: 'local-ecom-collector',
    apply(ctx) {
      if (ctx.skills && typeof ctx.skills.register === 'function') {
        const body = readFileSync(new URL('./skills/ecom-collector-ops/SKILL.md', import.meta.url), 'utf8')
        ctx.skills.register({
          name: 'ecom-collector-ops',
          description:
            'Pluggable e-commerce data collection SOP: read local cache first, fetch Amazon PDP via crawler/API providers, and handle CAPTCHA blocks cleanly.',
          body,
        })
      }
      ctx.tools.register(ecomSourceReadTool)
      ctx.tools.register(ecomSourceFetchTool)
    },
  })

  return {
    plugin,
    providerRegistry,
    parserRegistry,
    tools: { ecomSourceReadTool, ecomSourceFetchTool },
  }
}

export const defaultCollector = createCollectorPlugin()
export const main = defaultCollector.plugin
export const { ecomSourceReadTool, ecomSourceFetchTool } = defaultCollector.tools
