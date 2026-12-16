import { homeNavigation } from '@agnes/web-client'
import { openListingView } from './listing-link.js'
import {
  addEdge,
  Background,
  BackgroundVariant,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  SelectionMode,
  useEdgesState,
  useNodesState,
  useReactFlow,
  useViewport,
} from '@xyflow/react'
import React from 'react'
import {
  createCompressedThumbnail,
  downloadOriginalAsset,
  fetchOriginalAsset,
  fetchPreviewAsset,
  formatByteSize,
  runWithThumbnailLimit,
} from './asset-cache.js'
import { createTranslator } from './i18n.js'
import { CANVAS_NODE_TYPES } from './nodes.jsx'
import {
  getCanvasForSession,
  readLastCanvasId,
  syncBindingsFromCanvases,
  upsertCanvasBinding,
  writeLastCanvasId,
} from './session-canvas-binding.jsx'

const CONSUMED_REMIX_HANDOFFS = new Set()
const INFLIGHT_REMIX_HANDOFFS = new Set()

function makeOperationId(prefix = 'canvas') {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID()}`
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

function toFlowNodes(items, helpers) {
  const ordered = [...(items || [])].sort((a, b) => {
    if (a.kind === 'group' && b.kind !== 'group') return -1
    if (a.kind !== 'group' && b.kind === 'group') return 1
    return 0
  })

  return ordered.map((item) => {
    const thumb = item.path ? helpers.thumbPreviews[item.path] : undefined
    return {
      id: item.id,
      type: item.kind,
      position: { x: Number(item.x) || 0, y: Number(item.y) || 0 },
      style: { width: Number(item.width) || 320, height: Number(item.height) || 320 },
      ...(item.parentId ? { parentId: item.parentId, extent: 'parent' } : {}),
      ...(item.hidden ? { hidden: true } : {}),
      zIndex: item.kind === 'group' ? 0 : 10,
      data: {
        ...item,
        thumbSrc: thumb?.thumbSrc,
        naturalWidth: thumb?.width,
        naturalHeight: thumb?.height,
        imageMeta: item.path ? helpers.imageMeta[item.path] : undefined,
        // Listing previews have no browser tab inside the canvas. Omit their empty favicon
        // so the embedded document does not request a URL blocked by the host's image CSP.
        htmlDoc: item.path
          ? helpers.htmlPreviews[item.path]?.replace('<link rel="icon" href="data:," />', '')
          : undefined,
        showLineage: helpers.showLineage,
        t: helpers.t,
        onDelete: helpers.onDelete,
        onExpand: helpers.onExpand,
        onOpenListing: helpers.onOpenListing,
        onDownload: helpers.onDownload,
        onUpdateNote: helpers.onUpdateNote,
      },
    }
  })
}

function toFlowEdges(edges, showLineage) {
  return (edges || []).map((e) => ({
    id: e.id || `edge:${e.source}->${e.target}`,
    source: e.source,
    target: e.target,
    label: showLineage ? e.label : undefined,
    animated: showLineage,
    hidden: !showLineage,
    style: {
      stroke: 'var(--agnes-brand-primary, #4f5bd5)',
      strokeWidth: 1.75,
      strokeDasharray: '5 4',
    },
  }))
}

function fromFlowNodes(nodes) {
  return nodes.map((n) => {
    const w = Number(n.measured?.width ?? n.width ?? n.style?.width) || 320
    const h = Number(n.measured?.height ?? n.height ?? n.style?.height) || 320
    const d = n.data || {}
    return {
      id: n.id,
      kind: n.type || d.kind || 'note',
      title: d.title || 'Artboard',
      x: Math.round((n.position?.x || 0) * 100) / 100,
      y: Math.round((n.position?.y || 0) * 100) / 100,
      width: Math.round(w),
      height: Math.round(h),
      ...(n.parentId ? { parentId: n.parentId } : {}),
      ...(n.hidden ? { hidden: true } : {}),
      ...(d.path ? { path: d.path } : {}),
      ...(typeof d.content === 'string' ? { content: d.content } : {}),
      ...(d.badge ? { badge: d.badge } : {}),
      ...(d.prompt ? { prompt: d.prompt } : {}),
      ...(d.color ? { color: d.color } : {}),
      ...(Array.isArray(d.sourceIds) && d.sourceIds.length > 0 ? { sourceIds: d.sourceIds } : {}),
    }
  })
}

/** Long tool runs collapse to one card so they cannot crowd out the conversation itself. */
const MAX_VISIBLE_TURNS = 6
const MAX_VISIBLE_ITEMS = 40

function collapseToolRuns(items) {
  const out = []
  let run = []
  const flush = () => {
    if (run.length === 0) return
    if (run.length <= 2) {
      out.push(...run)
    } else {
      out.push({
        id: `tools-${run[0].id}`,
        role: 'tool',
        name: run[0].name,
        title: run[0].title,
        count: run.length,
      })
    }
    run = []
  }
  for (const item of items) {
    if (item.role === 'tool') run.push(item)
    else {
      flush()
      out.push(item)
    }
  }
  flush()
  return out
}

function extractTimelineMessages(timeline) {
  if (!timeline || !Array.isArray(timeline.nodes)) return []
  const items = []
  for (const node of timeline.nodes) {
    if (!node || typeof node !== 'object') continue
    if (node.kind === 'user') {
      // Context/section nodes are projected as user turns; they are not what the person typed.
      if (node.origin === 'system') continue
      const text = (Array.isArray(node.content) ? node.content : [])
        .filter((b) => b?.type === 'text' && b.text)
        .map((b) => b.text)
        .join('\n')
      if (text) {
        items.push({ id: node.id, role: 'user', text })
      }
    } else if (node.kind === 'assistant' && node.text) {
      items.push({
        id: node.id,
        role: 'assistant',
        text: node.text,
        streaming: Boolean(node.streaming),
      })
    } else if (node.kind === 'tool' && node.name) {
      items.push({
        id: node.id,
        role: 'tool',
        name: node.name,
        title: node.presentation?.title || node.name,
      })
    }
  }
  const collapsed = collapseToolRuns(items)
  // Window by turns, not by raw node count: a fixed `slice(-24)` used to drop the only user
  // message when a turn carried many tool records.
  const userIndexes = collapsed.flatMap((item, index) => (item.role === 'user' ? [index] : []))
  if (userIndexes.length > MAX_VISIBLE_TURNS)
    return collapsed.slice(userIndexes[userIndexes.length - MAX_VISIBLE_TURNS])
  return collapsed.slice(-MAX_VISIBLE_ITEMS)
}

function describeServiceError(err, t) {
  const message = String(err?.message ?? '').trim()
  if (/requires an active session|session unavailable/i.test(message)) return t('canvas.studio.noSessionError')
  if (/requires a ready session/i.test(message)) return t('canvas.studio.sessionNotReady')
  if (/unavailable|UNAVAILABLE|50[234]/i.test(message)) return t('canvas.studio.serviceUnavailable')
  return message || t('canvas.studio.loadFailed')
}

function readFileAsBase64(file) {
  return new Promise((resolvePromise, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolvePromise(String(reader.result || ''))
    reader.onerror = () => reject(new Error(`Failed to read file: ${file.name}`))
    reader.readAsDataURL(file)
  })
}

function getSessionReadiness(session) {
  const snap = session?.readiness?.getSnapshot?.()
  if (snap && typeof snap === 'object') return snap
  if (session?.sessionId) {
    return { status: 'ready', sessionId: session.sessionId, epoch: 0 }
  }
  return { status: 'no-session', epoch: 0 }
}

function getReadySessionId(session) {
  const snap = getSessionReadiness(session)
  if (snap.status === 'ready') {
    return snap.sessionId || session?.sessionId || ''
  }
  return ''
}

const ZOOM_PRESETS = [2, 1.5, 1.25, 1, 0.75, 0.5, 0.25]

function FitAllIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 9V5a1 1 0 0 1 1-1h4" />
      <path d="M15 4h4a1 1 0 0 1 1 1v4" />
      <path d="M20 15v4a1 1 0 0 1-1 1h-4" />
      <path d="M9 20H5a1 1 0 0 1-1-1v-4" />
    </svg>
  )
}

function LayersIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 3L3 8l9 5 9-5-9-5z" />
      <path d="M3 12.5l9 5 9-5" />
      <path d="M3 17l9 5 9-5" />
    </svg>
  )
}

function EyeIcon({ hidden }) {
  if (hidden) {
    return (
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M17.94 17.94A10.94 10.94 0 0 1 12 20c-7 0-11-8-11-8a21.8 21.8 0 0 1 5.06-5.94" />
        <path d="M9.9 4.24A10.94 10.94 0 0 1 12 4c7 0 11 8 11 8a21.8 21.8 0 0 1-2.16 3.19" />
        <path d="M14.12 14.12a3 3 0 1 1-4.24-4.24" />
        <line x1="1" y1="1" x2="23" y2="23" />
      </svg>
    )
  }
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  )
}

function CanvasViewportPill({
  nodes,
  onSelectLayer,
  onToggleVisibility,
  onDuplicateLayer,
  onDeleteLayer,
  t,
}) {
  const { zoom } = useViewport()
  const rf = useReactFlow()
  const [zoomMenuOpen, setZoomMenuOpen] = React.useState(false)
  const [layersOpen, setLayersOpen] = React.useState(false)
  const wrapRef = React.useRef(null)

  React.useEffect(() => {
    if (!zoomMenuOpen && !layersOpen) return
    const onPointerDown = (e) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target)) {
        setZoomMenuOpen(false)
        setLayersOpen(false)
      }
    }
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        setZoomMenuOpen(false)
        setLayersOpen(false)
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [layersOpen, zoomMenuOpen])

  const pct = Math.round((Number.isFinite(zoom) ? zoom : 0.85) * 100)
  const reversedLayers = React.useMemo(() => [...(nodes || [])].reverse(), [nodes])
  const nodeById = React.useMemo(() => new Map((nodes || []).map((n) => [n.id, n])), [nodes])

  const focusNode = (node) => {
    if (!node || node.hidden) return
    let absX = Number(node.position?.x) || 0
    let absY = Number(node.position?.y) || 0
    if (node.parentId) {
      const parent = nodeById.get(node.parentId)
      if (parent) {
        absX += Number(parent.position?.x) || 0
        absY += Number(parent.position?.y) || 0
      }
    }
    const w = Number(node.measured?.width ?? node.width ?? node.style?.width) || 320
    const h = Number(node.measured?.height ?? node.height ?? node.style?.height) || 320
    rf.setCenter(absX + w / 2, absY + h / 2, { zoom: Math.max(zoom || 0.85, 0.65), duration: 220 })
  }

  const kindLabel = (type) => {
    if (type === 'image') return t('canvas.studio.layerKindImage')
    if (type === 'html') return t('canvas.studio.layerKindHtml')
    if (type === 'group') return t('canvas.studio.layerKindGroup')
    return t('canvas.studio.layerKindNote')
  }

  const kindIcon = (type) => {
    if (type === 'image') return '🖼'
    if (type === 'html') return '🌐'
    if (type === 'group') return '▢'
    return '📝'
  }

  return (
    <div ref={wrapRef} className="cs-island cs-pill-island cs-zoom-pill" data-testid="canvas-viewport-pill">
      <button
        type="button"
        className="cs-zoom-icon-btn"
        data-testid="canvas-zoom-in"
        title={t('canvas.studio.zoomIn')}
        disabled={zoom >= 2.49}
        onClick={() => rf.zoomIn({ duration: 160 })}
      >
        +
      </button>

      <div className="cs-zoom-wrap">
        <button
          type="button"
          className="cs-zoom-pct-btn"
          data-testid="canvas-zoom-pct"
          onClick={() => {
            setZoomMenuOpen((v) => !v)
            setLayersOpen(false)
          }}
        >
          {pct}%
        </button>
        {zoomMenuOpen ? (
          <div className="cs-island cs-zoom-menu" data-testid="canvas-zoom-menu">
            {ZOOM_PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                className={`cs-menu-item${Math.round(preset * 100) === pct ? ' is-active' : ''}`}
                onClick={() => {
                  rf.zoomTo(preset, { duration: 180 })
                  setZoomMenuOpen(false)
                }}
              >
                <span>{Math.round(preset * 100)}%</span>
                <span>{Math.round(preset * 100) === pct ? '✓' : ''}</span>
              </button>
            ))}
            <div className="cs-zoom-menu__divider" />
            <button
              type="button"
              className="cs-menu-item"
              onClick={() => {
                rf.fitView({ padding: 0.18, duration: 220, includeHiddenNodes: false })
                setZoomMenuOpen(false)
              }}
            >
              <span>{t('canvas.studio.fitAll')}</span>
            </button>
            <button
              type="button"
              className="cs-menu-item"
              onClick={() => {
                rf.zoomTo(1, { duration: 180 })
                setZoomMenuOpen(false)
              }}
            >
              <span>{t('canvas.studio.actualSize')}</span>
            </button>
          </div>
        ) : null}
      </div>

      <button
        type="button"
        className="cs-zoom-icon-btn"
        data-testid="canvas-zoom-out"
        title={t('canvas.studio.zoomOut')}
        disabled={zoom <= 0.16}
        onClick={() => rf.zoomOut({ duration: 160 })}
      >
        −
      </button>

      <span className="cs-zoom-divider" aria-hidden="true" />

      <button
        type="button"
        className="cs-zoom-icon-btn"
        data-testid="canvas-fit-all-btn"
        title={t('canvas.studio.fitAll')}
        aria-label={t('canvas.studio.fitAll')}
        onClick={() => rf.fitView({ padding: 0.18, duration: 220, includeHiddenNodes: false })}
      >
        <FitAllIcon />
      </button>

      <div className="cs-layers-wrap">
        <button
          type="button"
          className={`cs-zoom-icon-btn${layersOpen ? ' is-active' : ''}`}
          data-testid="canvas-layers-btn"
          title={t('canvas.studio.layers')}
          aria-label={t('canvas.studio.layers')}
          onClick={() => {
            setLayersOpen((v) => !v)
            setZoomMenuOpen(false)
          }}
        >
          <LayersIcon />
        </button>

        {layersOpen ? (
          <div className="cs-island cs-layers-popover" data-testid="canvas-layers-panel">
            <div className="cs-layers-header">
              <span>
                {t('canvas.studio.layers')} ({nodes.length})
              </span>
              <button
                type="button"
                className="cs-icon-btn"
                aria-label={t('canvas.studio.close')}
                onClick={() => setLayersOpen(false)}
              >
                ×
              </button>
            </div>
            <div className="cs-layers-list">
              {reversedLayers.length === 0 ? (
                <div className="cs-layers-empty">{t('canvas.studio.layersEmpty')}</div>
              ) : (
                reversedLayers.map((node) => {
                  const isHidden = Boolean(node.hidden)
                  return (
                    <div
                      key={node.id}
                      className={[
                        'cs-layer-row',
                        node.selected ? 'is-selected' : '',
                        isHidden ? 'is-hidden' : '',
                        node.parentId ? 'is-child' : '',
                      ]
                        .filter(Boolean)
                        .join(' ')}
                      data-testid={`canvas-layer-item-${node.id}`}
                      onClick={(e) => {
                        onSelectLayer(node.id, e.shiftKey)
                        if (!e.shiftKey) focusNode(node)
                      }}
                    >
                      <div className="cs-layer-thumb">
                        {node.type === 'image' && node.data?.thumbSrc ? (
                          <img src={node.data.thumbSrc} alt={node.data?.title || ''} />
                        ) : (
                          <span aria-hidden="true">{kindIcon(node.type)}</span>
                        )}
                      </div>
                      <div className="cs-layer-info">
                        <div className="cs-layer-name" title={node.data?.title || node.id}>
                          {node.data?.title || node.id}
                        </div>
                        <div className="cs-layer-meta">
                          <span>{kindLabel(node.type)}</span>
                          {isHidden ? <span>· {t('canvas.studio.layerHiddenBadge')}</span> : null}
                        </div>
                      </div>
                      <div className="cs-layer-actions" onClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          className="cs-icon-btn"
                          data-testid={`canvas-layer-visibility-${node.id}`}
                          title={isHidden ? t('canvas.studio.layerShow') : t('canvas.studio.layerHide')}
                          onClick={() => onToggleVisibility(node.id)}
                        >
                          <EyeIcon hidden={isHidden} />
                        </button>
                        <button
                          type="button"
                          className="cs-icon-btn"
                          data-testid={`canvas-layer-duplicate-${node.id}`}
                          title={t('canvas.studio.layerDuplicate')}
                          onClick={() => onDuplicateLayer(node.id)}
                        >
                          ⧉
                        </button>
                        <button
                          type="button"
                          className="cs-icon-btn cs-icon-btn--danger"
                          data-testid={`canvas-layer-delete-${node.id}`}
                          title={t('canvas.studio.deleteSelected')}
                          onClick={() => onDeleteLayer(node.id)}
                        >
                          ×
                        </button>
                      </div>
                    </div>
                  )
                })
              )}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  )
}

function CanvasStudioInner({
  agnes,
  profileServices,
  session,
  localeService,
  pageData,
  selection,
}) {
  const t = React.useMemo(() => createTranslator(localeService), [localeService])
  const rf = useReactFlow()
  const rfRef = React.useRef(rf)
  rfRef.current = rf

  const callService = React.useCallback(
    async (name, payload = {}, isEffect = false) => {
      if (isEffect && typeof agnes?.services?.effect === 'function') {
        return agnes.services.effect(name, payload, { operationId: makeOperationId(name) })
      }
      if (typeof agnes?.services?.call === 'function') {
        return agnes.services.call(name, payload)
      }
      if (typeof profileServices?.query === 'function') {
        return profileServices.query(name, payload)
      }
      throw new Error(`SERVICE_UNAVAILABLE: ${name}`)
    },
    [agnes, profileServices],
  )

  // A plugin restart or cold session transition answers the first call with an unavailable/not-ready
  // error. Ensure a ready session before executing, and retry across transient startup states.
  const ensureSessionRef = React.useRef(null)
  const callServiceWhenReady = React.useCallback(
    async (name, payload = {}, isEffect = false) => {
      let lastError
      for (let attempt = 0; attempt < 5; attempt += 1) {
        try {
          if (isEffect || !getReadySessionId(sessionRef.current)) {
            if (ensureSessionRef.current) await ensureSessionRef.current()
          }
          return await callService(name, payload, isEffect)
        } catch (err) {
          lastError = err
          const message = String(err?.message ?? '')
          const retryable =
            /unavailable|UNAVAILABLE|50[234]|不可用|未就绪|requires a ready session|requires an active session|session unavailable/i.test(
              message,
            )
          if (!retryable || attempt === 4) throw err
          await new Promise((resolve) => setTimeout(resolve, 350 * (attempt + 1)))
        }
      }
      throw lastError
    },
    [callService],
  )

  const [canvases, setCanvases] = React.useState([])
  const [assets, setAssets] = React.useState({ drafts: [], generatedImages: [] })
  const [activeCanvas, setActiveCanvas] = React.useState(null)
  const [imagePreviews, setImagePreviews] = React.useState({})
  const [imageMeta, setImageMeta] = React.useState({})
  const [thumbPreviews, setThumbPreviews] = React.useState({})
  const [htmlPreviews, setHtmlPreviews] = React.useState({})
  const [nodes, setNodes, onNodesChange] = useNodesState([])
  const [edges, setEdges, onEdgesChange] = useEdgesState([])

  const [toolMode, setToolMode] = React.useState('select')
  const [showLineage, setShowLineage] = React.useState(false)
  const [showMinimap, setShowMinimap] = React.useState(false)
  const [moreMenuOpen, setMoreMenuOpen] = React.useState(false)
  const [immersive, setImmersive] = React.useState(false)
  const [chatOpen, setChatOpen] = React.useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1060 : true,
  )
  const [inspectorDismissedId, setInspectorDismissedId] = React.useState(null)
  const [saveState, setSaveState] = React.useState('saved')
  const [errorMsg, setErrorMsg] = React.useState('')
  const [toastMsg, setToastMsg] = React.useState('')
  const [importModalOpen, setImportModalOpen] = React.useState(false)
  const [importTab, setImportTab] = React.useState('drafts')
  const [lightboxId, setLightboxId] = React.useState(null)
  const [lightboxOriginal, setLightboxOriginal] = React.useState(null)
  const [lightboxLoading, setLightboxLoading] = React.useState(false)
  const [promptText, setPromptText] = React.useState('')
  const [remixBanner, setRemixBanner] = React.useState(null)
  const [dropActive, setDropActive] = React.useState(false)
  const [chatMessages, setChatMessages] = React.useState([])
  const [sessionBusy, setSessionBusy] = React.useState(false)
  const [optimisticMsgs, setOptimisticMsgs] = React.useState([])
  // The canvas services need a ready session; wait for an in-flight one or prepare a new one.
  const [bootstrapState, setBootstrapState] = React.useState(() =>
    getReadySessionId(session) ? 'ready' : 'idle',
  )
  const [showAllCanvases, setShowAllCanvases] = React.useState(false)
  const [serviceErrorCode, setServiceErrorCode] = React.useState('')

  // Inspector local draft fields
  const [inspTitle, setInspTitle] = React.useState('')
  const [inspPrompt, setInspPrompt] = React.useState('')
  const [copiedPath, setCopiedPath] = React.useState(false)

  const fileInputRef = React.useRef(null)
  const chatScrollRef = React.useRef(null)
  const activeCanvasRef = React.useRef(null)
  const canvasesRef = React.useRef(canvases)
  const chatMessagesRef = React.useRef(chatMessages)
  const sessionTransitionRef = React.useRef(false)
  const saveTimerRef = React.useRef(null)
  const nodesRef = React.useRef(nodes)
  const edgesRef = React.useRef(edges)
  const thumbPreviewsRef = React.useRef(thumbPreviews)
  const imagePreviewsRef = React.useRef(imagePreviews)
  const imageMetaRef = React.useRef(imageMeta)
  const htmlPreviewsRef = React.useRef(htmlPreviews)
  const showLineageRef = React.useRef(showLineage)
  const hydratingPathsRef = React.useRef(new Set())
  const lastToolSeqRef = React.useRef(0)
  const [pendingRemix, setPendingRemix] = React.useState(null)

  activeCanvasRef.current = activeCanvas
  canvasesRef.current = canvases
  chatMessagesRef.current = chatMessages
  nodesRef.current = nodes
  edgesRef.current = edges
  thumbPreviewsRef.current = thumbPreviews
  imagePreviewsRef.current = imagePreviews
  imageMetaRef.current = imageMeta
  htmlPreviewsRef.current = htmlPreviews
  showLineageRef.current = showLineage

  const persistNow = React.useCallback(
    async (overrideNodes, overrideEdges) => {
      const current = activeCanvasRef.current
      if (!current) return
      setSaveState('saving')
      try {
        const itemsPayload = fromFlowNodes(overrideNodes ?? nodesRef.current)
        const edgesPayload = (overrideEdges ?? edgesRef.current).map((e) => ({
          id: e.id,
          source: e.source,
          target: e.target,
          ...(e.label ? { label: String(e.label) } : {}),
        }))
        const viewport = rfRef.current.getViewport()
        const res = await callServiceWhenReady(
          'canvas.save',
          {
            canvasId: current.canvasId,
            title: current.title,
            ...(current.sessionId ? { boundChatId: current.sessionId } : {}),
            viewport,
            items: itemsPayload,
            edges: edgesPayload,
          },
          true,
        )
        if (res?.canvas) {
          setActiveCanvas(res.canvas)
          writeLastCanvasId(res.canvas.canvasId)
          upsertCanvasBinding(res.canvas)
          setImagePreviews((prev) => ({ ...prev, ...(res.imagePreviews || {}) }))
          setImageMeta((prev) => ({ ...prev, ...(res.imageMeta || {}) }))
          setHtmlPreviews((prev) => ({ ...prev, ...(res.htmlPreviews || {}) }))
        }
        setSaveState('saved')
      } catch (err) {
        setSaveState('unsaved')
        setErrorMsg(describeServiceError(err, t))
      }
    },
    [callServiceWhenReady, t],
  )

  const scheduleSave = React.useCallback(() => {
    setSaveState('unsaved')
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
    saveTimerRef.current = setTimeout(() => {
      void persistNow()
    }, 450)
  }, [persistNow])

  const handleDeleteNode = React.useCallback(
    (nodeId) => {
      const nextNodes = nodesRef.current.filter((n) => n.id !== nodeId && n.parentId !== nodeId)
      const nextEdges = edgesRef.current.filter((e) => e.source !== nodeId && e.target !== nodeId)
      setNodes(nextNodes)
      setEdges(nextEdges)
      void persistNow(nextNodes, nextEdges)
    },
    [persistNow, setEdges, setNodes],
  )

  const handleUpdateNote = React.useCallback(
    (nodeId, patch) => {
      const nextNodes = nodesRef.current.map((n) =>
        n.id === nodeId ? { ...n, data: { ...n.data, ...patch } } : n,
      )
      setNodes(nextNodes)
      void persistNow(nextNodes, edgesRef.current)
    },
    [persistNow, setNodes],
  )

  const handleDownloadNode = React.useCallback(
    (nodeId) => {
      const target = nodesRef.current.find((n) => n.id === nodeId)
      const path = target?.data?.path
      if (!path) return
      void downloadOriginalAsset(
        (svc, p) => callService(svc, p, false),
        path,
        target.data?.title || path.split('/').pop(),
      ).catch((err) => setErrorMsg(err?.message || 'Download failed'))
    },
    [callService],
  )

  const hydrateThumbnailsForCanvas = React.useCallback(
    (canvasObj, inlineMap) => {
      if (!canvasObj?.items) return
      const imageItems = canvasObj.items.filter(
        (it) => it.kind === 'image' && it.path && !thumbPreviewsRef.current[it.path],
      )
      for (const item of imageItems) {
        const path = item.path
        if (hydratingPathsRef.current.has(path)) continue
        hydratingPathsRef.current.add(path)
        void runWithThumbnailLimit(async () => {
          try {
            let sourceBlobOrUrl = inlineMap?.[path] || imagePreviewsRef.current[path]
            let fetchedMeta = null
            if (!sourceBlobOrUrl) {
              const preview = await fetchPreviewAsset(
                (svc, p) => callService(svc, p, false),
                path,
              )
              sourceBlobOrUrl = preview.blobUrl
              fetchedMeta = {
                mimeType: preview.mimeType,
                bytes: preview.totalBytes,
                previewBytes: preview.previewBytes,
                ...(preview.width ? { width: preview.width } : {}),
                ...(preview.height ? { height: preview.height } : {}),
              }
            }
            const thumb =
              typeof sourceBlobOrUrl === 'string' && !sourceBlobOrUrl.startsWith('data:')
                ? {
                  thumbSrc: sourceBlobOrUrl,
                  width: fetchedMeta?.width,
                  height: fetchedMeta?.height,
                }
                : await createCompressedThumbnail(sourceBlobOrUrl, path, 720)
            setThumbPreviews((prev) => ({ ...prev, [path]: thumb }))
            if (fetchedMeta) {
              setImageMeta((prev) => ({
                ...prev,
                [path]: { ...(prev[path] || {}), ...fetchedMeta },
              }))
            }
            setNodes((nds) =>
              nds.map((n) =>
                n.data?.path === path
                  ? {
                    ...n,
                    data: {
                      ...n.data,
                      thumbSrc: thumb.thumbSrc,
                      naturalWidth: thumb.width,
                      naturalHeight: thumb.height,
                      ...(fetchedMeta
                        ? { imageMeta: { ...(n.data?.imageMeta || {}), ...fetchedMeta } }
                        : {}),
                    },
                  }
                  : n,
              ),
            )
          } catch {
            // Keep placeholder gracefully if file cannot be fetched/decoded
          } finally {
            hydratingPathsRef.current.delete(path)
          }
        })
      }
    },
    [callService, setNodes],
  )

  const applyHydratedCanvas = React.useCallback(
    (res, shouldFit = false) => {
      if (!res?.canvas) return
      const previous = activeCanvasRef.current
      if (
        !shouldFit &&
        previous?.canvasId === res.canvas.canvasId &&
        previous.revision === res.canvas.revision
      ) {
        return
      }
      const imgMap = res.imagePreviews || {}
      const metaMap = res.imageMeta || {}
      const htmlMap = res.htmlPreviews || {}
      const sameCanvas = activeCanvasRef.current?.canvasId === res.canvas.canvasId
      setActiveCanvas(res.canvas)
      writeLastCanvasId(res.canvas.canvasId)
      if (res.canvas.sessionId) upsertCanvasBinding(res.canvas)
      setImagePreviews(imgMap)
      setImageMeta(metaMap)
      setHtmlPreviews(htmlMap)

      const flowNodes = toFlowNodes(res.canvas.items, {
        imageMeta: metaMap,
        thumbPreviews: thumbPreviewsRef.current,
        htmlPreviews: htmlMap,
        showLineage: showLineageRef.current,
        t,
        onDelete: handleDeleteNode,
        onExpand: setLightboxId,
        onOpenListing: openListingView,
        onDownload: handleDownloadNode,
        onUpdateNote: handleUpdateNote,
      })
      const flowEdges = toFlowEdges(res.canvas.edges, showLineageRef.current)
      setNodes((currentNodes) => {
        if (!sameCanvas) return flowNodes
        const selectedIds = new Set(currentNodes.filter((node) => node.selected).map((node) => node.id))
        return flowNodes.map((node) => (selectedIds.has(node.id) ? { ...node, selected: true } : node))
      })
      setEdges(flowEdges)
      setSaveState('saved')
      hydrateThumbnailsForCanvas(res.canvas, imgMap)

      if (shouldFit) {
        setTimeout(() => {
          try {
            rfRef.current.fitView({ padding: 0.18, duration: 220 })
          } catch {
            // ignore before mount
          }
        }, 60)
      }
    },
    [
      handleDeleteNode,
      handleDownloadNode,
      handleUpdateNote,
      hydrateThumbnailsForCanvas,
      setEdges,
      setNodes,
      t,
    ],
  )

  React.useEffect(() => {
    setNodes((nds) => nds.map((n) => ({ ...n, data: { ...n.data, showLineage } })))
    setEdges((eds) =>
      eds.map((e) => ({
        ...e,
        hidden: !showLineage,
        animated: showLineage,
      })),
    )
  }, [setEdges, setNodes, showLineage])

  const sessionRef = React.useRef(session)
  sessionRef.current = session
  const bootstrapRef = React.useRef(null)

  const waitForSessionReady = React.useCallback(
    (targetSessionId, timeoutMs = 20000) => {
      const check = () => {
        const snap = getSessionReadiness(sessionRef.current)
        const sid = snap.sessionId || sessionRef.current?.sessionId || ''
        if (snap.status === 'ready' && sid && (!targetSessionId || sid === targetSessionId)) {
          return { ok: true, sessionId: sid }
        }
        if (
          snap.status === 'failed' &&
          (!targetSessionId || !snap.sessionId || snap.sessionId === targetSessionId)
        ) {
          return { ok: false, error: new Error(t('canvas.studio.noSessionError')) }
        }
        return null
      }
      const immediate = check()
      if (immediate) {
        return immediate.ok
          ? Promise.resolve(immediate.sessionId)
          : Promise.reject(immediate.error)
      }
      return new Promise((resolvePromise, rejectPromise) => {
        let settled = false
        let unsub = null
        let pollTimer = null
        let timeoutTimer = null
        const cleanup = () => {
          if (unsub) {
            try {
              unsub()
            } catch {
              // ignore cleanup errors
            }
            unsub = null
          }
          if (pollTimer) clearInterval(pollTimer)
          if (timeoutTimer) clearTimeout(timeoutTimer)
        }
        const evaluate = () => {
          if (settled) return
          const res = check()
          if (!res) return
          settled = true
          cleanup()
          if (res.ok) resolvePromise(res.sessionId)
          else rejectPromise(res.error)
        }
        unsub = sessionRef.current?.readiness?.subscribe?.(evaluate) ?? null
        pollTimer = setInterval(evaluate, 100)
        timeoutTimer = setTimeout(() => {
          if (settled) return
          settled = true
          cleanup()
          rejectPromise(new Error(t('canvas.studio.sessionNotReady')))
        }, timeoutMs)
        evaluate()
      })
    },
    [t],
  )

  const createAndBindNewSession = React.useCallback(async () => {
    if (typeof agnes?.session?.new !== 'function') {
      return getReadySessionId(sessionRef.current) || waitForSessionReady('', 8000)
    }
    let cwd = pageData?.selectedWorkspace?.()
    if (!cwd && typeof agnes?.workspace?.list === 'function') {
      const rows = await agnes.workspace.list().catch(() => undefined)
      cwd = (rows?.items ?? []).find((row) => row?.available && row?.kind !== 'chats')?.path
    }
    if (!cwd) throw new Error(t('canvas.studio.noWorkspaceError'))
    const created = await agnes.session.new({
      cwd,
      sessionKey: makeOperationId('canvas-session'),
      permission: 'workspace-write',
    })
    const id = created?.id
    if (!id) throw new Error(t('canvas.studio.noSessionError'))
    sessionTransitionRef.current = true
    try {
      // Preserve Canvas Studio open while the host swaps the active session underneath.
      window.dispatchEvent(
        new CustomEvent('agnes:open-session', { detail: { sessionId: id, preserveHome: true } }),
      )
      await waitForSessionReady(id, 20000)
      return id
    } finally {
      sessionTransitionRef.current = false
    }
  }, [agnes, pageData, t, waitForSessionReady])

  const switchToSession = React.useCallback(
    async (targetSessionId) => {
      if (!targetSessionId) return null
      const currentReadyId = getReadySessionId(sessionRef.current)
      if (currentReadyId === targetSessionId) {
        return { sessionId: targetSessionId, rebound: false }
      }
      if (typeof agnes?.session?.new !== 'function') {
        return currentReadyId ? { sessionId: currentReadyId, rebound: false } : null
      }
      sessionTransitionRef.current = true
      try {
        window.dispatchEvent(
          new CustomEvent('agnes:open-session', {
            detail: { sessionId: targetSessionId, preserveHome: true },
          }),
        )
        await waitForSessionReady(targetSessionId, 15000)
        return { sessionId: targetSessionId, rebound: false }
      } catch {
        // Bound session may no longer exist; transparently bind a fresh ready session.
        const fallbackId = await createAndBindNewSession()
        return { sessionId: fallbackId, rebound: true }
      } finally {
        sessionTransitionRef.current = false
      }
    },
    [agnes, createAndBindNewSession, waitForSessionReady],
  )

  const ensureSession = React.useCallback(async () => {
    const readyId = getReadySessionId(sessionRef.current)
    if (readyId) return readyId
    if (bootstrapRef.current) return bootstrapRef.current
    const opening = (async () => {
      const snap = getSessionReadiness(sessionRef.current)
      if (snap.status === 'connecting') {
        try {
          return await waitForSessionReady(snap.sessionId || '', 10000)
        } catch {
          // Fall through and prepare a fresh session when the connecting one stalls
        }
      }
      return createAndBindNewSession()
    })().finally(() => {
      bootstrapRef.current = null
    })
    bootstrapRef.current = opening
    return opening
  }, [createAndBindNewSession, waitForSessionReady])

  ensureSessionRef.current = ensureSession

  const loadCanvasById = React.useCallback(
    async (canvasId, shouldFit = false, opts = {}) => {
      setErrorMsg('')
      const res = await callServiceWhenReady('canvas.read', { canvasId }, false)
      let canvasObj = res?.canvas
      if (canvasObj && !opts.skipSessionSync) {
        let targetSessionId = canvasObj.sessionId
        let needsSaveBinding = false
        if (targetSessionId) {
          const switched = await switchToSession(targetSessionId)
          if (switched?.rebound && switched.sessionId) {
            targetSessionId = switched.sessionId
            needsSaveBinding = true
          }
        } else {
          const currentReadyId = getReadySessionId(sessionRef.current)
          const boundElsewhere =
            currentReadyId &&
            (canvasesRef.current.some(
              (c) => c.sessionId === currentReadyId && c.canvasId !== canvasObj.canvasId,
            ) ||
              (getCanvasForSession(currentReadyId)?.canvasId &&
                getCanvasForSession(currentReadyId)?.canvasId !== canvasObj.canvasId))
          if (currentReadyId && !boundElsewhere && !activeCanvasRef.current) {
            targetSessionId = currentReadyId
          } else {
            targetSessionId = await createAndBindNewSession()
          }
          needsSaveBinding = true
        }
        if (needsSaveBinding && targetSessionId) {
          const savedRes = await callServiceWhenReady(
            'canvas.save',
            { canvasId: canvasObj.canvasId, boundChatId: targetSessionId },
            true,
          )
          if (savedRes?.canvas) {
            canvasObj = savedRes.canvas
            res.canvas = savedRes.canvas
          } else {
            canvasObj = { ...canvasObj, sessionId: targetSessionId }
            res.canvas = canvasObj
          }
        }
        if (canvasObj) upsertCanvasBinding(canvasObj)
      } else if (canvasObj) {
        upsertCanvasBinding(canvasObj)
      }

      const isSwitchingBoard = activeCanvasRef.current?.canvasId !== canvasObj?.canvasId
      if (isSwitchingBoard && !opts.skipSessionSync) {
        setChatMessages([])
        setOptimisticMsgs([])
        lastToolSeqRef.current = 0
      }
      applyHydratedCanvas(res, shouldFit)
      if (isSwitchingBoard && !opts.skipSessionSync) {
        void syncProjectionRef.current()
      }
    },
    [applyHydratedCanvas, callServiceWhenReady, createAndBindNewSession, switchToSession],
  )

  /** Opening a board from the landing grid; a failure stays inline instead of blanking the page. */
  const loadCanvasByIdForUi = React.useCallback(
    async (canvasId) => {
      try {
        await loadCanvasById(canvasId, true)
      } catch (err) {
        setServiceErrorCode(String(err?.code ?? ''))
        setErrorMsg(describeServiceError(err, t))
      }
    },
    [loadCanvasById, t],
  )

  const refreshDirectory = React.useCallback(
    async (preferredCanvasId) => {
      if (!getReadySessionId(sessionRef.current)) return
      setErrorMsg('')
      setServiceErrorCode('')
      try {
        const res = await callServiceWhenReady('canvas.list', {}, false)
        const list = Array.isArray(res?.canvases) ? res.canvases : []
        setCanvases(list)
        syncBindingsFromCanvases(list)
        setAssets(res?.assets ?? { drafts: [], generatedImages: [] })

        let hasPendingRemix = Boolean(selection?.remix)
        if (!hasPendingRemix) {
          try {
            hasPendingRemix = Boolean(sessionStorage.getItem('agnes:canvas-remix-handoff'))
          } catch {
            // ignore
          }
        }
        const targetId =
          preferredCanvasId ||
          selection?.canvasId ||
          activeCanvasRef.current?.canvasId ||
          (hasPendingRemix ? '' : readLastCanvasId())
        if (targetId && list.some((c) => c.canvasId === targetId)) {
          await loadCanvasById(targetId, !activeCanvasRef.current)
        } else if (!targetId && !hasPendingRemix) {
          // The landing page lists recent canvases; opening one is the person's choice.
          setActiveCanvas(null)
          setNodes([])
          setEdges([])
        }
      } catch (err) {
        // A refused call must not take the canvas away: keep the board and offer a retry.
        setServiceErrorCode(String(err?.code ?? ''))
        setErrorMsg(describeServiceError(err, t))
      }
    },
    [callServiceWhenReady, loadCanvasById, selection?.canvasId, setEdges, setNodes, t],
  )

  const syncProjectionTimeline = React.useCallback(async () => {
    if (typeof session?.projection?.read !== 'function') return
    try {
      const proj = await session.projection.read('session.ui')
      if (proj?.status !== 'available' || !proj.value) return
      const tl = proj.value
      const msgs = extractTimelineMessages(tl)
      setChatMessages(msgs)
      if (msgs.some((m) => m.role === 'user')) {
        setOptimisticMsgs([])
      }
      if (lastToolSeqRef.current === 0) {
        // First sync: record baseline so historical tools don't trigger a reload
        const seqs = (tl.nodes || []).filter((n) => n?.kind === 'tool').map((n) => Number(n.seq) || 0)
        lastToolSeqRef.current = seqs.length ? Math.max(...seqs) : -1
        return
      }
      const running = Boolean(
        tl.opState?.running || tl.opState?.busy || tl.opState?.status === 'running',
      )
      setSessionBusy(running)

      // Auto-reload active canvas when Agent invokes canvas_* or image_generate
      const latestCanvasOrImgTool = [...(tl.nodes || [])]
        .reverse()
        .find(
          (n) =>
            n?.kind === 'tool' &&
            (String(n.name || '').startsWith('canvas_') || n.name === 'image_generate'),
        )
      if (
        latestCanvasOrImgTool &&
        Number(latestCanvasOrImgTool.seq) > lastToolSeqRef.current
      ) {
        lastToolSeqRef.current = Number(latestCanvasOrImgTool.seq) || Date.now()
        if (activeCanvasRef.current?.canvasId) {
          void loadCanvasById(activeCanvasRef.current.canvasId, false, { skipSessionSync: true })
        }
      }
    } catch {
      // Projection optional in offline/test shells
    }
  }, [loadCanvasById, session])

  const refreshDirectoryRef = React.useRef(refreshDirectory)
  const loadCanvasByIdRef = React.useRef(loadCanvasById)
  const syncProjectionRef = React.useRef(syncProjectionTimeline)
  refreshDirectoryRef.current = refreshDirectory
  loadCanvasByIdRef.current = loadCanvasById
  syncProjectionRef.current = syncProjectionTimeline


  const bootstrapSession = React.useCallback(async () => {
    setBootstrapState(getReadySessionId(sessionRef.current) ? 'ready' : 'preparing')
    try {
      await ensureSession()
      setBootstrapState('ready')
      await refreshDirectoryRef.current()
      await syncProjectionRef.current()
    } catch (err) {
      setBootstrapState('failed')
      setErrorMsg(describeServiceError(err, t))
    }
  }, [ensureSession, t])

  React.useEffect(() => {
    // Subscribe first: opening a session is what makes the services callable, and `open()` reports
    // readiness on this same service, so a bootstrap and a later session switch both land here.
    let refreshKick = 0
    const kickRefresh = (nextSessionId) => {
      if (refreshKick) clearTimeout(refreshKick)
      refreshKick = setTimeout(() => {
        refreshKick = 0
        const bound = nextSessionId
          ? canvasesRef.current.find((c) => c.sessionId === nextSessionId) ||
          getCanvasForSession(nextSessionId)
          : null
        if (bound?.canvasId && bound.canvasId !== activeCanvasRef.current?.canvasId) {
          void loadCanvasByIdRef.current(bound.canvasId, true, { skipSessionSync: true })
          return
        }
        void refreshDirectoryRef.current()
        void syncProjectionRef.current()
      }, 180)
    }
    const unsubReady = session?.readiness?.subscribe?.(() => {
      if (sessionTransitionRef.current) return
      const snap = getSessionReadiness(sessionRef.current)
      if (snap.status === 'no-session') {
        void bootstrapSession()
        return
      }
      if (snap.status !== 'ready' || !(snap.sessionId || sessionRef.current?.sessionId)) return
      setBootstrapState('ready')
      kickRefresh(snap.sessionId || sessionRef.current?.sessionId)
    })
    // syncProjection reloads the canvas only when a canvas_* / image_generate tool advanced
    const unsubProj = session?.projection?.subscribe?.(() => {
      void syncProjectionRef.current()
    })
    if (!getReadySessionId(sessionRef.current)) void bootstrapSession()
    else {
      setBootstrapState('ready')
      void refreshDirectoryRef.current()
      void syncProjectionRef.current()
    }
    return () => {
      if (refreshKick) clearTimeout(refreshKick)
      unsubReady?.()
      unsubProj?.()
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
    }
  }, [bootstrapSession, session])

  React.useEffect(() => {
    if (!selection?.canvasId) return
    if (selection.canvasId === activeCanvasRef.current?.canvasId) return
    if (!getReadySessionId(sessionRef.current)) return
    void loadCanvasByIdForUi(selection.canvasId)
  }, [loadCanvasByIdForUi, selection?.canvasId])

  React.useEffect(() => {
    const consumeStorageOrSelection = (incoming) => {
      if (incoming && incoming.handoffId && !CONSUMED_REMIX_HANDOFFS.has(incoming.handoffId)) {
        setPendingRemix(incoming)
        return
      }
      try {
        const raw = sessionStorage.getItem('agnes:canvas-remix-handoff')
        if (!raw) return
        const parsed = JSON.parse(raw)
        if (parsed?.handoffId && !CONSUMED_REMIX_HANDOFFS.has(parsed.handoffId)) {
          setPendingRemix(parsed)
        }
      } catch {
        // ignore storage errors
      }
    }
    consumeStorageOrSelection(selection?.remix)
    const onRemixEvent = (event) => consumeStorageOrSelection(event?.detail)
    window.addEventListener('agnes:canvas-remix', onRemixEvent)
    return () => window.removeEventListener('agnes:canvas-remix', onRemixEvent)
  }, [selection])

  React.useEffect(() => {
    if (!pendingRemix || !pendingRemix.handoffId) return
    if (CONSUMED_REMIX_HANDOFFS.has(pendingRemix.handoffId) || INFLIGHT_REMIX_HANDOFFS.has(pendingRemix.handoffId)) return
    let cancelled = false
    const run = async () => {
      try {
        if (!sessionRef.current?.sessionId) {
          await ensureSession()
        }
        const readyDeadline = Date.now() + 15000
        while (!cancelled && Date.now() < readyDeadline) {
          const status = sessionRef.current?.readiness?.getSnapshot?.()?.status
          if (sessionRef.current?.sessionId && (!status || status === 'ready')) break
          await new Promise((resolvePromise) => setTimeout(resolvePromise, 120))
        }
        if (cancelled || !sessionRef.current?.sessionId) return
        INFLIGHT_REMIX_HANDOFFS.add(pendingRemix.handoffId)
        const importPaths = [
          ...(Array.isArray(pendingRemix.referencePaths) ? pendingRemix.referencePaths : []),
          ...(pendingRemix.coverPath ? [pendingRemix.coverPath] : []),
        ].filter((p, idx, arr) => typeof p === 'string' && p.trim() && arr.indexOf(p) === idx).slice(0, 6)
        const slugTitle = String(pendingRemix.title || pendingRemix.materialId || '素材').slice(0, 48)
        const canvasId = `remix-${Date.now().toString(36)}`
        const res = await callServiceWhenReady(
          'canvas.create',
          {
            canvasId,
            title: `同款 · ${slugTitle}`,
            ...(importPaths.length > 0 ? { importPaths } : {}),
            ...(pendingRemix.prompt ? { prompt: String(pendingRemix.prompt).slice(0, 7500) } : {}),
          },
          true,
        )
        if (cancelled) return
        CONSUMED_REMIX_HANDOFFS.add(pendingRemix.handoffId)
        try {
          sessionStorage.removeItem('agnes:canvas-remix-handoff')
        } catch {
          // ignore
        }
        applyHydratedCanvas(res, true)
        setTimeout(() => {
          setNodes((prev) =>
            prev.map((n, idx) => (n.type === 'image' && idx === 0 ? { ...n, selected: true } : n)),
          )
        }, 30)
        setChatOpen(true)
        const composedPrompt = [
          pendingRemix.prompt || `参考素材「${slugTitle}」生成同款电商视觉`,
          pendingRemix.ratioLabel ? `建议画面比例：${pendingRemix.ratioLabel}` : '',
        ]
          .filter(Boolean)
          .join('\n')
        setPromptText(composedPrompt)
        setRemixBanner({
          title: slugTitle,
          sourceLabel: pendingRemix.sourceLabel || '素材库',
          ratioLabel: pendingRemix.ratioLabel || '',
          refCount: importPaths.length,
        })
        const listRes = await callServiceWhenReady('canvas.list', {}, false).catch(() => null)
        if (!cancelled && listRes?.canvases) {
          setCanvases(listRes.canvases)
          setAssets(listRes.assets ?? { drafts: [], generatedImages: [] })
        }
      } catch (err) {
        console.warn('[CS-REMIX] pendingRemix failed:', err?.message || err)
        if (!cancelled) {
          setErrorMsg(describeServiceError(err, t))
        }
      } finally {
        INFLIGHT_REMIX_HANDOFFS.delete(pendingRemix.handoffId)
        if (!cancelled) setPendingRemix(null)
      }
    }
    void run()
    return () => {
      cancelled = true
    }
  }, [applyHydratedCanvas, callServiceWhenReady, ensureSession, pendingRemix, setNodes, t])

  React.useEffect(() => {
    if (chatScrollRef.current) {
      chatScrollRef.current.scrollTop = chatScrollRef.current.scrollHeight
    }
  }, [chatMessages, optimisticMsgs])

  React.useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        if (lightboxId) {
          setLightboxId(null)
        } else if (importModalOpen) {
          setImportModalOpen(false)
        } else if (moreMenuOpen) {
          setMoreMenuOpen(false)
        } else if (immersive) {
          setImmersive(false)
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [immersive, importModalOpen, lightboxId, moreMenuOpen])

  // Load lossless original asset whenever Lightbox opens on an image node
  React.useEffect(() => {
    if (!lightboxId) {
      setLightboxOriginal(null)
      setLightboxLoading(false)
      return
    }
    const target = nodesRef.current.find((n) => n.id === lightboxId)
    if (!target || target.type !== 'image' || !target.data?.path) {
      setLightboxOriginal(null)
      return
    }
    let cancelled = false
    setLightboxLoading(true)
    void fetchOriginalAsset((svc, p) => callService(svc, p, false), target.data.path)
      .then((asset) => {
        if (!cancelled) setLightboxOriginal(asset)
      })
      .catch((err) => {
        if (!cancelled) setErrorMsg(err?.message || 'Failed to load original image')
      })
      .finally(() => {
        if (!cancelled) setLightboxLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [callService, lightboxId])

  const selectedNodes = React.useMemo(
    () => nodes.filter((n) => n.selected && n.type !== 'group'),
    [nodes],
  )
  const inspectedNode = selectedNodes.length === 1 ? selectedNodes[0] : null
  const showInspector = Boolean(
    inspectedNode && inspectorDismissedId !== inspectedNode.id,
  )

  React.useEffect(() => {
    if (inspectedNode) {
      setInspTitle(inspectedNode.data?.title || '')
      setInspPrompt(inspectedNode.data?.prompt || '')
      setCopiedPath(false)
      if (inspectorDismissedId && inspectorDismissedId !== inspectedNode.id) {
        setInspectorDismissedId(null)
      }
    }
  }, [inspectedNode, inspectorDismissedId])

  const createBoundCanvas = React.useCallback(
    async (opts = {}) => {
      setErrorMsg('')
      const id = `canvas-${Date.now().toString(36)}`
      const title =
        opts.title ||
        (opts.importDraftId
          ? `Listing · ${opts.importDraftId}`
          : `Canvas ${canvasesRef.current.length + 1}`)

      const currentReadyId = getReadySessionId(sessionRef.current)
      const currentAlreadyBound =
        currentReadyId &&
        (Boolean(getCanvasForSession(currentReadyId)) ||
          canvasesRef.current.some((c) => c.sessionId === currentReadyId))
      const canReuseVirginSession =
        Boolean(currentReadyId) &&
        !activeCanvasRef.current &&
        !currentAlreadyBound &&
        chatMessagesRef.current.length === 0

      const boundSessionId = canReuseVirginSession
        ? currentReadyId
        : await createAndBindNewSession()

      const res = await callServiceWhenReady(
        'canvas.create',
        {
          canvasId: id,
          title,
          ...(boundSessionId ? { boundChatId: boundSessionId } : {}),
          ...(opts.importDraftId ? { importDraftId: opts.importDraftId } : {}),
          ...(opts.importGeneratedImages ? { importGeneratedImages: true } : {}),
        },
        true,
      )
      if (res?.canvas) upsertCanvasBinding(res.canvas)
      if (!canReuseVirginSession) {
        setChatMessages([])
        setOptimisticMsgs([])
        lastToolSeqRef.current = 0
      }
      applyHydratedCanvas(res, opts.fit !== false)
      const listRes = await callServiceWhenReady('canvas.list', {}, false)
      const nextList = Array.isArray(listRes?.canvases) ? listRes.canvases : []
      setCanvases(nextList)
      syncBindingsFromCanvases(nextList)
      setAssets(listRes?.assets ?? { drafts: [], generatedImages: [] })
      void syncProjectionRef.current()
      return res
    },
    [applyHydratedCanvas, callServiceWhenReady, createAndBindNewSession],
  )

  const handleCreateCanvas = async (opts = {}) => {
    try {
      await createBoundCanvas(opts)
    } catch (err) {
      setErrorMsg(describeServiceError(err, t))
    }
  }

  const handleImportDraft = async (draftId) => {
    setImportModalOpen(false)
    if (!activeCanvas) {
      await handleCreateCanvas({ importDraftId: draftId, title: `Listing · ${draftId}` })
      return
    }
    try {
      const res = await callServiceWhenReady(
        'canvas.import',
        { canvasId: activeCanvas.canvasId, draftId },
        true,
      )
      applyHydratedCanvas(res, true)
    } catch (err) {
      setErrorMsg(describeServiceError(err, t))
    }
  }

  const handleImportPaths = async (paths) => {
    setImportModalOpen(false)
    if (!activeCanvas) {
      try {
        const created = await createBoundCanvas({ title: 'Visual Assets', fit: false })
        const res = await callServiceWhenReady(
          'canvas.import',
          { canvasId: created.canvas.canvasId, paths },
          true,
        )
        applyHydratedCanvas(res, true)
        const listRes = await callServiceWhenReady('canvas.list', {}, false)
        const nextList = Array.isArray(listRes?.canvases) ? listRes.canvases : []
        setCanvases(nextList)
        syncBindingsFromCanvases(nextList)
      } catch (err) {
        setErrorMsg(describeServiceError(err, t))
      }
      return
    }
    try {
      const res = await callServiceWhenReady(
        'canvas.import',
        { canvasId: activeCanvas.canvasId, paths },
        true,
      )
      applyHydratedCanvas(res, true)
    } catch (err) {
      setErrorMsg(describeServiceError(err, t))
    }
  }

  const handleAddNode = (kind) => {
    if (!activeCanvas) return
    const id = `${kind}-${Date.now().toString(36)}`
    const topLevel = nodesRef.current.filter((n) => !n.parentId)
    let maxRight = 60
    for (const n of topLevel) {
      const w = Number(n.measured?.width ?? n.width ?? n.style?.width) || 320
      const right = (Number(n.position?.x) || 0) + w
      if (right > maxRight) maxRight = right
    }
    const pos = { x: topLevel.length > 0 ? maxRight + 60 : 80, y: 80 }
    const newItem =
      kind === 'group'
        ? { id, kind: 'group', title: 'Section', x: pos.x, y: pos.y, width: 520, height: 380 }
        : {
          id,
          kind: 'note',
          title: 'New Note',
          content: '',
          x: pos.x,
          y: pos.y,
          width: 300,
          height: 220,
          badge: 'Note',
        }
    const flowNode = toFlowNodes([newItem], {
      imageMeta: imageMetaRef.current,
      thumbPreviews: thumbPreviewsRef.current,
      htmlPreviews: htmlPreviewsRef.current,
      showLineage,
      t,
      onDelete: handleDeleteNode,
      onExpand: setLightboxId,
      onOpenListing: openListingView,
      onDownload: handleDownloadNode,
      onUpdateNote: handleUpdateNote,
    })[0]
    const nextNodes =
      kind === 'group' ? [flowNode, ...nodesRef.current] : [...nodesRef.current, flowNode]
    setNodes(nextNodes)
    void persistNow(nextNodes, edgesRef.current)
  }

  const handleSelectLayer = React.useCallback(
    (nodeId, additive = false) => {
      setNodes((nds) =>
        nds.map((n) => ({
          ...n,
          selected: additive ? (n.id === nodeId ? !n.selected : Boolean(n.selected)) : n.id === nodeId,
        })),
      )
      if (!additive) setInspectorDismissedId(null)
    },
    [setNodes],
  )

  const handleToggleLayerVisibility = React.useCallback(
    (nodeId) => {
      const nextNodes = nodesRef.current.map((n) =>
        n.id === nodeId ? { ...n, hidden: !n.hidden } : n,
      )
      setNodes(nextNodes)
      void persistNow(nextNodes, edgesRef.current)
    },
    [persistNow, setNodes],
  )

  const handleDuplicateLayer = React.useCallback(
    (nodeId) => {
      const src = nodesRef.current.find((n) => n.id === nodeId)
      if (!src) return
      const newId = `${src.type || 'artboard'}-${Date.now().toString(36)}`
      const clone = {
        ...src,
        id: newId,
        selected: true,
        position: {
          x: (Number(src.position?.x) || 0) + 36,
          y: (Number(src.position?.y) || 0) + 36,
        },
        data: {
          ...src.data,
          id: newId,
          title: `${src.data?.title || 'Artboard'} Copy`,
        },
      }
      const base = nodesRef.current.map((n) => (n.selected ? { ...n, selected: false } : n))
      const nextNodes = src.type === 'group' ? [clone, ...base] : [...base, clone]
      setNodes(nextNodes)
      void persistNow(nextNodes, edgesRef.current)
    },
    [persistNow, setNodes],
  )

  const uploadLocalFiles = async (files, flowPos) => {
    const accepted = Array.from(files || []).filter(
      (f) =>
        f.type.startsWith('image/') ||
        /\.(png|jpe?g|webp|gif|html?|md|txt)$/i.test(f.name || ''),
    )
    if (accepted.length === 0) return

    let targetCanvasId = activeCanvasRef.current?.canvasId
    if (!targetCanvasId) {
      const created = await createBoundCanvas({ title: 'Local Canvas', fit: false })
      targetCanvasId = created?.canvas?.canvasId
      if (!targetCanvasId) return
    }

    for (let i = 0; i < accepted.length; i += 1) {
      const file = accepted[i]
      const base64 = await readFileAsBase64(file)
      const res = await callServiceWhenReady(
        'canvas.import',
        {
          canvasId: targetCanvasId,
          upload: {
            fileName: file.name || `upload-${i + 1}.png`,
            mimeType: file.type || 'application/octet-stream',
            base64,
            ...(flowPos ? { x: flowPos.x + i * 48, y: flowPos.y + i * 48 } : {}),
          },
        },
        true,
      )
      applyHydratedCanvas(res, i === accepted.length - 1 && !activeCanvasRef.current)
    }
  }

  const handleDrop = (e) => {
    e.preventDefault()
    setDropActive(false)
    const files = e.dataTransfer?.files
    if (!files || files.length === 0) return
    const pos = rfRef.current.screenToFlowPosition({ x: e.clientX, y: e.clientY })
    void uploadLocalFiles(files, pos)
  }

  const handleConnect = React.useCallback(
    (params) => {
      setShowLineage(true)
      const nextEdges = addEdge(
        {
          ...params,
          label: 'derived',
          animated: true,
          style: {
            stroke: 'var(--agnes-brand-primary, #4f5bd5)',
            strokeWidth: 1.75,
            strokeDasharray: '5 4',
          },
        },
        edgesRef.current,
      )
      setEdges(nextEdges)
      void persistNow(nodesRef.current, nextEdges)
    },
    [persistNow, setEdges],
  )

  const sendCanvasDirective = async (directiveText) => {
    const trimmed = String(directiveText ?? '').trim()
    if (!trimmed) return
    setErrorMsg('')
    setToastMsg('')

    // A board with no ready session yet gets one first: prompting must never dead-end on a red toast.
    if (!getReadySessionId(sessionRef.current)) {
      try {
        await ensureSession()
        setBootstrapState('ready')
      } catch (err) {
        setErrorMsg(describeServiceError(err, t))
        return
      }
    }

    const selSummary = selectedNodes.map((n) => ({
      id: n.id,
      kind: n.type,
      title: n.data?.title,
      ...(n.data?.path ? { path: n.data.path } : {}),
      ...(n.data?.prompt ? { prompt: n.data.prompt } : {}),
    }))

    const fullPrompt = [
      `[Canvas Studio · canvasId=${activeCanvas?.canvasId ?? 'default'}]`,
      selSummary.length > 0
        ? `Selected artboards (${selSummary.length}):\n${JSON.stringify(selSummary, null, 2)}`
        : 'No specific artboards selected.',
      `User instruction: ${trimmed}`,
      `After completing the task (e.g., calling image_generate or updating HTML/copy), call canvas_upsert_items on canvasId="${activeCanvas?.canvasId ?? 'default'}" with the new/updated artboards${selSummary.length > 0
        ? ` and pass sourceIds=${JSON.stringify(selSummary.map((s) => s.id))} so derivation lineage is preserved`
        : ''
      }.`,
    ].join('\n\n')

    if (!session?.commands?.prompt) {
      setErrorMsg(t('canvas.studio.noSessionError'))
      return
    }
    try {
      setOptimisticMsgs((prev) => [
        ...prev,
        { id: `local-${Date.now()}`, role: 'user', text: trimmed },
      ])
      setPromptText('')
      await session.commands.prompt([{ type: 'text', text: fullPrompt }])
      setToastMsg(t('canvas.studio.sentToast'))
      void syncProjectionTimeline()
    } catch (err) {
      setErrorMsg(err?.message || t('canvas.studio.noSessionError'))
    }
  }

  const saveInspectorChanges = () => {
    if (!inspectedNode) return
    const nextNodes = nodesRef.current.map((n) =>
      n.id === inspectedNode.id
        ? { ...n, data: { ...n.data, title: inspTitle.trim() || n.data?.title, prompt: inspPrompt } }
        : n,
    )
    setNodes(nextNodes)
    void persistNow(nextNodes, edgesRef.current)
  }

  const lightboxNode = lightboxId ? nodes.find((n) => n.id === lightboxId) : null
  const combinedChatMsgs = React.useMemo(() => {
    const base = [...chatMessages]
    for (const opt of optimisticMsgs) {
      if (!base.some((m) => m.role === 'user' && m.text.includes(opt.text))) {
        base.push(opt)
      }
    }
    return base
  }, [chatMessages, optimisticMsgs])

  const renderComposerBlock = () => (
    <>
      <div className="cs-chips">
        {selectedNodes.length > 0 ? (
          <>
            <span className="cs-prompt-hint">
              {selectedNodes.length} {t('canvas.studio.selectedCount')}:
            </span>
            {selectedNodes.slice(0, 4).map((n) => (
              <span key={n.id} className="cs-chip" title={n.data?.title}>
                {n.type === 'image' ? '🖼' : n.type === 'html' ? '🌐' : '📝'} {n.data?.title}
              </span>
            ))}
          </>
        ) : (
          <span className="cs-prompt-hint">{t('canvas.studio.noSelectionHint')}</span>
        )}
      </div>

      <div className="cs-quick-pills">
        <button
          type="button"
          className="cs-pill-btn"
          data-testid="canvas-quick-i2i"
          disabled={selectedNodes.length === 0}
          onClick={() =>
            void sendCanvasDirective(
              'Based on the selected artboard(s), generate a refined e-commerce product image using image_generate with reference_images and add it to the canvas.',
            )
          }
        >
          ✨ {t('canvas.studio.quickI2I')}
        </button>
        <button
          type="button"
          className="cs-pill-btn"
          data-testid="canvas-quick-variants"
          disabled={selectedNodes.length === 0}
          onClick={() =>
            void sendCanvasDirective(
              'Generate 4 visual variants (count: 4) inspired by the selected artboard(s) using image_generate and lay them out side-by-side on the canvas.',
            )
          }
        >
          ⊞ {t('canvas.studio.quickVariants')}
        </button>
        <button
          type="button"
          className="cs-pill-btn"
          data-testid="canvas-quick-optimize"
          disabled={selectedNodes.length === 0}
          onClick={() =>
            void sendCanvasDirective(
              'Review and optimize the selected artboard(s) for Amazon US conversion and compliance, then update or add the improved version to the canvas.',
            )
          }
        >
          ⚡ {t('canvas.studio.quickOptimize')}
        </button>
      </div>

      <div className="cs-prompt-row">
        <textarea
          rows={3}
          className="cs-prompt-input cs-prompt-input--multiline"
          data-testid="canvas-prompt-input"
          placeholder={t('canvas.studio.promptPlaceholder')}
          value={promptText}
          onChange={(e) => setPromptText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              void sendCanvasDirective(promptText)
            }
          }}
        />
        <button
          type="button"
          className="cs-btn cs-btn--primary"
          data-testid="canvas-prompt-send"
          disabled={!promptText.trim()}
          onClick={() => void sendCanvasDirective(promptText)}
        >
          {t('canvas.studio.promptSend')}
        </button>
      </div>

      {remixBanner ? (
        <div className="cs-toast" data-testid="canvas-remix-banner">
          <span>
            已载入同款素材「{remixBanner.title}」
            {remixBanner.refCount ? ` · ${remixBanner.refCount} 张参考图` : ''}
          </span>
          <button
            type="button"
            className="cs-mini-btn"
            onClick={() => setRemixBanner(null)}
          >
            ×
          </button>
        </div>
      ) : null}

      {toastMsg ? (
        <div className="cs-toast" data-testid="canvas-toast">
          <span>{toastMsg}</span>
          <button
            type="button"
            className="cs-mini-btn is-active"
            onClick={() => homeNavigation?.close?.()}
          >
            {t('canvas.studio.fullChat')} →
          </button>
        </div>
      ) : null}
      {errorMsg ? (
        <div className="cs-toast cs-toast--error" data-testid="canvas-error">
          <span>{errorMsg}</span>
        </div>
      ) : null}
    </>
  )

  const rootClass = [
    'cs-root',
    immersive ? 'is-immersive' : '',
    activeCanvas && chatOpen ? 'has-chat-open' : '',
    activeCanvas && showInspector ? 'has-inspector-open' : '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <div className={rootClass} data-testid="canvas-studio-page">
      {/* Shared Hidden Local File Input (Images, HTML, Markdown) */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept="image/png,image/jpeg,image/webp,image/gif,.html,.htm,.md,.txt"
        style={{ display: 'none' }}
        onChange={(e) => {
          if (e.target.files?.length) void uploadLocalFiles(e.target.files)
          e.target.value = ''
        }}
      />

      {!activeCanvas ? (
        <div
          className={`cs-stage cs-stage--welcome${dropActive ? ' is-drop-active' : ''}`}
          data-testid="canvas-empty-state"
          onDragOver={(e) => {
            e.preventDefault()
            setDropActive(true)
          }}
          onDragLeave={() => setDropActive(false)}
          onDrop={handleDrop}
        >
          <div className="cs-landing">
            <div className="cs-island cs-welcome-card">
              <h2 className="cs-welcome-card__title">{t('canvas.studio.emptyTitle')}</h2>
              <p className="cs-welcome-card__desc">{t('canvas.studio.emptyDesc')}</p>
              <div className="cs-welcome-card__actions">
                <button
                  type="button"
                  className="cs-btn cs-btn--lg cs-btn--primary"
                  data-testid="canvas-welcome-import-assets"
                  onClick={() => setImportModalOpen(true)}
                >
                  ⤓ {t('canvas.studio.importAssets')}
                </button>
                <button
                  type="button"
                  className="cs-btn cs-btn--lg"
                  data-testid="canvas-welcome-import-local"
                  onClick={() => fileInputRef.current?.click()}
                >
                  ↑ {t('canvas.studio.importLocal')}
                </button>
                <button
                  type="button"
                  className="cs-btn cs-btn--lg"
                  data-testid="canvas-welcome-new"
                  onClick={() => void handleCreateCanvas()}
                >
                  + {t('canvas.studio.newCanvas')}
                </button>
              </div>
              {bootstrapState === 'preparing' ? (
                <div className="cs-prompt-hint" data-testid="canvas-session-preparing">
                  {t('canvas.studio.sessionPreparing')}
                </div>
              ) : null}
              {errorMsg ? (
                <div className="cs-toast cs-toast--error" data-testid="canvas-error">
                  <span>{errorMsg}</span>
                  <button
                    type="button"
                    className="cs-mini-btn is-active"
                    data-testid="canvas-error-retry"
                    onClick={() => void bootstrapSession()}
                  >
                    {t('canvas.studio.retry')}
                  </button>
                </div>
              ) : null}
            </div>

            {/* Recent boards stay one click away: four by default, the rest behind «view all». */}
            {canvases.length > 0 ? (
              <div className="cs-recent" data-testid="canvas-recent">
                <div className="cs-recent__head">
                  <span className="cs-recent__title">{t('canvas.studio.recentTitle')}</span>
                  {canvases.length > 4 ? (
                    <button
                      type="button"
                      className="cs-mini-btn"
                      data-testid="canvas-recent-toggle"
                      onClick={() => setShowAllCanvases((v) => !v)}
                    >
                      {showAllCanvases
                        ? t('canvas.studio.showLess')
                        : `${t('canvas.studio.viewAll')} (${canvases.length})`}
                    </button>
                  ) : null}
                </div>
                <div className="cs-recent-grid" data-testid="canvas-recent-grid">
                  {(showAllCanvases ? canvases : canvases.slice(0, 4)).map((c) => (
                    <button
                      key={c.canvasId}
                      type="button"
                      className="cs-island cs-recent-card"
                      data-testid={`canvas-recent-card-${c.canvasId}`}
                      onClick={() => void loadCanvasByIdForUi(c.canvasId)}
                    >
                      <span className="cs-recent-card__title">{c.title}</span>
                      <span className="cs-recent-card__meta">
                        {c.itemCount} {t('canvas.studio.artboards')}
                        {c.updatedAt
                          ? ` · ${new Date(c.updatedAt).toLocaleDateString()}`
                          : ''}
                      </span>
                      <span className="cs-recent-card__id">{c.canvasId}</span>
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        </div>
      ) : (
        <div
          className={`cs-stage${dropActive ? ' is-drop-active' : ''}`}
          onDragOver={(e) => {
            e.preventDefault()
            setDropActive(true)
          }}
          onDragLeave={() => setDropActive(false)}
          onDrop={handleDrop}
        >
          {/* Stitch Top Floating Dynamic Islands */}
          {errorMsg ? (
            <div className="cs-island cs-inline-error" data-testid="canvas-error">
              <span>{errorMsg}</span>
              <button
                type="button"
                className="cs-mini-btn is-active"
                data-testid="canvas-error-retry"
                onClick={() => void bootstrapSession()}
              >
                {t('canvas.studio.retry')}
              </button>
            </div>
          ) : null}
          <div className="cs-top-islands" data-testid="canvas-top-islands">
            {/* Top-Left Pill: Agent Chat Toggle + Canvas Switcher + New */}
            <div className="cs-island cs-pill-island">
              <button
                type="button"
                className={`cs-btn${chatOpen ? ' cs-btn--active' : ''}`}
                data-testid="canvas-chat-toggle"
                onClick={() => setChatOpen((v) => !v)}
              >
                💬 {t('canvas.studio.showChat')}
              </button>
              <select
                className="cs-select"
                data-testid="canvas-selector"
                value={activeCanvas?.canvasId ?? ''}
                onChange={(e) => {
                  if (e.target.value) void loadCanvasById(e.target.value, true)
                }}
              >
                {canvases.map((c) => (
                  <option key={c.canvasId} value={c.canvasId}>
                    {c.title} ({c.itemCount})
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="cs-btn"
                data-testid="canvas-new-btn"
                title={t('canvas.studio.newCanvas')}
                onClick={() => void handleCreateCanvas()}
              >
                + {t('canvas.studio.newCanvas')}
              </button>
            </div>

            {/* Top-Center Pill: Mode + Add + Import + More */}
            <div className="cs-island cs-pill-island">
              <div className="cs-segmented" role="group" aria-label="Canvas Tool Mode">
                <button
                  type="button"
                  className={`cs-seg-btn${toolMode === 'select' ? ' is-active' : ''}`}
                  data-testid="canvas-mode-select"
                  onClick={() => setToolMode('select')}
                >
                  {t('canvas.studio.modeSelect')}
                </button>
                <button
                  type="button"
                  className={`cs-seg-btn${toolMode === 'hand' ? ' is-active' : ''}`}
                  data-testid="canvas-mode-hand"
                  onClick={() => setToolMode('hand')}
                >
                  {t('canvas.studio.modeHand')}
                </button>
              </div>
              <button
                type="button"
                className="cs-btn"
                data-testid="canvas-add-note-btn"
                onClick={() => handleAddNode('note')}
              >
                + {t('canvas.studio.addNote')}
              </button>
              <button
                type="button"
                className="cs-btn"
                data-testid="canvas-add-group-btn"
                onClick={() => handleAddNode('group')}
              >
                + {t('canvas.studio.addGroup')}
              </button>
              <button
                type="button"
                className="cs-btn cs-btn--primary"
                data-testid="canvas-import-btn"
                onClick={() => setImportModalOpen(true)}
              >
                ⤓ {t('canvas.studio.importAssets')}
              </button>
              <button
                type="button"
                className="cs-btn"
                data-testid="canvas-upload-btn"
                onClick={() => fileInputRef.current?.click()}
              >
                ↑ {t('canvas.studio.importLocal')}
              </button>

              <div className="cs-more-wrap">
                <button
                  type="button"
                  className={`cs-btn${moreMenuOpen ? ' cs-btn--active' : ''}`}
                  data-testid="canvas-more-btn"
                  onClick={() => setMoreMenuOpen((v) => !v)}
                >
                  ⋯ {t('canvas.studio.more')}
                </button>
                {moreMenuOpen ? (
                  <div className="cs-island cs-more-popover" data-testid="canvas-more-popover">
                    <button
                      type="button"
                      className={`cs-menu-item${showLineage ? ' is-active' : ''}`}
                      data-testid="canvas-lineage-toggle"
                      onClick={() => {
                        setShowLineage((v) => !v)
                        setMoreMenuOpen(false)
                      }}
                    >
                      <span>⛓ {t('canvas.studio.lineage')}</span>
                      <span>{showLineage ? '✓' : ''}</span>
                    </button>
                    <button
                      type="button"
                      className={`cs-menu-item${showMinimap ? ' is-active' : ''}`}
                      data-testid="canvas-minimap-toggle"
                      onClick={() => {
                        setShowMinimap((v) => !v)
                        setMoreMenuOpen(false)
                      }}
                    >
                      <span>🗺 {t('canvas.studio.minimap')}</span>
                      <span>{showMinimap ? '✓' : ''}</span>
                    </button>
                    <button
                      type="button"
                      className="cs-menu-item"
                      data-testid="canvas-fit-btn"
                      onClick={() => {
                        rfRef.current.fitView({ padding: 0.18, duration: 220 })
                        setMoreMenuOpen(false)
                      }}
                    >
                      <span>⛶ {t('canvas.studio.fitView')}</span>
                    </button>
                  </div>
                ) : null}
              </div>
            </div>

            {/* Top-Right Group: Zoom + Fit All + Layers Pill + Save/Immersive Pill */}
            <div className="cs-top-right-group">
              <CanvasViewportPill
                nodes={nodes}
                onSelectLayer={handleSelectLayer}
                onToggleVisibility={handleToggleLayerVisibility}
                onDuplicateLayer={handleDuplicateLayer}
                onDeleteLayer={handleDeleteNode}
                t={t}
              />

              <div className="cs-island cs-pill-island">
                <span className="cs-save-pill" data-testid="canvas-save-state">
                  {saveState === 'saving'
                    ? t('canvas.studio.saving')
                    : saveState === 'unsaved'
                      ? t('canvas.studio.unsaved')
                      : t('canvas.studio.saved')}
                </span>
                <button
                  type="button"
                  className={`cs-btn${immersive ? ' cs-btn--active' : ''}`}
                  data-testid="canvas-immersive-toggle"
                  onClick={() => setImmersive((v) => !v)}
                >
                  {immersive ? `✕ ${t('canvas.studio.exitImmersive')}` : `⛶ ${t('canvas.studio.immersive')}`}
                </button>
              </div>
            </div>
          </div>

          {/* React Flow Infinite Canvas */}
          <ReactFlow
            nodes={nodes}
            edges={edges}
            nodeTypes={CANVAS_NODE_TYPES}
            onNodesChange={(changes) => {
              onNodesChange(changes)
              if (
                changes.some(
                  (c) => c.type === 'position' || c.type === 'dimensions' || c.type === 'remove',
                )
              ) {
                scheduleSave()
              }
            }}
            onEdgesChange={(changes) => {
              onEdgesChange(changes)
              if (changes.some((c) => c.type === 'remove')) scheduleSave()
            }}
            onConnect={handleConnect}
            panOnScroll
            panOnDrag={toolMode === 'hand' ? true : [1, 2]}
            selectionOnDrag={toolMode === 'select'}
            selectionMode={SelectionMode.Partial}
            minZoom={0.15}
            maxZoom={2.5}
            fitView
            proOptions={{ hideAttribution: true }}
          >
            <Background
              variant={BackgroundVariant.Dots}
              gap={20}
              size={1.2}
              color="var(--agnes-line-primary, #d4d4cf)"
            />
            {showMinimap ? <MiniMap position="bottom-right" pannable zoomable /> : null}
          </ReactFlow>

          {/* Left Floating Stitch Live Agent Chat Drawer (LinkFox-style in-place collapse) */}
          <aside
            className={`cs-island cs-chat-drawer${chatOpen ? '' : ' is-collapsed'}`}
            data-testid={chatOpen ? 'canvas-chat-drawer' : 'canvas-chat-collapsed'}
            onClick={chatOpen ? undefined : () => setChatOpen(true)}
          >
            <div className="cs-chat-drawer__header">
              <div className="cs-chat-drawer__title">
                <span className={`cs-status-dot${sessionBusy ? ' is-busy' : ''}`} />
                <span>{t('canvas.studio.chatTitle')}</span>
                {!chatOpen && combinedChatMsgs.length > 0 ? (
                  <span className="cs-chat-count-badge">{combinedChatMsgs.length}</span>
                ) : null}
              </div>
              <div
                style={{ display: 'flex', alignItems: 'center', gap: 4 }}
                onClick={(e) => e.stopPropagation()}
              >
                {chatOpen && sessionBusy && typeof session?.commands?.cancel === 'function' ? (
                  <button
                    type="button"
                    className="cs-mini-btn cs-btn--danger"
                    onClick={() => void session.commands.cancel()}
                  >
                    {t('canvas.studio.stopRun')}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="cs-mini-btn"
                  data-testid={chatOpen ? 'canvas-chat-full' : 'canvas-chat-collapsed-full'}
                  title={t('canvas.studio.fullChat')}
                  onClick={() => homeNavigation?.close?.()}
                >
                  {chatOpen ? `${t('canvas.studio.fullChat')} ↗` : '↗'}
                </button>
                {chatOpen ? (
                  <button
                    type="button"
                    className="cs-icon-btn"
                    data-testid="canvas-chat-minimize"
                    title={t('canvas.studio.minimizeChat')}
                    aria-label={t('canvas.studio.minimizeChat')}
                    onClick={() => setChatOpen(false)}
                  >
                    −
                  </button>
                ) : (
                  <button
                    type="button"
                    className="cs-icon-btn"
                    data-testid="canvas-chat-expand"
                    title={t('canvas.studio.expandChat')}
                    aria-label={t('canvas.studio.expandChat')}
                    onClick={() => setChatOpen(true)}
                  >
                    ⤢
                  </button>
                )}
              </div>
            </div>

            {chatOpen ? (
              <>
                <div ref={chatScrollRef} className="cs-chat-drawer__messages">
                  {combinedChatMsgs.length === 0 ? (
                    <div className="cs-chat-empty">{t('canvas.studio.chatEmpty')}</div>
                  ) : (
                    combinedChatMsgs.map((msg) => {
                      if (msg.role === 'user') {
                        return (
                          <div key={msg.id} className="cs-msg cs-msg--user">
                            {msg.text}
                          </div>
                        )
                      }
                      if (msg.role === 'tool') {
                        return (
                          <div key={msg.id} className="cs-msg cs-msg--tool" title={msg.name}>
                            <span>⚙</span>
                            <span>{msg.title}</span>
                          </div>
                        )
                      }
                      return (
                        <div key={msg.id} className="cs-msg cs-msg--assistant">
                          {msg.text}
                        </div>
                      )
                    })
                  )}
                </div>

                <div className="cs-chat-drawer__composer" data-testid="canvas-prompt-dock">
                  {renderComposerBlock()}
                </div>
              </>
            ) : null}
          </aside>

          {/* Right Floating Frosted Inspector */}
          {showInspector ? (
            <aside className="cs-island cs-inspector" data-testid="canvas-inspector">
              <div className="cs-inspector__header">
                <h3 className="cs-inspector__title">{t('canvas.studio.inspectorTitle')}</h3>
                <button
                  type="button"
                  className="cs-icon-btn"
                  onClick={() => setInspectorDismissedId(inspectedNode.id)}
                >
                  ×
                </button>
              </div>
              <div className="cs-inspector__body">
                {inspectedNode.type === 'image' ? (
                  <div className="cs-inspector__thumb-box">
                    {inspectedNode.data?.thumbSrc ? (
                      <img
                        src={inspectedNode.data.thumbSrc}
                        alt={inspectedNode.data?.title}
                        className="cs-inspector__thumb"
                      />
                    ) : (
                      <span className="cs-prompt-hint">{t('canvas.studio.loadingPreview')}</span>
                    )}
                  </div>
                ) : null}

                <div className="cs-kv-list">
                  <div className="cs-kv-row">
                    <span className="cs-kv-label">Type</span>
                    <span className="cs-kv-val">{inspectedNode.type?.toUpperCase()}</span>
                  </div>
                  {inspectedNode.type === 'image' ? (
                    <>
                      <div className="cs-kv-row">
                        <span className="cs-kv-label">{t('canvas.studio.inspectorSize')}</span>
                        <span className="cs-kv-val">
                          {inspectedNode.data?.imageMeta?.width &&
                            inspectedNode.data?.imageMeta?.height
                            ? `${inspectedNode.data.imageMeta.width} × ${inspectedNode.data.imageMeta.height}`
                            : inspectedNode.data?.naturalWidth
                              ? `${inspectedNode.data.naturalWidth} × ${inspectedNode.data.naturalHeight}`
                              : '—'}
                        </span>
                      </div>
                      <div className="cs-kv-row">
                        <span className="cs-kv-label">{t('canvas.studio.inspectorBytes')}</span>
                        <span className="cs-kv-val">
                          {formatByteSize(inspectedNode.data?.imageMeta?.bytes)}
                        </span>
                      </div>
                      <div className="cs-kv-row">
                        <span className="cs-kv-label">{t('canvas.studio.inspectorMode')}</span>
                        <span className="cs-kv-val" style={{ fontSize: 11 }}>
                          {t('canvas.studio.inspectorModeCompressed')}
                        </span>
                      </div>
                    </>
                  ) : null}
                  {inspectedNode.data?.path ? (
                    <div className="cs-kv-row">
                      <span className="cs-kv-label">Path</span>
                      <span className="cs-kv-val" style={{ fontSize: 11 }}>
                        {inspectedNode.data.path}
                      </span>
                    </div>
                  ) : null}
                </div>

                <div>
                  <div className="cs-field-label">{t('canvas.studio.inspectorLabel')}</div>
                  <input
                    className="cs-text-input"
                    value={inspTitle}
                    onChange={(e) => setInspTitle(e.target.value)}
                  />
                </div>

                <div>
                  <div className="cs-field-label">{t('canvas.studio.inspectorPrompt')}</div>
                  <textarea
                    className="cs-textarea"
                    value={inspPrompt}
                    onChange={(e) => setInspPrompt(e.target.value)}
                  />
                </div>

                <div className="cs-inspector__actions">
                  <button
                    type="button"
                    className="cs-btn cs-btn--primary"
                    data-testid="canvas-inspector-save"
                    onClick={saveInspectorChanges}
                  >
                    {t('canvas.studio.inspectorSave')}
                  </button>
                  {inspectedNode.data?.path &&
                    (inspectedNode.type === 'image' || inspectedNode.type === 'html') ? (
                    <button
                      type="button"
                      className="cs-btn"
                      data-testid="canvas-inspector-view-original"
                      onClick={() => setLightboxId(inspectedNode.id)}
                    >
                      ⤢ {t('canvas.studio.expand')}
                    </button>
                  ) : null}
                  {inspectedNode.data?.path && inspectedNode.type === 'image' ? (
                    <button
                      type="button"
                      className="cs-btn"
                      data-testid="canvas-download-original"
                      onClick={() => handleDownloadNode(inspectedNode.id)}
                    >
                      ⬇ {t('canvas.studio.downloadOriginal')}
                    </button>
                  ) : null}
                  {inspectedNode.data?.path ? (
                    <button
                      type="button"
                      className="cs-btn"
                      onClick={() => {
                        void navigator.clipboard?.writeText?.(inspectedNode.data.path)
                        setCopiedPath(true)
                      }}
                    >
                      {copiedPath ? t('canvas.studio.copiedPath') : t('canvas.studio.inspectorCopyPath')}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="cs-btn cs-btn--danger"
                    onClick={() => handleDeleteNode(inspectedNode.id)}
                  >
                    {t('canvas.studio.deleteSelected')}
                  </button>
                </div>
              </div>
            </aside>
          ) : null}
        </div>
      )}

      {/* Unified Asset Import Modal (Listing Drafts + Generated Images Tabs) */}
      {importModalOpen ? (
        <div
          className="cs-modal-backdrop"
          data-testid="canvas-import-modal"
          onClick={() => setImportModalOpen(false)}
        >
          <div className="cs-modal" onClick={(e) => e.stopPropagation()}>
            <div className="cs-modal__header">
              <div className="cs-modal__title-group">
                <h3 className="cs-modal__title">{t('canvas.studio.importModalTitle')}</h3>
                <div className="cs-segmented">
                  <button
                    type="button"
                    className={`cs-seg-btn${importTab === 'drafts' ? ' is-active' : ''}`}
                    data-testid="canvas-import-tab-drafts"
                    onClick={() => setImportTab('drafts')}
                  >
                    {t('canvas.studio.importTabDrafts')} ({assets.drafts.length})
                  </button>
                  <button
                    type="button"
                    className={`cs-seg-btn${importTab === 'images' ? ' is-active' : ''}`}
                    data-testid="canvas-import-tab-images"
                    onClick={() => setImportTab('images')}
                  >
                    {t('canvas.studio.importTabImages')} ({assets.generatedImages.length})
                  </button>
                </div>
              </div>
              <button
                type="button"
                className="cs-btn"
                onClick={() => setImportModalOpen(false)}
              >
                {t('canvas.studio.close')}
              </button>
            </div>
            <div className="cs-modal__body">
              {importTab === 'drafts' ? (
                <div className="cs-import-list">
                  {assets.drafts.length === 0 ? (
                    <span className="cs-prompt-hint">—</span>
                  ) : (
                    assets.drafts.map((d) => (
                      <div key={d.draftId} className="cs-import-row">
                        <div className="cs-import-row__info">
                          <div className="cs-import-row__name">
                            {d.draftId} {d.brand ? `· ${d.brand}` : ''}
                          </div>
                          <div className="cs-import-row__meta">
                            rev {d.revision} · {d.hasPreviewHtml ? 'PDP HTML · ' : ''}
                            {d.generatedImageCount}/{d.imageCount} images
                          </div>
                        </div>
                        <button
                          type="button"
                          className="cs-btn cs-btn--primary"
                          data-testid={`canvas-import-draft-${d.draftId}`}
                          onClick={() => void handleImportDraft(d.draftId)}
                        >
                          {t('canvas.studio.importAction')}
                        </button>
                      </div>
                    ))
                  )}
                </div>
              ) : (
                <div className="cs-import-list">
                  {assets.generatedImages.length === 0 ? (
                    <span className="cs-prompt-hint">—</span>
                  ) : (
                    assets.generatedImages.map((img) => (
                      <div key={img.path} className="cs-import-row">
                        <div className="cs-import-row__info">
                          <div className="cs-import-row__name">{img.name}</div>
                          <div className="cs-import-row__meta">
                            {img.path} {img.bytes ? `· ${formatByteSize(img.bytes)}` : ''}
                          </div>
                        </div>
                        <button
                          type="button"
                          className="cs-btn cs-btn--primary"
                          data-testid={`canvas-import-img-${img.name}`}
                          onClick={() => void handleImportPaths([img.path])}
                        >
                          {t('canvas.studio.importAction')}
                        </button>
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      ) : null}

      {/* Lossless Original Image / HTML Lightbox */}
      {lightboxNode ? (
        <div
          className="cs-modal-backdrop"
          data-testid="canvas-lightbox"
          onClick={() => setLightboxId(null)}
        >
          <div className="cs-modal cs-modal--lightbox" onClick={(e) => e.stopPropagation()}>
            <div className="cs-modal__header">
              <div className="cs-modal__title-group">
                <h3 className="cs-modal__title">{lightboxNode.data?.title}</h3>
                {lightboxOriginal ? (
                  <span className="cs-badge cs-badge--brand">
                    {lightboxOriginal.width && lightboxOriginal.height
                      ? `${lightboxOriginal.width}×${lightboxOriginal.height} · `
                      : ''}
                    {formatByteSize(lightboxOriginal.totalBytes)}
                  </span>
                ) : null}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                {lightboxNode.type === 'image' && lightboxNode.data?.path ? (
                  <button
                    type="button"
                    className="cs-btn cs-btn--primary"
                    data-testid="canvas-lightbox-download"
                    onClick={() => handleDownloadNode(lightboxNode.id)}
                  >
                    ⬇ {t('canvas.studio.downloadOriginal')}
                  </button>
                ) : null}
                <button type="button" className="cs-btn" onClick={() => setLightboxId(null)}>
                  {t('canvas.studio.close')}
                </button>
              </div>
            </div>
            <div className="cs-modal__body">
              {lightboxNode.type === 'image' ? (
                lightboxLoading && !lightboxOriginal ? (
                  <div className="cs-artboard__placeholder">
                    <span>{t('canvas.studio.loadingOriginal')}</span>
                  </div>
                ) : lightboxOriginal?.blobUrl || lightboxNode.data?.thumbSrc ? (
                  <img
                    src={lightboxOriginal?.blobUrl || lightboxNode.data?.thumbSrc}
                    alt={lightboxNode.data.title}
                    className="cs-lightbox-img"
                  />
                ) : null
              ) : lightboxNode.type === 'html' && lightboxNode.data?.htmlDoc ? (
                <iframe
                  title={lightboxNode.data.title}
                  sandbox="allow-same-origin"
                  srcDoc={lightboxNode.data.htmlDoc}
                  className="cs-lightbox-iframe"
                />
              ) : null}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}

export function createCanvasStudioPage(deps) {
  return function CanvasStudioPage({ context } = {}) {
    const pageData = context?.data
    const selection = context?.selection
    return (
      <ReactFlowProvider>
        <CanvasStudioInner {...deps} pageData={pageData} selection={selection} />
      </ReactFlowProvider>
    )
  }
}
