import { randomUUID } from 'node:crypto'

const PREFERRED_SIDE_MODEL_PATTERNS = [
  /deepseek-v4\.1-flash/i,
  /agnes-3\.0-flash/i,
  /gpt-4o-mini/i,
  /claude-haiku/i,
  /gemini-2\.5-flash/i,
]

export async function selectSideModelTarget(ctx, requireImageInput = false) {
  const sideModels = ctx.self?.sideModels
  if (!sideModels || typeof sideModels.list !== 'function') return null
  const list = await sideModels.list()
  if (!Array.isArray(list) || list.length === 0) return null
  const pickPreferred = (candidates) => {
    for (const pattern of PREFERRED_SIDE_MODEL_PATTERNS) {
      const hit = candidates.find((m) => m?.route && m?.model && pattern.test(m.model))
      if (hit) return { route: hit.route, model: hit.model }
    }
    const first = candidates.find((m) => m?.route && m?.model)
    return first ? { route: first.route, model: first.model } : null
  }
  if (requireImageInput) {
    const visionCandidates = list.filter(
      (m) => Array.isArray(m?.input) && m.input.includes('image') && m.route && m.model,
    )
    return pickPreferred(visionCandidates)
  }
  return pickPreferred(list)
}

/**
 * Execute an isolated single-turn sideCall audit.
 * - Zero main conversation history is ever passed.
 * - Respects ctx.signal and deadlineMs.
 * - Explicitly distinguishes `side_call`, `fallback`, `timeout`, `cancelled`, and `error`.
 */
export async function runIsolatedSideCall(ctx, options) {
  const { label, system, userContent, deadlineMs = 20_000, requireImageInput = false } = options
  ctx.signal?.throwIfAborted()

  const sideCall = ctx.sideCall
  if (!sideCall || typeof sideCall.prepare !== 'function' || typeof sideCall.invoke !== 'function') {
    return {
      mode: 'fallback',
      ok: false,
      reason: 'sideCall port unavailable in current execution context',
      json: null,
    }
  }

  const target = options.target ?? (await selectSideModelTarget(ctx, requireImageInput))
  if (!target) {
    return {
      mode: 'fallback',
      ok: false,
      reason: requireImageInput
        ? 'No vision-capable side model configured in sideModels catalog'
        : 'No side model configured in sideModels catalog',
      json: null,
    }
  }

  const boundedDeadline = Math.max(100, Math.min(120_000, deadlineMs))
  const invocationId = `ecom-${label.replace(/[^A-Za-z0-9._:-]/g, '-')}-${randomUUID().slice(0, 12)}`

  try {
    const prepared = await sideCall.prepare({
      label,
      target,
      deadlineMs: boundedDeadline,
      system,
      messages: [
        {
          role: 'user',
          content: userContent,
        },
      ],
      output: 'json',
      invocationId,
    })
    ctx.signal?.throwIfAborted()
    const res = await sideCall.invoke(prepared, ctx.signal)
    if (res.status === 'ok') {
      return {
        mode: 'side_call',
        ok: true,
        invocationId: res.invocationId,
        json: res.json ?? null,
        text: res.text,
      }
    }
    if (res.status === 'failed' && res.reason === 'deadline') {
      return {
        mode: 'timeout',
        ok: false,
        invocationId: res.invocationId,
        reason: `sideCall timed out after ${boundedDeadline}ms`,
        json: null,
      }
    }
    if (res.status === 'failed' && res.reason === 'cancelled') {
      return {
        mode: 'cancelled',
        ok: false,
        invocationId: res.invocationId,
        reason: 'sideCall cancelled',
        json: null,
      }
    }
    return {
      mode: 'error',
      ok: false,
      invocationId: res.invocationId,
      reason: `sideCall ${res.status}: ${res.reason ?? 'unknown'}`,
      json: null,
    }
  } catch (err) {
    if (ctx.signal?.aborted || err?.name === 'AbortError') {
      throw err
    }
    return {
      mode: 'error',
      ok: false,
      reason: String(err?.message ?? err),
      json: null,
    }
  }
}
