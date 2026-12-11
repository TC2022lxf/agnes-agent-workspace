import { defineAgnesPlugin, defineTool, readOnlyTool, toolError } from '@agnes/plugin-runtime'
import { Type } from '@sinclair/typebox'
import {
  ASIN_REGEX,
  computeMissingFields,
  computeTextSimilarity,
  extractAsin,
  extractProductFacts,
  listWorkspaceFixtures,
  loadFixtureAsin,
} from './lib/providers.mjs'

const collectParams = Type.Object(
  {
    asin: Type.Optional(
      Type.String({
        minLength: 1,
        maxLength: 32,
        description: 'Amazon 10-character ASIN (e.g. B0G357C349).',
      }),
    ),
    url: Type.Optional(
      Type.String({
        minLength: 1,
        maxLength: 1024,
        description: 'Amazon product page URL containing /dp/<ASIN>.',
      }),
    ),
    keywords: Type.Optional(
      Type.String({
        minLength: 1,
        maxLength: 500,
        description: 'Optional product keywords when no ASIN is provided.',
      }),
    ),
    market: Type.Optional(
      Type.Union([Type.Literal('US')], {
        description: 'Target marketplace (MVP supports US).',
      }),
    ),
    extractBlankFactsOnly: Type.Optional(
      Type.Boolean({
        description:
          'When true, strips competitor brand, title, and marketing copy and returns neutral rawProductFacts for 0->1 blank ASIN generation.',
      }),
    ),
    provider: Type.Optional(
      Type.Union([Type.Literal('auto'), Type.Literal('fixture'), Type.Literal('manual')]),
    ),
    manualData: Type.Optional(
      Type.Object(
        {
          title: Type.Optional(Type.String()),
          brand: Type.Optional(Type.String()),
          categoryBreadcrumb: Type.Optional(Type.String()),
          price: Type.Optional(Type.String()),
          bullets: Type.Optional(Type.Array(Type.String(), { maxItems: 10 })),
          description: Type.Optional(Type.String()),
          searchTerms: Type.Optional(Type.String()),
          technicalSpecs: Type.Optional(Type.Object({}, { additionalProperties: true })),
        },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false },
)

const similarParams = Type.Object(
  {
    title: Type.String({
      minLength: 3,
      maxLength: 500,
      description: 'Target product title used to search similar Amazon ASINs.',
    }),
    keywords: Type.Optional(Type.Array(Type.String(), { maxItems: 30 })),
    bullets: Type.Optional(Type.Array(Type.String(), { maxItems: 10 })),
    excludeAsin: Type.Optional(Type.String({ minLength: 10, maxLength: 10 })),
    market: Type.Optional(Type.Union([Type.Literal('US')])),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 10 })),
    externalCandidates: Type.Optional(
      Type.Array(
        Type.Object(
          {
            asin: Type.String({ minLength: 10, maxLength: 10 }),
            title: Type.String({ minLength: 1, maxLength: 500 }),
            brand: Type.Optional(Type.String()),
            bullets: Type.Optional(Type.Array(Type.String(), { maxItems: 10 })),
            url: Type.Optional(Type.String()),
            source: Type.Optional(Type.String()),
          },
          { additionalProperties: false },
        ),
        { maxItems: 20 },
      ),
    ),
  },
  { additionalProperties: false },
)

export const ecomAsinCollectTool = defineTool({
  name: 'ecom_asin_collect',
  description:
    'Collect Amazon US product context by ASIN, URL, keywords, or manual input. Supports extractBlankFactsOnly to strip competitor branding for 0->1 blank-ASIN creation.',
  parameters: collectParams,
  meta: {
    ...readOnlyTool,
    discoveryGroup: 'ecom-intel',
  },
  async execute(args, ctx) {
    ctx.signal.throwIfAborted()
    const market = args.market ?? 'US'
    const provider = args.provider ?? 'auto'
    const resolvedAsin = args.asin ? extractAsin(args.asin) : args.url ? extractAsin(args.url) : undefined

    if (args.asin && !resolvedAsin) {
      return toolError(
        `INVALID_ASIN: "${args.asin}" is not a valid 10-character alphanumeric Amazon ASIN.`,
      )
    }
    if (args.url && !resolvedAsin) {
      return toolError(
        `INVALID_AMAZON_URL: could not extract a valid 10-character ASIN from URL "${args.url}".`,
      )
    }
    if (!resolvedAsin && !args.keywords && !args.manualData) {
      return toolError(
        'MISSING_COLLECT_INPUT: provide at least one of asin, url, keywords, or manualData.',
      )
    }

    if (provider === 'manual' && args.manualData) {
      const product = {
        asin: resolvedAsin ?? null,
        market,
        brand: args.manualData.brand ?? null,
        categoryBreadcrumb: args.manualData.categoryBreadcrumb ?? null,
        price: args.manualData.price ?? null,
        title: args.manualData.title ?? null,
        bullets: args.manualData.bullets ?? [],
        description: args.manualData.description ?? null,
        searchTerms: args.manualData.searchTerms ?? null,
        technicalSpecs: args.manualData.technicalSpecs ?? {},
        images: [],
      }
      const rawProductFacts = extractProductFacts(product)
      const result = {
        found: true,
        market,
        source: 'manual-input',
        dataOrigin: 'user-supplied',
        asin: resolvedAsin ?? null,
        extractBlankFactsOnly: Boolean(args.extractBlankFactsOnly),
        product: args.extractBlankFactsOnly ? null : product,
        rawProductFacts,
        missingFields: computeMissingFields(product),
        providerSeams: {
          active: 'manual-input',
          supportedFutureProviders: ['sellersprite', 'sp-api', 'superbrowser'],
        },
      }
      return {
        content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        structured: result,
      }
    }

    if (resolvedAsin) {
      const fixture = await loadFixtureAsin(ctx.fs, resolvedAsin)
      ctx.signal.throwIfAborted()
      if (fixture.found && fixture.data) {
        const rawProductFacts = extractProductFacts(fixture.data)
        const payload = {
          found: true,
          market,
          source: 'workspace-fixture',
          fixturePath: fixture.path,
          dataOrigin: fixture.data.dataOrigin ?? 'workspace-fixture',
          asin: resolvedAsin,
          extractBlankFactsOnly: Boolean(args.extractBlankFactsOnly),
          product: args.extractBlankFactsOnly ? null : fixture.data,
          rawProductFacts,
          missingFields: args.extractBlankFactsOnly ? [] : computeMissingFields(fixture.data),
          providerSeams: {
            active: 'workspace-fixture',
            supportedFutureProviders: ['sellersprite', 'sp-api', 'superbrowser'],
          },
        }
        return {
          content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
          structured: payload,
        }
      }
    }

    // Not found in local fixtures: return clean structured miss + browser/search guidance (never fake data).
    const miss = {
      found: false,
      market,
      source: 'none',
      dataOrigin: 'unavailable',
      asin: resolvedAsin ?? null,
      keywords: args.keywords ?? null,
      extractBlankFactsOnly: Boolean(args.extractBlankFactsOnly),
      product: null,
      rawProductFacts: null,
      missingFields: ['title', 'bullets', 'description', 'searchTerms', 'images'],
      browserFallbackHint: resolvedAsin
        ? {
            recommendedUrl: `https://www.amazon.com/dp/${resolvedAsin}`,
            guidance:
              'ASIN not in ecom/fixtures/asins/. Use @agnes/browser or web_search/web_fetch to inspect public product facts, or pass manualData.',
          }
        : {
            guidance:
              'No ASIN provided; use web_search or @agnes/browser to research category keywords, or proceed with user/inferred product facts.',
          },
      providerSeams: {
        active: 'workspace-fixture',
        supportedFutureProviders: ['sellersprite', 'sp-api', 'superbrowser'],
      },
    }
    return {
      content: [{ type: 'text', text: JSON.stringify(miss, null, 2) }],
      structured: miss,
    }
  },
})

export const ecomSimilarSearchTool = defineTool({
  name: 'ecom_similar_search',
  description:
    'Search similar Amazon US ASIN candidates from workspace fixtures and optional external web/browser results, returning ranked similarity overlap scores and evidence URLs.',
  parameters: similarParams,
  meta: {
    ...readOnlyTool,
    discoveryGroup: 'ecom-intel',
  },
  async execute(args, ctx) {
    ctx.signal.throwIfAborted()
    const market = args.market ?? 'US'
    const limit = args.limit ?? 5
    const excludeAsin = args.excludeAsin?.toUpperCase()
    if (excludeAsin && !ASIN_REGEX.test(excludeAsin)) {
      return toolError(`INVALID_ASIN: excludeAsin "${args.excludeAsin}" must be a 10-character ASIN.`)
    }

    const fixtures = await listWorkspaceFixtures(ctx.fs)
    ctx.signal.throwIfAborted()

    const queryText = [args.title, ...(args.keywords ?? [])].join(' ')
    const bulletText = (args.bullets ?? []).join(' ')
    const candidates = []

    for (const item of fixtures) {
      const asin = String(item.data.asin).toUpperCase()
      if (excludeAsin && asin === excludeAsin) continue
      const titleScore = computeTextSimilarity(queryText, item.data.title ?? '')
      const bulletScore = bulletText
        ? computeTextSimilarity(bulletText, (item.data.bullets ?? []).join(' '))
        : 0
      const combinedScore = Number(
        (bulletText ? titleScore * 0.6 + bulletScore * 0.4 : titleScore).toFixed(4),
      )
      candidates.push({
        asin,
        market: item.data.market ?? market,
        brand: item.data.brand ?? null,
        title: item.data.title ?? '',
        bullets: item.data.bullets ?? [],
        url: `https://www.amazon.com/dp/${asin}`,
        source: 'workspace-fixture',
        dataOrigin: item.data.dataOrigin ?? 'workspace-fixture',
        titleOverlap: titleScore,
        bulletOverlap: bulletScore,
        combinedScore,
      })
    }

    for (const ext of args.externalCandidates ?? []) {
      const asin = ext.asin.toUpperCase()
      if (excludeAsin && asin === excludeAsin) continue
      const titleScore = computeTextSimilarity(queryText, ext.title)
      const bulletScore =
        bulletText && ext.bullets?.length
          ? computeTextSimilarity(bulletText, ext.bullets.join(' '))
          : 0
      const combinedScore = Number(
        (bulletText && ext.bullets?.length ? titleScore * 0.6 + bulletScore * 0.4 : titleScore).toFixed(4),
      )
      candidates.push({
        asin,
        market,
        brand: ext.brand ?? null,
        title: ext.title,
        bullets: ext.bullets ?? [],
        url: ext.url ?? `https://www.amazon.com/dp/${asin}`,
        source: ext.source ?? 'external-web-browser',
        dataOrigin: 'external-supplied',
        titleOverlap: titleScore,
        bulletOverlap: bulletScore,
        combinedScore,
      })
    }

    candidates.sort((a, b) => b.combinedScore - a.combinedScore)
    const ranked = candidates.slice(0, limit)
    const result = {
      market,
      queryTitle: args.title,
      totalScanned: candidates.length,
      candidates: ranked,
      webSearchFallbackRecommended: ranked.length === 0,
    }
    return {
      content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      structured: result,
    }
  },
})

export const main = defineAgnesPlugin({
  name: 'local-ecom-intel',
  apply(ctx) {
    ctx.tools.register(ecomAsinCollectTool)
    ctx.tools.register(ecomSimilarSearchTool)
  },
})
