const decoder = new TextDecoder()

export const CACHE_ROOT = 'ecom/data/asin-cache'
export const FIXTURE_ROOT = 'ecom/fixtures/asins'
export const DEFAULT_CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000

export function cachePathFor(market, asin) {
  return `${CACHE_ROOT}/${String(market).toUpperCase()}/${String(asin).toUpperCase()}.json`
}

export function fixturePathFor(asin) {
  return `${FIXTURE_ROOT}/${String(asin).toUpperCase()}.json`
}

async function readJsonSafe(fs, relPath) {
  try {
    const bytes = await fs.read(relPath)
    const parsed = JSON.parse(decoder.decode(bytes))
    return { ok: true, data: parsed }
  } catch (err) {
    if (err instanceof SyntaxError) {
      return { ok: false, corrupt: true, error: err.message }
    }
    return { ok: false, corrupt: false }
  }
}

export async function readCachedAsin(fs, market, asin, maxAgeMs = DEFAULT_CACHE_MAX_AGE_MS) {
  const path = cachePathFor(market, asin)
  const res = await readJsonSafe(fs, path)
  if (!res.ok || !res.data || typeof res.data !== 'object') {
    return { found: false, fresh: false, path, record: null }
  }
  const capturedMs = res.data.capturedAt ? Date.parse(res.data.capturedAt) : NaN
  const ageMs = Number.isFinite(capturedMs) ? Math.max(0, Date.now() - capturedMs) : null
  const fresh = ageMs !== null && ageMs <= maxAgeMs
  return { found: true, fresh, ageMs, path, record: res.data }
}

export async function writeCachedAsin(fs, market, asin, record) {
  const path = cachePathFor(market, asin)
  await fs.write(path, `${JSON.stringify(record, null, 2)}\n`)
  return path
}

export async function readFixtureAsin(fs, asin) {
  const path = fixturePathFor(asin)
  const res = await readJsonSafe(fs, path)
  if (!res.ok || !res.data || typeof res.data !== 'object') {
    return { found: false, path, data: null }
  }
  return { found: true, path, data: res.data }
}
