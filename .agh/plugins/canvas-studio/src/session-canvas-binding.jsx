import { homeNavigation } from '@agnes/web-client'
import React from 'react'
import { createTranslator } from './i18n.js'

export const LAST_CANVAS_KEY = 'canvas-studio:last-canvas'
const SESSION_BINDINGS_KEY = 'canvas-studio:session-bindings:v1'

export function readLastCanvasId() {
  try {
    return sessionStorage.getItem(LAST_CANVAS_KEY) || ''
  } catch {
    return ''
  }
}

export function writeLastCanvasId(canvasId) {
  try {
    if (canvasId) sessionStorage.setItem(LAST_CANVAS_KEY, canvasId)
  } catch {
    // sessionStorage can be unavailable in a private shell
  }
}

function readStoredBindings() {
  try {
    const raw = localStorage.getItem(SESSION_BINDINGS_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out = {}
    for (const [sid, val] of Object.entries(parsed)) {
      if (sid && val && typeof val === 'object' && typeof val.canvasId === 'string' && val.canvasId) {
        out[sid] = {
          canvasId: val.canvasId,
          title: typeof val.title === 'string' && val.title ? val.title : val.canvasId,
          updatedAt: typeof val.updatedAt === 'string' ? val.updatedAt : '',
        }
      }
    }
    return out
  } catch {
    return {}
  }
}

function writeStoredBindings(bySession) {
  try {
    localStorage.setItem(SESSION_BINDINGS_KEY, JSON.stringify(bySession))
  } catch {
    // localStorage can be unavailable in a private shell
  }
}

function buildSnapshot(bySession) {
  const byCanvas = {}
  for (const [sessionId, info] of Object.entries(bySession)) {
    if (!info?.canvasId) continue
    byCanvas[info.canvasId] = sessionId
  }
  return Object.freeze({
    bySession: Object.freeze({ ...bySession }),
    byCanvas: Object.freeze(byCanvas),
  })
}

let currentBindings = readStoredBindings()
let currentSnapshot = buildSnapshot(currentBindings)
const listeners = new Set()

function commitBindings(nextBySession) {
  currentBindings = nextBySession
  currentSnapshot = buildSnapshot(nextBySession)
  writeStoredBindings(nextBySession)
  for (const listener of [...listeners]) {
    try {
      listener()
    } catch {
      // keep subscriber fanout resilient
    }
  }
}

export function subscribeCanvasBindings(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function getCanvasBindingsSnapshot() {
  return currentSnapshot
}

export function getCanvasForSession(sessionId) {
  if (!sessionId) return null
  return currentSnapshot.bySession[sessionId] || null
}

export function getSessionForCanvas(canvasId) {
  if (!canvasId) return undefined
  return currentSnapshot.byCanvas[canvasId]
}

export function syncBindingsFromCanvases(canvases) {
  if (!Array.isArray(canvases)) return
  const next = {}
  for (const c of canvases) {
    if (!c || typeof c !== 'object') continue
    const canvasId = typeof c.canvasId === 'string' ? c.canvasId.trim() : ''
    const rawSid =
      typeof c.sessionId === 'string' && c.sessionId.trim()
        ? c.sessionId
        : typeof c.boundChatId === 'string'
          ? c.boundChatId
          : ''
    const sessionId = rawSid.trim()
    if (!canvasId || !sessionId) continue
    next[sessionId] = {
      canvasId,
      title: typeof c.title === 'string' && c.title.trim() ? c.title.trim() : canvasId,
      updatedAt: typeof c.updatedAt === 'string' ? c.updatedAt : '',
    }
  }
  commitBindings(next)
}

export function upsertCanvasBinding(canvas) {
  if (!canvas || typeof canvas !== 'object') return
  const canvasId = typeof canvas.canvasId === 'string' ? canvas.canvasId.trim() : ''
  const rawSid =
    typeof canvas.sessionId === 'string' && canvas.sessionId.trim()
      ? canvas.sessionId
      : typeof canvas.boundChatId === 'string'
        ? canvas.boundChatId
        : ''
  const sessionId = rawSid.trim()
  if (!canvasId || !sessionId) return
  const next = {}
  for (const [sid, info] of Object.entries(currentBindings)) {
    if (info?.canvasId !== canvasId && sid !== sessionId) {
      next[sid] = info
    }
  }
  next[sessionId] = {
    canvasId,
    title: typeof canvas.title === 'string' && canvas.title.trim() ? canvas.title.trim() : canvasId,
    updatedAt: typeof canvas.updatedAt === 'string' ? canvas.updatedAt : new Date().toISOString(),
  }
  commitBindings(next)
}

export function removeCanvasBinding(canvasId) {
  if (!canvasId) return
  const next = {}
  let changed = false
  for (const [sid, info] of Object.entries(currentBindings)) {
    if (info?.canvasId === canvasId) {
      changed = true
      continue
    }
    next[sid] = info
  }
  if (changed) commitBindings(next)
}

export function createSessionCanvasReturnAction({ agnes, session, localeService }) {
  return function SessionCanvasReturnAction(props) {
    const bindings = React.useSyncExternalStore(
      subscribeCanvasBindings,
      getCanvasBindingsSnapshot,
      getCanvasBindingsSnapshot,
    )
    const [, setTick] = React.useState(0)

    React.useEffect(() => {
      const bump = () => setTick((v) => v + 1)
      const unsubs = []
      if (typeof session?.readiness?.subscribe === 'function') {
        unsubs.push(session.readiness.subscribe(bump))
      }
      if (typeof session?.subscribe === 'function') {
        unsubs.push(session.subscribe(bump))
      }
      if (typeof localeService?.subscribe === 'function') {
        unsubs.push(localeService.subscribe(bump))
      }
      return () => {
        for (const off of unsubs) off?.()
      }
    }, [])

    const t = React.useMemo(() => createTranslator(localeService), [])
    const readiness = session?.readiness?.getSnapshot?.()
    const activeSessionId =
      props?.owner?.sessionId || readiness?.sessionId || session?.sessionId || ''
    const isReady = readiness
      ? readiness.status === 'ready' && Boolean(activeSessionId)
      : Boolean(activeSessionId)

    const syncedRef = React.useRef('')
    React.useEffect(() => {
      if (!isReady || !activeSessionId) return
      if (syncedRef.current === activeSessionId) return
      syncedRef.current = activeSessionId
      if (typeof agnes?.services?.call !== 'function') return
      let cancelled = false
      void agnes.services
        .call('canvas.list', {})
        .then((res) => {
          if (!cancelled && Array.isArray(res?.canvases)) {
            syncBindingsFromCanvases(res.canvases)
          }
        })
        .catch(() => {
          // Allow later retry if services were still warming up
          if (!cancelled) syncedRef.current = ''
        })
      return () => {
        cancelled = true
      }
    }, [activeSessionId, isReady])

    const bound = activeSessionId ? bindings.bySession[activeSessionId] : null
    if (!bound) return null

    return (
      <div className="cs-session-canvas-anchor">
        <button
          type="button"
          className="cs-island cs-session-canvas-btn"
          data-testid="conversation-open-canvas-btn"
          title={bound.title}
          onClick={() => {
            writeLastCanvasId(bound.canvasId)
            homeNavigation?.open?.('canvas-studio', { canvasId: bound.canvasId })
          }}
        >
          <span aria-hidden="true">❖</span>
          <span>{t('canvas.studio.returnToCanvas')}</span>
          {bound.title ? (
            <span className="cs-session-canvas-btn__title">· {bound.title}</span>
          ) : null}
        </button>
      </div>
    )
  }
}
