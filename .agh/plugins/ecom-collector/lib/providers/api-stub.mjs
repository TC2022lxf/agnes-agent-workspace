export function createApiStubProvider({ id, displayName, priority = 200, guidance }) {
  return Object.freeze({
    id,
    kind: 'api',
    displayName,
    priority,
    supports({ platform = 'amazon' }) {
      return platform === 'amazon'
    },
    isAvailable() {
      return false
    },
    async collect() {
      return {
        ok: false,
        status: 'PROVIDER_NOT_CONFIGURED',
        reason: 'API_PROVIDER_NOT_CONFIGURED',
        providerId: id,
        message:
          guidance ??
          `${displayName} (${id}) is not configured yet. Plug in an adapter via registerProvider() when API credentials are ready.`,
      }
    },
  })
}

export const spApiStubProvider = createApiStubProvider({
  id: 'sp-api',
  displayName: 'Amazon Selling Partner API (SP-API)',
  priority: 300,
  guidance:
    'SP-API adapter is not configured yet. Register a live SP-API provider with LWA/IAM credentials to upgrade from crawler to official API.',
})

export const sellerspriteStubProvider = createApiStubProvider({
  id: 'sellersprite',
  displayName: 'Sellersprite Data API',
  priority: 250,
  guidance:
    'Sellersprite API adapter is not configured yet. Register a Sellersprite provider with API key to enable API-backed collection.',
})
