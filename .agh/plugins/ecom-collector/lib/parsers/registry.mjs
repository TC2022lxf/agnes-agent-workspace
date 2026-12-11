import { amazonPdpParser } from './amazon-pdp.mjs'

export function createParserRegistry(initialParsers = [amazonPdpParser]) {
  const byId = new Map()
  const byRoute = new Map()

  function register(parser) {
    if (!parser?.id || typeof parser.parse !== 'function') {
      throw new Error('INVALID_PARSER: parser must define id and parse()')
    }
    byId.set(parser.id, parser)
    if (parser.platform && parser.pageType) {
      byRoute.set(`${parser.platform}:${parser.pageType}`, parser)
    }
    return parser
  }

  for (const p of initialParsers) register(p)

  return {
    register,
    get(id) {
      return byId.get(id) ?? null
    },
    resolve(platform, pageType = 'pdp') {
      return byRoute.get(`${platform}:${pageType}`) ?? null
    },
    list() {
      return [...byId.values()].map((p) => ({
        id: p.id,
        platform: p.platform,
        pageType: p.pageType,
      }))
    },
  }
}
