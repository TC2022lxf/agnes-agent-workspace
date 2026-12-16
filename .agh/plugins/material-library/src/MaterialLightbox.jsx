import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { loadMaterialMediaUrl } from './media-cache.js'
import { materialKindRegistry } from './registry.js'

export function MaterialLightbox({
  item,
  index,
  total,
  callQuery,
  onClose,
  onStep,
  onRemix,
  onDelete,
}) {
  const [coverUrl, setCoverUrl] = useState('')
  const [videoUrl, setVideoUrl] = useState('')
  const [refUrls, setRefUrls] = useState([])
  const [stageView, setStageView] = useState('result')
  const [promptText, setPromptText] = useState('')
  const [copied, setCopied] = useState(false)
  const [deleting, setDeleting] = useState(false)

  useEffect(() => {
    if (!item) return undefined
    setPromptText(item.inputs?.promptZh || item.inputs?.prompt || '')
    setCopied(false)
    setStageView('result')
    setCoverUrl('')
    setVideoUrl('')
    setRefUrls([])

    const ac = new AbortController()
    let cancelled = false
    const refs = Array.isArray(item.inputPaths) ? item.inputPaths : []
    if (refs.length > 0) {
      Promise.all(
        refs.map((p) =>
          loadMaterialMediaUrl(callQuery, p, { preview: true, priority: 'high', signal: ac.signal })
            .then((url) => ({ path: p, url }))
            .catch(() => ({ path: p, url: '' })),
        ),
      ).then((rows) => {
        if (!cancelled) setRefUrls(rows)
      })
    }
    const coverTarget = item.coverPath || item.thumbPath
    if (coverTarget) {
      loadMaterialMediaUrl(callQuery, coverTarget, { preview: false, priority: 'high', signal: ac.signal })
        .then((u) => {
          if (!cancelled && u) setCoverUrl(u)
        })
        .catch(() => {})
    }
    if (item.kind === 'video' && item.videoPath) {
      loadMaterialMediaUrl(callQuery, item.videoPath, { preview: false, priority: 'normal', signal: ac.signal })
        .then((u) => {
          if (!cancelled && u) setVideoUrl(u)
        })
        .catch(() => {})
    }
    return () => {
      cancelled = true
      ac.abort()
    }
  }, [callQuery, item])

  useEffect(() => {
    if (!item) return undefined
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
        return
      }
      const tag = event.target?.tagName
      if (tag === 'TEXTAREA' || tag === 'INPUT') return
      if (event.key === 'ArrowLeft') {
        event.preventDefault()
        onStep(-1)
      } else if (event.key === 'ArrowRight') {
        event.preventDefault()
        onStep(1)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [item, onClose, onStep])

  if (!item) return null

  const kindSpec = materialKindRegistry.get(item.kind)
  const title = item.titleZh || item.title
  const canCycle = total > 1
  const hasImageRefs = item.kind === 'image' && refUrls.length > 0
  const activeRefIdx = stageView.startsWith('ref-') ? Number(stageView.slice(4)) : -1
  const activeRef = activeRefIdx >= 0 ? refUrls[activeRefIdx] : null

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(promptText)
      setCopied(true)
      setTimeout(() => setCopied(false), 1800)
    } catch {
      // clipboard unavailable in headless contexts
    }
  }

  const handleDelete = async () => {
    if (!onDelete || deleting) return
    setDeleting(true)
    try {
      await onDelete(item)
      onClose()
    } catch {
      // keep dialog open; parent surfaces error banner
    } finally {
      setDeleting(false)
    }
  }

  return createPortal(
    <div
      className="ml-lightbox-backdrop"
      data-testid="ml-lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        className="ml-lightbox-shell"
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose()
        }}
      >
        {canCycle && (
          <button
            type="button"
            className="ml-lightbox-nav"
            aria-label="上一个素材"
            onClick={() => onStep(-1)}
          >
            ‹
          </button>
        )}

        <div className="ml-lightbox">
          {coverUrl && <img className="ml-lightbox-aura" src={coverUrl} alt="" aria-hidden="true" />}
          <div className="ml-lightbox-stage">
            {hasImageRefs && stageView === 'compare' ? (
              <div className="ml-lightbox-compare" data-testid="ml-lightbox-compare">
                <div className="ml-lightbox-compare-card">
                  <span className="ml-lightbox-stage-pill">
                    {refUrls.length > 1 ? '参考 1 · 底图' : '底图 / 输入参考'}
                  </span>
                  {refUrls[0]?.url ? (
                    <img data-testid="ml-lightbox-compare-ref" src={refUrls[0].url} alt="输入参考" />
                  ) : (
                    <div className="ml-lightbox-loading">加载参考图…</div>
                  )}
                </div>
                <div className="ml-lightbox-compare-card">
                  <span className="ml-lightbox-stage-pill is-result">完成图 / 生成结果</span>
                  {coverUrl ? (
                    <img data-testid="ml-lightbox-compare-result" src={coverUrl} alt={title} />
                  ) : (
                    <div className="ml-lightbox-loading">加载成片…</div>
                  )}
                </div>
              </div>
            ) : (
              <div
                className="ml-lightbox-media"
                data-portrait={item.aspectRatio < 0.85 && !activeRef ? 'true' : undefined}
                style={{ aspectRatio: activeRef ? undefined : String(item.aspectRatio || 1) }}
              >
                {item.kind === 'video' && videoUrl ? (
                  <video
                    key={videoUrl}
                    data-testid="ml-lightbox-video"
                    src={videoUrl}
                    poster={coverUrl || undefined}
                    controls
                    autoPlay
                    loop
                    muted
                    playsInline
                  />
                ) : activeRef ? (
                  <>
                    <span className="ml-lightbox-stage-pill">
                      {`输入参考 ${activeRefIdx + 1} / ${refUrls.length}`}
                    </span>
                    {activeRef.url ? (
                      <img data-testid="ml-lightbox-ref-stage" src={activeRef.url} alt={`参考图 ${activeRefIdx + 1}`} />
                    ) : (
                      <div className="ml-lightbox-loading">正在加载参考图…</div>
                    )}
                  </>
                ) : coverUrl ? (
                  <>
                    {hasImageRefs && <span className="ml-lightbox-stage-pill is-result">完成图</span>}
                    <img data-testid="ml-lightbox-image" src={coverUrl} alt={title} />
                  </>
                ) : (
                  <div className="ml-lightbox-loading">正在加载高清素材…</div>
                )}
              </div>
            )}

            {hasImageRefs && (
              <div className="ml-lightbox-view-tabs" data-testid="ml-lightbox-view-tabs" role="tablist" aria-label="视图切换">
                <button
                  type="button"
                  role="tab"
                  data-testid="ml-lightbox-view-result"
                  aria-selected={stageView === 'result'}
                  data-active={stageView === 'result' ? 'true' : undefined}
                  onClick={() => setStageView('result')}
                >
                  成片结果
                </button>
                <button
                  type="button"
                  role="tab"
                  data-testid="ml-lightbox-view-compare"
                  aria-selected={stageView === 'compare'}
                  data-active={stageView === 'compare' ? 'true' : undefined}
                  onClick={() => setStageView('compare')}
                >
                  左右对比
                </button>
                {refUrls.map((ref, idx) => (
                  <button
                    key={ref.path}
                    type="button"
                    role="tab"
                    data-testid={`ml-lightbox-view-ref-${idx}`}
                    aria-selected={stageView === `ref-${idx}`}
                    data-active={stageView === `ref-${idx}` ? 'true' : undefined}
                    onClick={() => setStageView(`ref-${idx}`)}
                  >
                    {refUrls.length === 1 ? '底图参考' : `参考 ${idx + 1}`}
                  </button>
                ))}
              </div>
            )}
          </div>

          <aside className="ml-lightbox-panel">
            <div className="ml-lightbox-top">
              <span className="ml-lightbox-index">
                {String(index + 1).padStart(2, '0')} / {String(total).padStart(2, '0')}
              </span>
              <div className="ml-lightbox-top-actions">
                {canCycle && (
                  <>
                    <button type="button" className="ml-lightbox-icon-btn" aria-label="上一个" onClick={() => onStep(-1)}>
                      ‹
                    </button>
                    <button type="button" className="ml-lightbox-icon-btn" aria-label="下一个" onClick={() => onStep(1)}>
                      ›
                    </button>
                  </>
                )}
                <button
                  type="button"
                  className="ml-lightbox-icon-btn"
                  data-testid="ml-lightbox-close"
                  aria-label="关闭预览"
                  onClick={onClose}
                >
                  ×
                </button>
              </div>
            </div>

            <div className="ml-lightbox-heading">
              <h2>{title}</h2>
              <div className="ml-lightbox-chips">
                <span>{item.source?.label || item.source?.collection}</span>
                <span>{item.categoryLabel}</span>
                <span>{item.ratioLabel}</span>
                {item.kind === 'video' && item.durationSec ? <span>{Math.round(item.durationSec)}s</span> : null}
                {item.resolution ? <span>{item.resolution}</span> : null}
              </div>
            </div>

            {refUrls.length > 0 && (
              <div className="ml-lightbox-refs" data-testid="ml-lightbox-refs">
                <div className="ml-lightbox-section-head">
                  <span>输入参考图 ({refUrls.length})</span>
                  {item.kind === 'image' && (
                    <span className="ml-lightbox-refs-hint">点击放大 / 对比</span>
                  )}
                </div>
                <div className="ml-lightbox-ref-grid">
                  {refUrls.map((ref, idx) => {
                    const isSelected = stageView === `ref-${idx}`
                    return (
                      <button
                        key={ref.path}
                        type="button"
                        className="ml-lightbox-ref-item"
                        data-testid={`ml-lightbox-ref-btn-${idx}`}
                        data-active={isSelected ? 'true' : undefined}
                        title={ref.path}
                        onClick={() => {
                          if (item.kind !== 'image') return
                          setStageView((prev) => (prev === `ref-${idx}` ? 'result' : `ref-${idx}`))
                        }}
                      >
                        {ref.url ? <img src={ref.url} alt={`参考图 ${idx + 1}`} /> : <span>…</span>}
                        <em className="ml-lightbox-ref-label">
                          {refUrls.length === 1 ? '底图' : `图${idx + 1}`}
                        </em>
                      </button>
                    )
                  })}
                </div>
              </div>
            )}

            <div className="ml-lightbox-prompt-box">
              <div className="ml-lightbox-section-head">
                <span>输入提示词 / 配方</span>
                <button type="button" className="ml-lightbox-copy-btn" onClick={handleCopy}>
                  {copied ? '已复制' : '复制'}
                </button>
              </div>
              <textarea
                className="ml-lightbox-prompt"
                data-testid="ml-lightbox-prompt"
                rows={6}
                value={promptText}
                onChange={(e) => setPromptText(e.target.value)}
                placeholder="输入或微调该素材的提示词…"
              />
            </div>

            <div className="ml-lightbox-meta-path" title={item.bundleDir}>
              <span>素材目录：</span>
              <code>{item.bundleDir}</code>
            </div>

            <div className="ml-lightbox-actions">
              <button
                type="button"
                className="ml-lightbox-cta"
                data-testid="ml-lightbox-remix"
                disabled={!kindSpec?.remixSupported}
                onClick={() => onRemix(item, promptText)}
              >
                <span>{kindSpec?.remixLabelZh || '做同款'}</span>
                <span>↗</span>
              </button>
              {onDelete && (
                <button
                  type="button"
                  className="ml-lightbox-delete"
                  data-testid="ml-lightbox-delete"
                  disabled={deleting}
                  onClick={handleDelete}
                >
                  {deleting ? '删除中…' : '删除素材'}
                </button>
              )}
            </div>
          </aside>
        </div>

        {canCycle && (
          <button
            type="button"
            className="ml-lightbox-nav"
            aria-label="下一个素材"
            onClick={() => onStep(1)}
          >
            ›
          </button>
        )}
      </div>
    </div>,
    document.body,
  )
}
