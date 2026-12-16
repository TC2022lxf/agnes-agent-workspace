import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { AddMaterialModal } from './AddMaterialModal.jsx'
import { MaterialLightbox } from './MaterialLightbox.jsx'
import { loadMaterialMediaUrl } from './media-cache.js'
import { materialKindRegistry } from './registry.js'

const PAGE_BATCH = 24

function columnsForWidth(width) {
  return width >= 1020 ? 4 : width >= 720 ? 3 : width >= 460 ? 2 : 1
}

function useMasonryColumns(containerRef) {
  const [count, setCount] = useState(() =>
    columnsForWidth(typeof window !== 'undefined' ? window.innerWidth : 1280),
  )
  useEffect(() => {
    const sync = () => {
      const width = containerRef.current?.clientWidth || window.innerWidth
      const next = columnsForWidth(width)
      setCount((prev) => (prev === next ? prev : next))
    }
    sync()
    const el = containerRef.current
    const ro = el && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(sync) : null
    if (el) ro?.observe(el)
    window.addEventListener('resize', sync)
    return () => {
      ro?.disconnect()
      window.removeEventListener('resize', sync)
    }
  }, [containerRef])
  return count
}

function packMasonryColumns(items, columnCount) {
  const columns = Array.from({ length: columnCount }, () => [])
  const heights = new Array(columnCount).fill(0)
  for (const item of items) {
    const target = heights.indexOf(Math.min(...heights))
    columns[target].push(item)
    heights[target] += 1 / Math.max(0.45, Number(item.aspectRatio) || 1) + 0.06
  }
  return columns
}

function MaterialCard({ item, eager = false, callQuery, onOpen, onRemix }) {
  const cardRef = useRef(null)
  const [inView, setInView] = useState(eager)
  const [hovered, setHovered] = useState(false)
  const [thumbUrl, setThumbUrl] = useState('')
  const [videoUrl, setVideoUrl] = useState('')

  useEffect(() => {
    if (eager) {
      setInView(true)
      return undefined
    }
    const el = cardRef.current
    if (!el || typeof IntersectionObserver === 'undefined') {
      setInView(true)
      return undefined
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          setInView(true)
          observer.disconnect()
        }
      },
      { rootMargin: '220px 0px' },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [eager])

  useEffect(() => {
    if (!inView) return undefined
    const target = item.thumbPath || item.coverPath
    if (!target) return undefined
    let cancelled = false
    loadMaterialMediaUrl(callQuery, target, { preview: true })
      .then((url) => {
        if (!cancelled && url) setThumbUrl(url)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [callQuery, inView, item.coverPath, item.thumbPath])

  const needsVideoFallback = !item.thumbPath && !item.coverPath && item.kind === 'video' && Boolean(item.videoPath)

  useEffect(() => {
    if (!inView || (!hovered && !needsVideoFallback) || item.kind !== 'video' || !item.videoPath) return undefined
    const ac = new AbortController()
    let cancelled = false
    const delay = hovered ? 140 : 0
    const timer = setTimeout(() => {
      loadMaterialMediaUrl(callQuery, item.videoPath, { preview: false, signal: ac.signal })
        .then((url) => {
          if (!cancelled && url) setVideoUrl(url)
        })
        .catch(() => {})
    }, delay)
    return () => {
      cancelled = true
      clearTimeout(timer)
      ac.abort()
    }
  }, [callQuery, hovered, inView, item.kind, item.videoPath, needsVideoFallback])

  const kindSpec = materialKindRegistry.get(item.kind)
  const title = item.titleZh || item.title
  const ratio = Number(item.aspectRatio) || 1

  return (
    <div
      ref={cardRef}
      className="ml-card"
      data-testid="ml-card"
      data-material-id={item.id}
      data-kind={item.kind}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <div className="ml-card-media" style={{ aspectRatio: String(ratio) }}>
        <button
          type="button"
          className="ml-card-open"
          aria-label={title}
          onClick={() => onOpen(item)}
        >
          {thumbUrl ? (
            <img src={thumbUrl} alt={title} />
          ) : (
            <div className="ml-card-placeholder" />
          )}

          {(hovered || needsVideoFallback) && item.kind === 'video' && videoUrl ? (
            <video
              className="ml-card-hover-video"
              src={videoUrl}
              poster={thumbUrl || undefined}
              preload="metadata"
              muted
              loop
              playsInline
              autoPlay={hovered}
              aria-hidden="true"
            />
          ) : null}

          <span className="ml-card-source-tag">{item.source?.label || item.source?.collection}</span>
          <span
            className="ml-card-kind-badge"
            data-kind={item.kind}
            data-has-refs={item.kind === 'image' && item.inputPaths?.length ? 'true' : undefined}
          >
            {item.kind === 'video'
              ? `▶ ${item.durationSec ? `${Math.round(item.durationSec)}s` : '视频'}`
              : item.inputPaths?.length
                ? `🖼 图生图 · ${item.inputPaths.length} 参考`
                : '🖼 图片'}
          </span>
        </button>

        <div className="ml-card-overlay">
          <strong className="ml-card-title" title={title}>
            {title}
          </strong>
          <button
            type="button"
            className="ml-card-cta"
            data-testid="ml-card-remix"
            onClick={(e) => {
              e.stopPropagation()
              onRemix(item)
            }}
          >
            <span>{kindSpec?.remixLabelZh || '做同款'}</span>
            <span>↗</span>
          </button>
        </div>
      </div>
    </div>
  )
}

export function createMaterialLibraryPage({ agnes, profileServices } = {}) {
  return function MaterialLibraryPage() {
    const [kind, setKind] = useState('all')
    const [source, setSource] = useState('all')
    const [category, setCategory] = useState('all')
    const [searchQuery, setSearchQuery] = useState('')
    const [visibleLimit, setVisibleLimit] = useState(PAGE_BATCH)
    const [catalog, setCatalog] = useState(null)
    const [loading, setLoading] = useState(true)
    const [fetching, setFetching] = useState(false)
    const [rescanning, setRescanning] = useState(false)
    const [error, setError] = useState('')
    const [toast, setToast] = useState('')
    const [activeItemId, setActiveItemId] = useState(null)
    const [addOpen, setAddOpen] = useState(false)
    const [showAllCats, setShowAllCats] = useState(false)

    const requestSeqRef = useRef(0)
    const showcaseRef = useRef(null)
    const tabsRef = useRef(null)
    const [tabIndicator, setTabIndicator] = useState({ left: 0, top: 0, width: 0, ready: false })
    const masonryCount = useMasonryColumns(showcaseRef)

    const callQuery = useCallback(
      async (name, input = {}) => {
        if (profileServices?.query) return profileServices.query(name, input)
        if (agnes?.services?.call) return agnes.services.call(name, input)
        throw new Error('素材库查询服务不可用')
      },
      [agnes, profileServices],
    )

    const callEffect = useCallback(
      async (name, input = {}) => {
        const operationId = `ml-${crypto.randomUUID()}`
        if (profileServices?.effect) {
          let res = await profileServices.effect(name, input, { operationId })
          const started = Date.now()
          while (res && typeof res === 'object' && res.state && res.state !== 'completed') {
            if (res.state === 'refused' || res.state === 'cancelled') throw new Error(res.code || '操作被拒绝')
            if (res.state === 'unknown') throw new Error(res.code || '操作状态未知')
            if (Date.now() - started > 30000) throw new Error('操作超时')
            await new Promise((r) => setTimeout(r, 400))
            res = await profileServices.readOperation(name, operationId)
          }
          return res && typeof res === 'object' && 'output' in res ? res.output : res
        }
        if (agnes?.services?.effect) {
          return agnes.services.effect(name, input, { operationId })
        }
        throw new Error('素材库写入服务不可用')
      },
      [agnes, profileServices],
    )

    const loadCatalog = useCallback(
      async (params = {}) => {
        const reqId = ++requestSeqRef.current
        setLoading((prev) => (catalog ? prev : true))
        setFetching(true)
        setError('')
        try {
          const res = await callQuery('materials.list', {
            kind: params.kind ?? kind,
            source: params.source ?? source,
            category: params.category ?? category,
            query: params.query ?? searchQuery,
            limit: 400,
          })
          if (reqId !== requestSeqRef.current) return
          setCatalog(res)
        } catch (err) {
          if (reqId !== requestSeqRef.current) return
          setError(err instanceof Error ? err.message : String(err))
        } finally {
          if (reqId === requestSeqRef.current) {
            setLoading(false)
            setFetching(false)
          }
        }
      },
      [callQuery, catalog, category, kind, searchQuery, source],
    )

    useEffect(() => {
      void loadCatalog({ kind, source, category, query: searchQuery })
    }, [kind, source, category, searchQuery])

    const handleRescan = async () => {
      setRescanning(true)
      setError('')
      try {
        await callEffect('materials.rescan', {})
        await loadCatalog({ kind, source, category, query: searchQuery })
        setToast('已重新扫描本地 materials/ 目录')
        setTimeout(() => setToast(''), 2400)
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err))
      } finally {
        setRescanning(false)
      }
    }

    const handleRemix = useCallback((item, promptOverride) => {
      const spec = materialKindRegistry.get(item.kind)
      if (!spec || !spec.remixSupported) {
        setToast(spec?.deferredNoteZh || '该类型暂未开放做同款')
        return
      }
      spec.onRemix(item, { promptOverride })
    }, [])

    const handleDelete = useCallback(
      async (item) => {
        try {
          await callEffect('materials.delete', { id: item.id })
          await loadCatalog({ kind, source, category, query: searchQuery })
          setToast(`已移除素材「${item.titleZh || item.title}」`)
          setTimeout(() => setToast(''), 2200)
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err))
          throw err
        }
      },
      [callEffect, category, kind, loadCatalog, searchQuery, source],
    )

    const items = catalog?.items || []
    const visibleItems = useMemo(() => items.slice(0, visibleLimit), [items, visibleLimit])
    const masonryColumns = useMemo(
      () => packMasonryColumns(visibleItems, Math.min(masonryCount, Math.max(1, visibleItems.length))),
      [masonryCount, visibleItems],
    )

    const sources = catalog?.facets?.sources || []
    const categories = catalog?.facets?.categories || []
    const visibleCategories = showAllCats ? categories : categories.slice(0, 9)
    const kindCounts = catalog?.facets?.kinds || { all: 0, image: 0, video: 0, listing: 0 }

    useLayoutEffect(() => {
      const sync = () => {
        const container = tabsRef.current
        if (!container) return
        const active = container.querySelector('[data-active="true"]')
        if (!active) return
        setTabIndicator((prev) => ({
          left: active.offsetLeft,
          top: active.offsetTop + active.offsetHeight,
          width: active.offsetWidth,
          ready: prev.width > 0 || prev.ready,
        }))
      }
      sync()
      const raf = requestAnimationFrame(() => {
        setTabIndicator((prev) => (prev.width > 0 ? { ...prev, ready: true } : prev))
      })
      window.addEventListener('resize', sync)
      return () => {
        cancelAnimationFrame(raf)
        window.removeEventListener('resize', sync)
      }
    }, [category, categories.length, kind, source])

    const activeIndex = activeItemId ? items.findIndex((it) => it.id === activeItemId) : -1
    const activeItem = activeIndex >= 0 ? items[activeIndex] : null

    const kindSpec = kind !== 'all' ? materialKindRegistry.get(kind) : null
    const headerTitle =
      kind === 'all' ? '创意素材案例库' : kindSpec?.labelZh || '素材库'
    const headerSummary =
      kind === 'listing'
        ? kindSpec.deferredNoteZh
        : `当前共 ${catalog?.total ?? 0} 条标准化素材（规范目录 materials/），支持一键做同款至创意画布与 AI 视频工作台。`

    return (
      <div
        className="ml-root"
        data-testid="ml-root"
        data-loading={loading || fetching ? 'true' : 'false'}
      >
        <div className="ml-page">
          {/* Top Navigation Bar: Modality Switcher + Search + Rescan + Add */}
          <div className="ml-topbar">
            <div className="ml-kind-tabs" role="tablist" aria-label="素材类型">
              <button
                type="button"
                role="tab"
                data-testid="ml-kind-tab-all"
                data-active={kind === 'all' ? 'true' : undefined}
                aria-selected={kind === 'all'}
                onClick={() => {
                  setKind('all')
                  setSource('all')
                  setCategory('all')
                  setVisibleLimit(PAGE_BATCH)
                }}
              >
                <span>全部素材</span>
                <em>{kindCounts.all}</em>
              </button>
              {materialKindRegistry.list().map((spec) => (
                <button
                  key={spec.id}
                  type="button"
                  role="tab"
                  data-testid={`ml-kind-tab-${spec.id}`}
                  data-active={kind === spec.id ? 'true' : undefined}
                  aria-selected={kind === spec.id}
                  onClick={() => {
                    setKind(spec.id)
                    setSource('all')
                    setCategory('all')
                    setVisibleLimit(PAGE_BATCH)
                  }}
                >
                  <span>{spec.labelZh}</span>
                  <em>{spec.deferred ? '待开放' : kindCounts[spec.id] ?? 0}</em>
                </button>
              ))}
            </div>

            <div className="ml-topbar-actions">
              <input
                type="search"
                className="ml-search"
                data-testid="ml-search"
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value)
                  setVisibleLimit(PAGE_BATCH)
                }}
                placeholder="搜索标题、提示词、标签…"
              />
              <button
                type="button"
                className="ml-btn"
                data-testid="ml-rescan-btn"
                disabled={rescanning}
                onClick={handleRescan}
              >
                {rescanning ? '扫描中…' : '↻ 扫描本地'}
              </button>
              <button
                type="button"
                className="ml-btn ml-btn--primary"
                data-testid="ml-add-btn"
                onClick={() => setAddOpen(true)}
              >
                + 新增素材
              </button>
            </div>
          </div>

          {/* Source Collection Pills */}
          {sources.length > 0 && kind !== 'listing' && (
            <div className="ml-source-pills" role="tablist" aria-label="素材来源">
              <button
                type="button"
                className="ml-source-pill"
                data-testid="ml-source-pill-all"
                data-active={source === 'all' ? 'true' : undefined}
                onClick={() => {
                  setSource('all')
                  setCategory('all')
                  setVisibleLimit(PAGE_BATCH)
                }}
              >
                全部来源
              </button>
              {sources.map((src) => (
                <button
                  key={src.id}
                  type="button"
                  className="ml-source-pill"
                  data-testid={`ml-source-pill-${src.id}`}
                  data-active={source === src.id ? 'true' : undefined}
                  onClick={() => {
                    setSource(src.id)
                    setCategory('all')
                    setVisibleLimit(PAGE_BATCH)
                  }}
                >
                  <span>{src.label}</span>
                  <em>{src.count}</em>
                </button>
              ))}
            </div>
          )}

          {/* Editorial Header (modeled on OpenGame StudioCommunityShowcase / ModelShowcaseGallery) */}
          <header className="ml-editorial-header">
            <div className="ml-editorial-main">
              <div className="ml-editorial-title-block">
                <div className="ml-editorial-heading-row">
                  <h1>{headerTitle}</h1>
                  <span className="ml-spec-pill">规范目录 materials/ · Schema v1</span>
                </div>
                <p>{headerSummary}</p>
              </div>

              {categories.length > 1 && kind !== 'listing' && (
                <div className="ml-editorial-controls">
                  <div ref={tabsRef} className="ml-editorial-tabs" role="tablist" aria-label="素材分类">
                    <button
                      type="button"
                      role="tab"
                      className="ml-editorial-tab"
                      data-testid="ml-category-tab-all"
                      data-active={category === 'all' ? 'true' : undefined}
                      aria-selected={category === 'all'}
                      onClick={() => {
                        setCategory('all')
                        setVisibleLimit(PAGE_BATCH)
                      }}
                    >
                      全部
                    </button>
                    {visibleCategories.map((cat) => (
                      <button
                        key={cat.id}
                        type="button"
                        role="tab"
                        className="ml-editorial-tab"
                        data-testid={`ml-category-tab-${cat.id}`}
                        data-active={category === cat.id ? 'true' : undefined}
                        aria-selected={category === cat.id}
                        onClick={() => {
                          setCategory(cat.id)
                          setVisibleLimit(PAGE_BATCH)
                        }}
                      >
                        {cat.label} ({cat.count})
                      </button>
                    ))}
                    {categories.length > 9 && (
                      <button
                        type="button"
                        className="ml-editorial-tab"
                        onClick={() => setShowAllCats((v) => !v)}
                      >
                        {showAllCats ? '收起分类' : `+${categories.length - 9} 更多`}
                      </button>
                    )}
                    <span
                      className="ml-editorial-indicator"
                      aria-hidden="true"
                      data-ready={tabIndicator.ready ? 'true' : undefined}
                      style={{
                        width: `${tabIndicator.width}px`,
                        transform: `translate3d(${tabIndicator.left}px, ${tabIndicator.top}px, 0)`,
                        opacity: tabIndicator.width > 0 ? 1 : 0,
                      }}
                    />
                  </div>
                </div>
              )}
            </div>
          </header>

          {toast && <div className="ml-toast" data-testid="ml-toast">{toast}</div>}
          {error && <div className="ml-error" role="alert" data-testid="ml-error">{error}</div>}

          {/* Main Showcase Masonry */}
          <section ref={showcaseRef} className="ml-showcase" aria-label={headerTitle}>
            {kind === 'listing' ? (
              <div className="ml-empty" data-testid="ml-listing-deferred">
                <strong>Listing 素材库已预留规范接口</strong>
                <p>
                  Listing 工作台尚在建设中。遵循 <code>materials/listings/&lt;id&gt;/material.json</code> 规范的素材包将在工作台就绪后自动接入。
                </p>
              </div>
            ) : loading && items.length === 0 ? (
              <div className="ml-empty" data-testid="ml-loading">正在加载本地素材库…</div>
            ) : visibleItems.length > 0 ? (
              <>
                <div className="ml-masonry" data-testid="ml-masonry">
                  {masonryColumns.map((col, colIdx) => (
                    <div key={colIdx} className="ml-masonry-col">
                      {col.map((item, rowIdx) => (
                        <MaterialCard
                          key={item.id}
                          item={item}
                          eager={rowIdx < 4}
                          callQuery={callQuery}
                          onOpen={(selected) => setActiveItemId(selected.id)}
                          onRemix={(selected) => handleRemix(selected)}
                        />
                      ))}
                    </div>
                  ))}
                </div>
                {visibleItems.length < items.length && (
                  <div className="ml-load-more">
                    <button
                      type="button"
                      className="ml-btn"
                      data-testid="ml-load-more"
                      onClick={() => setVisibleLimit((v) => v + PAGE_BATCH)}
                    >
                      加载更多（已显示 {visibleItems.length} / {items.length}）
                    </button>
                  </div>
                )}
              </>
            ) : (
              <div className="ml-empty" data-testid="ml-empty">
                <strong>暂无匹配的素材</strong>
                <p>
                  可点击右上角「+ 新增素材」上传，或将符合规范的素材目录拷贝至 <code>materials/images/</code> 或 <code>materials/videos/</code> 后点击「扫描本地」。
                </p>
              </div>
            )}
          </section>
        </div>

        <MaterialLightbox
          item={activeItem}
          index={activeIndex}
          total={items.length}
          callQuery={callQuery}
          onClose={() => setActiveItemId(null)}
          onStep={(delta) => {
            if (items.length <= 1 || activeIndex < 0) return
            const next = (activeIndex + delta + items.length) % items.length
            setActiveItemId(items[next].id)
          }}
          onRemix={(selected, promptText) => {
            setActiveItemId(null)
            handleRemix(selected, promptText)
          }}
          onDelete={handleDelete}
        />

        <AddMaterialModal
          open={addOpen}
          callEffect={callEffect}
          onClose={() => setAddOpen(false)}
          onCreated={async (res) => {
            await loadCatalog({ kind, source, category, query: searchQuery })
            const title = res?.created?.titleZh || res?.created?.title || '新素材'
            setToast(`已新增素材「${title}」`)
            setTimeout(() => setToast(''), 2600)
          }}
        />
      </div>
    )
  }
}
