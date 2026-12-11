import { readFixtureAsin } from '../cache.mjs'
import { computeMissingFields, extractProductFacts } from '../parsers/amazon-pdp.mjs'

export const workspaceFixtureProvider = Object.freeze({
  id: 'workspace-fixture',
  kind: 'fixture',
  priority: 10,
  supports({ platform = 'amazon' }) {
    return platform === 'amazon'
  },
  isAvailable(ctx) {
    return typeof ctx?.fs?.read === 'function'
  },
  async collect(req, runtime) {
    const { ctx } = runtime
    const fixture = await readFixtureAsin(ctx.fs, req.asin)
    if (!fixture.found || !fixture.data) {
      return {
        ok: false,
        status: 'NOT_FOUND',
        reason: 'FIXTURE_NOT_FOUND',
        providerId: 'workspace-fixture',
        message: `No fixture found at ${fixture.path}`,
      }
    }

    const product = {
      ...fixture.data,
      rawProductFacts: fixture.data.rawProductFacts ?? extractProductFacts(fixture.data),
    }

    return {
      ok: true,
      status: 'OK',
      providerId: 'workspace-fixture',
      kind: 'fixture',
      dataOrigin: fixture.data.dataOrigin ?? 'workspace-fixture',
      fixturePath: fixture.path,
      product,
      missingFields: computeMissingFields(product),
      provenance: {
        providerId: 'workspace-fixture',
        kind: 'fixture',
        parserId: 'fixture@1',
        fixturePath: fixture.path,
        fetchedAt: fixture.data.capturedAt ?? null,
      },
    }
  },
})
