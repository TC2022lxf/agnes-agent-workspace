import { sellerspriteStubProvider, spApiStubProvider } from './api-stub.mjs'
import { amazonHtmlCrawlerProvider } from './crawler.mjs'
import { workspaceFixtureProvider } from './fixture.mjs'

export function createProviderRegistry(
  initialProviders = [spApiStubProvider, sellerspriteStubProvider, amazonHtmlCrawlerProvider, workspaceFixtureProvider],
) {
  const providers = new Map()

  function register(provider) {
    if (!provider?.id || typeof provider.collect !== 'function') {
      throw new Error('INVALID_PROVIDER: provider must define id and collect()')
    }
    providers.set(provider.id, provider)
    return provider
  }

  for (const p of initialProviders) register(p)

  function resolveCandidates(selector = 'auto', { ctx, platform = 'amazon', market = 'US' } = {}) {
    const all = [...providers.values()].filter((p) => p.supports({ platform, market }))
    if (selector === 'auto') {
      // Auto mode prefers available API providers first, then crawler (never silently falls back to fixture unless requested).
      return all
        .filter((p) => (p.kind === 'api' || p.kind === 'crawler') && p.isAvailable(ctx))
        .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0))
    }
    if (selector === 'api' || selector === 'crawler' || selector === 'fixture') {
      return all.filter((p) => p.kind === selector).sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0))
    }
    const exact = providers.get(selector)
    return exact ? [exact] : []
  }

  return {
    register,
    get(id) {
      return providers.get(id) ?? null
    },
    list() {
      return [...providers.values()]
        .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0))
        .map((p) => ({ id: p.id, kind: p.kind, priority: p.priority ?? 0 }))
    },
    resolveCandidates,
  }
}
