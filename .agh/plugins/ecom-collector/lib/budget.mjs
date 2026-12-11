export const DEFAULT_POLICY = Object.freeze({
  dailyQuota: 200,
  baseBackoffMs: 5 * 60 * 1000,
  maxBackoffMs: 60 * 60 * 1000,
})

export function createMemoryStoreFallback() {
  const map = new Map()
  return {
    get(key) {
      return map.get(key)
    },
    set(key, value) {
      map.set(key, value)
    },
    delete(key) {
      map.delete(key)
    },
  }
}

function todayKey() {
  return new Date().toISOString().slice(0, 10)
}

export function checkHostBudget(store, host, policy = DEFAULT_POLICY) {
  if (!store) return { allowed: true }
  const now = Date.now()
  const circuit = store.get(`collector:circuit:${host}`)
  if (circuit && typeof circuit === 'object' && typeof circuit.blockedUntil === 'number') {
    if (circuit.blockedUntil > now) {
      return {
        allowed: false,
        reason: 'CIRCUIT_OPEN',
        retryAfterMs: circuit.blockedUntil - now,
        failures: circuit.failures ?? 1,
      }
    }
  }

  const quota = store.get(`collector:quota:${todayKey()}`)
  const count = quota && typeof quota === 'object' ? Number(quota.count ?? 0) : 0
  if (count >= policy.dailyQuota) {
    return {
      allowed: false,
      reason: 'DAILY_QUOTA_EXCEEDED',
      retryAfterMs: 60 * 60 * 1000,
      count,
      dailyQuota: policy.dailyQuota,
    }
  }

  return { allowed: true }
}

export function recordHostBlocked(store, host, reason, policy = DEFAULT_POLICY) {
  if (!store) return policy.baseBackoffMs
  const prev = store.get(`collector:circuit:${host}`)
  const failures = (prev && typeof prev === 'object' ? Number(prev.failures ?? 0) : 0) + 1
  const backoffMs = Math.min(policy.maxBackoffMs, policy.baseBackoffMs * 2 ** (failures - 1))
  store.set(`collector:circuit:${host}`, {
    failures,
    reason,
    blockedAt: Date.now(),
    blockedUntil: Date.now() + backoffMs,
  })
  return backoffMs
}

export function recordHostSuccess(store, host) {
  if (!store) return
  store.delete(`collector:circuit:${host}`)
  const key = `collector:quota:${todayKey()}`
  const prev = store.get(key)
  const count = (prev && typeof prev === 'object' ? Number(prev.count ?? 0) : 0) + 1
  store.set(key, { count, updatedAt: Date.now() })
}
