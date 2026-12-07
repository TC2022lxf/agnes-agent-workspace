import { type ClientContext, type DeliverableRecord, DeliverablesStore } from '@agnes/web-client'
import {
  Button,
  EmptyState,
  Icon,
  IconButton,
  Segmented,
  SettingsInput,
  SettingsTextArea,
  StatusMessage,
} from '@agnes/web-ui'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { CanvasStage } from './canvas-stage.js'
import { designViewCatalog } from './locales.js'
import {
  compileDesignEditPrompt,
  compositeAnnotatedImage,
  type DesignAnnotation,
  type DesignImageItem,
  type DesignReferenceImage,
  encodeUploadedImage,
  readCanvasThemeColors,
} from './prompt-compiler.js'

export { compileDesignEditPrompt } from './prompt-compiler.js'

const RASTER_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp'])

type SelectionPayload = {
  readonly artifact?: { readonly sha256?: string; readonly size?: number; readonly mime?: string }
  readonly name?: string
  readonly savedPath?: string
  readonly laneId?: string
  readonly ts?: number
}

function toDesignImages(files: readonly DeliverableRecord[]): DesignImageItem[] {
  const seen = new Set<string>()
  const out: DesignImageItem[] = []
  for (const file of files) {
    if (!RASTER_MIMES.has(file.artifact.mime)) continue
    if (seen.has(file.artifact.sha256)) continue
    seen.add(file.artifact.sha256)
    out.push({
      id: file.id,
      name: file.name,
      laneId: file.laneId,
      artifact: file.artifact,
      seq: file.seq,
    })
  }
  return out
}

function useSessionImagePreview(
  ctx: ClientContext,
  item: { readonly laneId: string; readonly artifact: DesignImageItem['artifact'] } | undefined,
): { readonly url: string | undefined; readonly error: string | undefined } {
  const [url, setUrl] = useState<string | undefined>()
  const [error, setError] = useState<string | undefined>()
  const sha = item?.artifact.sha256
  const size = item?.artifact.size
  const mime = item?.artifact.mime
  const laneId = item?.laneId

  useEffect(() => {
    let active = true
    let releaseFn: (() => void) | undefined
    setUrl(undefined)
    setError(undefined)
    if (!sha || size === undefined || !mime) return undefined
    void ctx.resources.images
      .load({ laneId: laneId || 'main', artifact: { sha256: sha, size, mime } })
      .then((res) => {
        if (!active) {
          res.release()
          return
        }
        releaseFn = res.release
        setUrl(res.url)
      })
      .catch((err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : String(err))
      })
    return () => {
      active = false
      releaseFn?.()
    }
  }, [ctx.resources.images, sha, size, mime, laneId])

  return { url, error }
}

function SessionThumb({
  ctx,
  item,
  selected,
  onSelect,
}: {
  readonly ctx: ClientContext
  readonly item: DesignImageItem
  readonly selected: boolean
  readonly onSelect: () => void
}) {
  const { url } = useSessionImagePreview(ctx, item)
  return (
    <Button
      size="small"
      type={selected ? 'primary' : 'default'}
      className="agnes-dv-thumb-btn"
      data-selected={selected ? 'true' : 'false'}
      data-testid="design-view-thumb"
      title={item.savedPath || item.name}
      aria-label={item.name}
      onClick={onSelect}
    >
      {url ? (
        <img src={url} alt={item.name} className="agnes-dv-thumb-img" />
      ) : (
        <span className="agnes-dv-thumb-fallback">{item.name}</span>
      )}
    </Button>
  )
}

export function apply(ctx: ClientContext) {
  const store = new DeliverablesStore(ctx.agnes, ctx.session)
  const offLocale = ctx.locale.register('design-view', designViewCatalog)

  function DesignViewPanel({ context }: { readonly context?: { readonly selection?: unknown } }) {
    useSyncExternalStore(ctx.locale.subscribe, ctx.locale.getSnapshot)
    const readiness = useSyncExternalStore(ctx.session.readiness.subscribe, ctx.session.readiness.getSnapshot)
    const t = useCallback((key: string) => ctx.locale.t(`design-view.${key}`), [])

    if (!readiness.sessionId || readiness.status !== 'ready') {
      return (
        <section className="agnes-dv-panel" data-testid="design-view-panel">
          <EmptyState icon={<Icon name="pencil" />} title={t('emptyTitle')} description={t('noSession')} />
        </section>
      )
    }

    return <LoadedDesignPanel key={readiness.sessionId} sessionId={readiness.sessionId} context={context} />
  }

  function LoadedDesignPanel({
    sessionId,
    context,
  }: {
    readonly sessionId: string
    readonly context?: { readonly selection?: unknown } | undefined
  }) {
    const deliverables = useSyncExternalStore(store.subscribe, store.getSnapshot)
    const locale = ctx.locale.locale
    const t = useCallback((key: string) => ctx.locale.t(`design-view.${key}`), [])

    const [mode, setMode] = useState<'pin' | 'box'>('pin')
    const [activeSha, setActiveSha] = useState<string | undefined>()
    const [externalItems, setExternalItems] = useState<readonly DesignImageItem[]>([])
    const [annotations, setAnnotations] = useState<readonly DesignAnnotation[]>([])
    const [activeMarkId, setActiveMarkId] = useState<number | undefined>()
    const [overallNote, setOverallNote] = useState('')
    const [references, setReferences] = useState<readonly DesignReferenceImage[]>([])
    const [showSessionPicker, setShowSessionPicker] = useState(false)
    const [compareMode, setCompareMode] = useState(false)
    const [compareSha, setCompareSha] = useState<string | undefined>()
    const [sending, setSending] = useState(false)
    const [error, setError] = useState<string | undefined>()
    const [notice, setNotice] = useState<string | undefined>()
    const stageImageRef = useRef<HTMLImageElement | null>(null)
    const fileInputRef = useRef<HTMLInputElement | null>(null)
    const lastSelectionTs = useRef<number | undefined>()

    // Honor incoming navigation selection from chat's "Edit" button.
    useEffect(() => {
      const sel = context?.selection as SelectionPayload | undefined
      const sha = sel?.artifact?.sha256
      if (!sha || !sel?.artifact?.mime || sel.artifact.size === undefined) return
      if (sel.ts !== undefined && sel.ts === lastSelectionTs.current) return
      lastSelectionTs.current = sel.ts
      const nextItem: DesignImageItem = {
        id: `sel:${sha}`,
        name: sel.name || 'image.png',
        ...(sel.savedPath ? { savedPath: sel.savedPath } : {}),
        laneId: sel.laneId || 'main',
        artifact: {
          sha256: sha,
          size: sel.artifact.size,
          mime: sel.artifact.mime,
        },
      }
      setExternalItems((prev) => {
        const filtered = prev.filter((item) => item.artifact.sha256 !== sha)
        return [...filtered, nextItem]
      })
      setActiveSha(sha)
      setCompareMode(false)
      setNotice(undefined)
      setError(undefined)
    }, [context?.selection])

    const images = useMemo(() => {
      const base = deliverables.sessionId === sessionId ? toDesignImages(deliverables.files) : []
      const bySha = new Map<string, DesignImageItem>()
      for (const item of base) bySha.set(item.artifact.sha256, item)
      for (const ext of externalItems) {
        const existing = bySha.get(ext.artifact.sha256)
        bySha.set(
          ext.artifact.sha256,
          existing ? { ...existing, ...(ext.savedPath ? { savedPath: ext.savedPath } : {}) } : ext,
        )
      }
      return [...bySha.values()]
    }, [deliverables.files, deliverables.sessionId, sessionId, externalItems])

    const activeImage = useMemo(() => {
      if (!images.length) return undefined
      return images.find((item) => item.artifact.sha256 === activeSha) ?? images.at(-1)
    }, [images, activeSha])

    const otherImages = useMemo(
      () => images.filter((item) => item.artifact.sha256 !== activeImage?.artifact.sha256),
      [images, activeImage?.artifact.sha256],
    )

    const compareImage = useMemo(() => {
      if (!otherImages.length) return undefined
      return otherImages.find((item) => item.artifact.sha256 === compareSha) ?? otherImages.at(-1)
    }, [otherImages, compareSha])

    const { url: activeUrl, error: previewError } = useSessionImagePreview(ctx, activeImage)
    const { url: compareUrl } = useSessionImagePreview(ctx, compareMode ? compareImage : undefined)

    const nextMarkId = useMemo(
      () => annotations.reduce((max, item) => Math.max(max, item.id), 0) + 1,
      [annotations],
    )

    const addPin = (x: number, y: number) => {
      const id = nextMarkId
      setAnnotations((prev) => [...prev, { id, kind: 'pin', x, y, note: '' }])
      setActiveMarkId(id)
      setNotice(undefined)
      setError(undefined)
    }

    const addBox = (x: number, y: number, w: number, h: number) => {
      const id = nextMarkId
      setAnnotations((prev) => [...prev, { id, kind: 'box', x, y, w, h, note: '' }])
      setActiveMarkId(id)
      setNotice(undefined)
      setError(undefined)
    }

    const handleUploadRef = async (event: React.ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0]
      event.target.value = ''
      if (!file) return
      try {
        const encoded = await encodeUploadedImage(file)
        setReferences((prev) => [
          ...prev,
          {
            id: `up:${Date.now()}:${file.name}`,
            source: 'upload',
            name: file.name,
            mimeType: encoded.mimeType,
            base64: encoded.base64,
            previewUrl: encoded.previewUrl,
          },
        ])
        setError(undefined)
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err))
      }
    }

    const handleSend = async () => {
      if (!activeImage || sending) return
      const hasNotes =
        annotations.some((item) => item.note.trim().length > 0) ||
        overallNote.trim().length > 0 ||
        references.length > 0
      if (!hasNotes) {
        setError(t('needInstruction'))
        return
      }
      setSending(true)
      setError(undefined)
      setNotice(undefined)
      try {
        let annotatedPreview: { readonly base64: string; readonly mimeType: string } | undefined
        if (annotations.length > 0 && stageImageRef.current) {
          const colors = readCanvasThemeColors(stageImageRef.current)
          annotatedPreview = compositeAnnotatedImage(stageImageRef.current, annotations, colors)
        }
        const blocks = compileDesignEditPrompt({
          target: activeImage,
          annotations,
          overallNote,
          references,
          annotatedPreview,
          locale,
        })
        await ctx.session.commands.prompt(blocks)
        setAnnotations([])
        setActiveMarkId(undefined)
        setOverallNote('')
        setReferences([])
        setNotice(t('sentNotice'))
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err))
      } finally {
        setSending(false)
      }
    }

    if (!activeImage) {
      return (
        <section className="agnes-dv-panel" data-testid="design-view-panel">
          <EmptyState
            icon={<Icon name="pencil" />}
            title={t('emptyTitle')}
            description={t('emptyDescription')}
          />
        </section>
      )
    }

    return (
      <section className="agnes-dv-panel" data-testid="design-view-panel" aria-label={t('title')}>
        <header className="agnes-dv-toolbar">
          <Segmented
            label={t('modeLabel')}
            value={mode}
            onChange={(value) => setMode(value)}
            options={[
              { value: 'pin', label: t('modePin'), testId: 'design-view-mode-pin' },
              { value: 'box', label: t('modeBox'), testId: 'design-view-mode-box' },
            ]}
          />
          <div className="agnes-dv-toolbar-actions">
            <Button
              size="small"
              disabled={annotations.length === 0 || sending}
              data-testid="design-view-undo"
              onClick={() => setAnnotations((prev) => prev.slice(0, -1))}
            >
              {t('undo')}
            </Button>
            <Button
              size="small"
              disabled={annotations.length === 0 || sending}
              data-testid="design-view-clear"
              onClick={() => {
                setAnnotations([])
                setActiveMarkId(undefined)
              }}
            >
              {t('clear')}
            </Button>
            {otherImages.length > 0 ? (
              <Button
                size="small"
                type={compareMode ? 'primary' : 'default'}
                data-testid="design-view-compare"
                onClick={() => setCompareMode((prev) => !prev)}
              >
                {compareMode ? t('compareActive') : t('compare')}
              </Button>
            ) : null}
          </div>
        </header>

        <div className="agnes-dv-scroll">
          {error ? <StatusMessage kind="error">{error}</StatusMessage> : null}
          {previewError ? <StatusMessage kind="error">{previewError}</StatusMessage> : null}
          {notice ? <StatusMessage kind="notice">{notice}</StatusMessage> : null}

          {compareMode && compareImage ? (
            <div className="agnes-dv-compare" data-testid="design-view-compare-pane">
              <div className="agnes-dv-compare-col">
                <span className="agnes-dv-compare-label">
                  {t('compareBefore')} · {compareImage.name}
                </span>
                {compareUrl ? (
                  <img src={compareUrl} alt={compareImage.name} className="agnes-dv-compare-img" />
                ) : (
                  <p className="agnes-dv-hint">{t('loadingImage')}</p>
                )}
              </div>
              <div className="agnes-dv-compare-col">
                <span className="agnes-dv-compare-label">
                  {t('compareCurrent')} · {activeImage.name}
                </span>
                {activeUrl ? (
                  <img src={activeUrl} alt={activeImage.name} className="agnes-dv-compare-img" />
                ) : (
                  <p className="agnes-dv-hint">{t('loadingImage')}</p>
                )}
              </div>
            </div>
          ) : activeUrl ? (
            <CanvasStage
              imageUrl={activeUrl}
              alt={activeImage.name}
              mode={mode}
              annotations={annotations}
              activeId={activeMarkId}
              hint={mode === 'pin' ? t('stageHintPin') : t('stageHintBox')}
              onAddPin={addPin}
              onAddBox={addBox}
              onSelectMark={setActiveMarkId}
              onImageReady={(img) => {
                stageImageRef.current = img
              }}
            />
          ) : (
            <p className="agnes-dv-hint">{t('loadingImage')}</p>
          )}

          {annotations.length > 0 ? (
            <div className="agnes-dv-section">
              <h4 className="agnes-dv-heading">{t('marksHeading')}</h4>
              <ul className="agnes-dv-marks-list">
                {annotations.map((mark) => (
                  <li
                    key={mark.id}
                    className="agnes-dv-mark-row"
                    data-active={activeMarkId === mark.id ? 'true' : 'false'}
                    data-testid="design-view-mark-row"
                  >
                    <span className="agnes-dv-mark-badge">{`#${mark.id}`}</span>
                    <SettingsInput
                      value={mark.note}
                      placeholder={t('markNotePlaceholder')}
                      data-testid={`design-view-mark-input-${mark.id}`}
                      onFocus={() => setActiveMarkId(mark.id)}
                      onChange={(event) => {
                        const value = event.target.value
                        setAnnotations((prev) =>
                          prev.map((item) => (item.id === mark.id ? { ...item, note: value } : item)),
                        )
                      }}
                    />
                    <IconButton
                      name="x"
                      label={t('removeMark')}
                      onClick={() => setAnnotations((prev) => prev.filter((item) => item.id !== mark.id))}
                    />
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <div className="agnes-dv-section">
            <h4 className="agnes-dv-heading">{t('overallLabel')}</h4>
            <SettingsTextArea
              rows={2}
              value={overallNote}
              placeholder={t('overallPlaceholder')}
              data-testid="design-view-overall-note"
              onChange={(event) => setOverallNote(event.target.value)}
            />
          </div>

          <div className="agnes-dv-section">
            <div className="agnes-dv-ref-head">
              <h4 className="agnes-dv-heading">{t('referencesHeading')}</h4>
              <div className="agnes-dv-ref-actions">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  hidden
                  onChange={(event) => void handleUploadRef(event)}
                />
                <Button
                  size="small"
                  disabled={sending}
                  data-testid="design-view-ref-upload"
                  onClick={() => fileInputRef.current?.click()}
                >
                  {t('addUpload')}
                </Button>
                {otherImages.length > 0 ? (
                  <Button
                    size="small"
                    disabled={sending}
                    data-testid="design-view-ref-session"
                    onClick={() => setShowSessionPicker((prev) => !prev)}
                  >
                    {t('addFromSession')}
                  </Button>
                ) : null}
              </div>
            </div>
            {showSessionPicker && otherImages.length > 0 ? (
              <div className="agnes-dv-ref-picker">
                {otherImages.map((item) => (
                  <Button
                    key={item.artifact.sha256}
                    size="small"
                    onClick={() => {
                      setReferences((prev) =>
                        prev.some((r) => r.artifactSha256 === item.artifact.sha256)
                          ? prev
                          : [
                              ...prev,
                              {
                                id: `sess:${item.artifact.sha256}`,
                                source: 'session',
                                name: item.name,
                                ...(item.savedPath ? { savedPath: item.savedPath } : {}),
                                mimeType: item.artifact.mime,
                                artifactSha256: item.artifact.sha256,
                              },
                            ],
                      )
                      setShowSessionPicker(false)
                    }}
                  >
                    {item.name}
                  </Button>
                ))}
              </div>
            ) : null}
            {references.length > 0 ? (
              <div className="agnes-dv-ref-chips">
                {references.map((ref) => (
                  <div key={ref.id} className="agnes-dv-ref-chip" data-testid="design-view-ref-chip">
                    {ref.previewUrl ? (
                      <img src={ref.previewUrl} alt={ref.name} className="agnes-dv-ref-chip-img" />
                    ) : null}
                    <span className="agnes-dv-ref-chip-name">{ref.name}</span>
                    <IconButton
                      name="x"
                      label={t('removeReference')}
                      onClick={() => setReferences((prev) => prev.filter((item) => item.id !== ref.id))}
                    />
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        </div>

        <footer className="agnes-dv-footer">
          {images.length > 1 ? (
            <section className="agnes-dv-strip" aria-label={t('sessionStrip')}>
              {images.map((item) => (
                <SessionThumb
                  key={item.artifact.sha256}
                  ctx={ctx}
                  item={item}
                  selected={item.artifact.sha256 === activeImage.artifact.sha256}
                  onSelect={() => {
                    if (compareMode && item.artifact.sha256 !== activeImage.artifact.sha256) {
                      setCompareSha(item.artifact.sha256)
                    } else {
                      setActiveSha(item.artifact.sha256)
                      setAnnotations([])
                      setActiveMarkId(undefined)
                      setNotice(undefined)
                    }
                  }}
                />
              ))}
            </section>
          ) : null}
          <Button
            type="primary"
            disabled={sending}
            loading={sending}
            data-testid="design-view-submit"
            onClick={() => void handleSend()}
          >
            {sending ? t('sending') : t('send')}
          </Button>
        </footer>
      </section>
    )
  }

  const offPanel = ctx.workbenchPanels.register({
    id: 'design-view',
    order: 68,
    edge: 'right',
    icon: 'pencil',
    titleKey: 'design-view.title',
    component: DesignViewPanel,
  })

  return () => {
    offPanel()
    offLocale()
    store.dispose()
  }
}
