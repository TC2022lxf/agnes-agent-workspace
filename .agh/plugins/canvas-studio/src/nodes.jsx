import { Handle, NodeResizer, Position } from '@xyflow/react'
import React from 'react'
import { listingDraftIdFromPath } from './listing-link.js'
import { formatByteSize } from './asset-cache.js'

function LineageHandles({ visible }) {
  const cls = visible ? 'cs-handle cs-handle--visible' : 'cs-handle'
  return (
    <>
      <Handle type="target" position={Position.Left} className={cls} />
      <Handle type="source" position={Position.Right} className={cls} />
    </>
  )
}

export function ImageArtboardNode({ id, data, selected }) {
  const displaySrc = data.thumbSrc
  const badge = data.badge
  const showHandles = Boolean(data.showLineage || selected)
  const meta = data.imageMeta
  const dimsText =
    meta?.width && meta?.height
      ? `${meta.width}×${meta.height}`
      : data.naturalWidth && data.naturalHeight
        ? `${data.naturalWidth}×${data.naturalHeight}`
        : null

  return (
    <div
      className={`cs-artboard cs-artboard--image${selected ? ' is-selected' : ''}`}
      data-testid={`canvas-node-${id}`}
      data-node-kind="image"
    >
      <NodeResizer
        isVisible={selected}
        minWidth={200}
        minHeight={200}
        lineClassName="cs-resizer-line"
        handleClassName="cs-resizer-handle"
      />
      <LineageHandles visible={showHandles} />
      <div className="cs-artboard__header">
        <div className="cs-artboard__title-wrap">
          <span className="cs-artboard__icon" aria-hidden="true">
            🖼
          </span>
          <span className="cs-artboard__title" title={data.title}>
            {data.title}
          </span>
          {badge ? <span className="cs-badge">{badge}</span> : null}
        </div>
        <div className="cs-artboard__actions nodrag">
          {data.path ? (
            <>
              <button
                type="button"
                className="cs-icon-btn"
                title={data.t('canvas.studio.expand')}
                data-testid={`canvas-expand-${id}`}
                onClick={(e) => {
                  e.stopPropagation()
                  data.onExpand?.(id)
                }}
              >
                ⤢
              </button>
              <button
                type="button"
                className="cs-icon-btn"
                title={data.t('canvas.studio.downloadOriginal')}
                data-testid={`canvas-download-${id}`}
                onClick={(e) => {
                  e.stopPropagation()
                  data.onDownload?.(id)
                }}
              >
                ⬇
              </button>
            </>
          ) : null}
          <button
            type="button"
            className="cs-icon-btn cs-icon-btn--danger"
            title={data.t('canvas.studio.deleteSelected')}
            data-testid={`canvas-delete-${id}`}
            onClick={(e) => {
              e.stopPropagation()
              data.onDelete?.(id)
            }}
          >
            ×
          </button>
        </div>
      </div>
      <div className="cs-artboard__media">
        {displaySrc ? (
          <img src={displaySrc} alt={data.title} draggable={false} className="cs-artboard__img" />
        ) : (
          <div className="cs-artboard__placeholder">
            <span>{data.path ? data.t('canvas.studio.loadingPreview') : 'No image'}</span>
          </div>
        )}
      </div>
      <div className="cs-artboard__footer" title={data.path || ''}>
        <span className="cs-artboard__path">{data.path || ''}</span>
        {dimsText || meta?.bytes ? (
          <span className="cs-artboard__dims">
            {[dimsText, meta?.bytes ? formatByteSize(meta.bytes) : null].filter(Boolean).join(' · ')}
          </span>
        ) : null}
      </div>
    </div>
  )
}

export function HtmlArtboardNode({ id, data, selected }) {
  const [interactive, setInteractive] = React.useState(false)
  const [mobile, setMobile] = React.useState(false)
  const htmlDoc = data.htmlDoc
  const showHandles = Boolean(data.showLineage || selected)

  return (
    <div
      className={`cs-artboard cs-artboard--html${selected ? ' is-selected' : ''}`}
      data-testid={`canvas-node-${id}`}
      data-node-kind="html"
    >
      <NodeResizer
        isVisible={selected}
        minWidth={280}
        minHeight={260}
        lineClassName="cs-resizer-line"
        handleClassName="cs-resizer-handle"
      />
      <LineageHandles visible={showHandles} />
      <div className="cs-artboard__header">
        <div className="cs-artboard__title-wrap">
          <span className="cs-artboard__icon" aria-hidden="true">
            🌐
          </span>
          <span className="cs-artboard__title" title={data.title}>
            {data.title}
          </span>
          {data.badge ? <span className="cs-badge cs-badge--brand">{data.badge}</span> : null}
        </div>
        <div className="cs-artboard__actions nodrag">
          <button
            type="button"
            className={`cs-mini-btn${mobile ? ' is-active' : ''}`}
            onClick={(e) => {
              e.stopPropagation()
              setMobile((v) => !v)
            }}
          >
            {mobile ? '390px' : 'Desktop'}
          </button>
          <button
            type="button"
            className={`cs-mini-btn${interactive ? ' is-active' : ''}`}
            onClick={(e) => {
              e.stopPropagation()
              setInteractive((v) => !v)
            }}
          >
            {interactive ? data.t('canvas.studio.dragCard') : data.t('canvas.studio.interactPage')}
          </button>
          {listingDraftIdFromPath(data.path) ? (
            <button
              type="button"
              className="cs-mini-btn"
              data-testid={`canvas-open-listing-${id}`}
              onClick={(e) => {
                e.stopPropagation()
                data.onOpenListing?.(data.path)
              }}
            >
              商品视图
            </button>
          ) : null}
          <button
            type="button"
            className="cs-icon-btn"
            title={data.t('canvas.studio.expand')}
            data-testid={`canvas-expand-${id}`}
            onClick={(e) => {
              e.stopPropagation()
              data.onExpand?.(id)
            }}
          >
            ⤢
          </button>
          <button
            type="button"
            className="cs-icon-btn cs-icon-btn--danger"
            title={data.t('canvas.studio.deleteSelected')}
            data-testid={`canvas-delete-${id}`}
            onClick={(e) => {
              e.stopPropagation()
              data.onDelete?.(id)
            }}
          >
            ×
          </button>
        </div>
      </div>
      <div className={`cs-artboard__iframe-wrap${interactive ? ' nodrag nowheel' : ''}`}>
        {htmlDoc ? (
          <iframe
            title={data.title}
            sandbox="allow-same-origin"
            srcDoc={htmlDoc}
            className="cs-artboard__iframe"
            style={{
              width: mobile ? '390px' : '100%',
              pointerEvents: interactive ? 'auto' : 'none',
            }}
          />
        ) : (
          <div className="cs-artboard__placeholder">
            <span>{data.path || 'HTML preview unavailable'}</span>
          </div>
        )}
      </div>
    </div>
  )
}

export function NoteArtboardNode({ id, data, selected }) {
  const [editing, setEditing] = React.useState(false)
  const [titleDraft, setTitleDraft] = React.useState(data.title || '')
  const [contentDraft, setContentDraft] = React.useState(data.content || '')
  const showHandles = Boolean(data.showLineage || selected)

  React.useEffect(() => {
    setTitleDraft(data.title || '')
    setContentDraft(data.content || '')
  }, [data.title, data.content])

  const commit = () => {
    setEditing(false)
    data.onUpdateNote?.(id, { title: titleDraft.trim() || 'Note', content: contentDraft })
  }

  const toneClass = data.color === 'amber' ? ' cs-artboard--amber' : ''

  return (
    <div
      className={`cs-artboard cs-artboard--note${toneClass}${selected ? ' is-selected' : ''}`}
      data-testid={`canvas-node-${id}`}
      data-node-kind="note"
      onDoubleClick={() => setEditing(true)}
    >
      <NodeResizer
        isVisible={selected}
        minWidth={220}
        minHeight={150}
        lineClassName="cs-resizer-line"
        handleClassName="cs-resizer-handle"
      />
      <LineageHandles visible={showHandles} />
      <div className="cs-artboard__header">
        <div className="cs-artboard__title-wrap">
          <span className="cs-artboard__icon" aria-hidden="true">
            📝
          </span>
          {editing ? (
            <input
              className="cs-note-title-input nodrag"
              value={titleDraft}
              onChange={(e) => setTitleDraft(e.target.value)}
            />
          ) : (
            <span className="cs-artboard__title" title={data.title}>
              {data.title}
            </span>
          )}
          {data.badge ? <span className="cs-badge">{data.badge}</span> : null}
        </div>
        <div className="cs-artboard__actions nodrag">
          <button
            type="button"
            className="cs-mini-btn"
            data-testid={`canvas-edit-note-${id}`}
            onClick={(e) => {
              e.stopPropagation()
              if (editing) commit()
              else setEditing(true)
            }}
          >
            {editing ? data.t('canvas.studio.doneEdit') : data.t('canvas.studio.editNote')}
          </button>
          <button
            type="button"
            className="cs-icon-btn cs-icon-btn--danger"
            title={data.t('canvas.studio.deleteSelected')}
            data-testid={`canvas-delete-${id}`}
            onClick={(e) => {
              e.stopPropagation()
              data.onDelete?.(id)
            }}
          >
            ×
          </button>
        </div>
      </div>
      <div className="cs-artboard__note-body nodrag nowheel">
        {editing ? (
          <textarea
            className="cs-note-textarea"
            value={contentDraft}
            onChange={(e) => setContentDraft(e.target.value)}
            onBlur={commit}
            autoFocus
          />
        ) : (
          <pre className="cs-note-preview">{data.content || 'Double-click to edit…'}</pre>
        )}
      </div>
    </div>
  )
}

export function GroupFrameNode({ id, data, selected }) {
  const [editing, setEditing] = React.useState(false)
  const [titleDraft, setTitleDraft] = React.useState(data.title || 'Group')

  React.useEffect(() => {
    setTitleDraft(data.title || 'Group')
  }, [data.title])

  const commit = () => {
    setEditing(false)
    data.onUpdateNote?.(id, { title: titleDraft.trim() || 'Group' })
  }

  return (
    <div
      className={`cs-group${selected ? ' is-selected' : ''}`}
      data-testid={`canvas-node-${id}`}
      data-node-kind="group"
    >
      <NodeResizer
        isVisible={selected}
        minWidth={300}
        minHeight={220}
        lineClassName="cs-resizer-line"
        handleClassName="cs-resizer-handle"
      />
      <div className="cs-group__label-bar">
        {editing ? (
          <input
            className="cs-note-title-input nodrag"
            value={titleDraft}
            onChange={(e) => setTitleDraft(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commit()
            }}
            autoFocus
          />
        ) : (
          <span className="cs-group__title" onDoubleClick={() => setEditing(true)}>
            {data.title}
          </span>
        )}
        {data.badge ? <span className="cs-badge cs-badge--brand">{data.badge}</span> : null}
        <button
          type="button"
          className="cs-icon-btn cs-icon-btn--danger nodrag"
          title={data.t('canvas.studio.deleteSelected')}
          onClick={(e) => {
            e.stopPropagation()
            data.onDelete?.(id)
          }}
        >
          ×
        </button>
      </div>
    </div>
  )
}

export const CANVAS_NODE_TYPES = {
  image: React.memo(ImageArtboardNode),
  html: React.memo(HtmlArtboardNode),
  note: React.memo(NoteArtboardNode),
  group: React.memo(GroupFrameNode),
}
