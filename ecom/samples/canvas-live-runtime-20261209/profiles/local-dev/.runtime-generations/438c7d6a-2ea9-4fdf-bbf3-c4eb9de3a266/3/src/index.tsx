import { type ClientContext, type DeliverableRecord, DeliverablesStore } from '@agnes/web-client'
import { Button, EmptyState, Icon, IconButton } from '@agnes/web-ui'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { CanvasStage } from './canvas-stage.js'
import { DesignComposer, useSessionImagePreview } from './composer.js'
import { designViewCatalog } from './locales.js'
import {
  compileDesignEditPrompt,
  compositeAnnotatedImage,
  type DesignAnnotation,
  type DesignImageItem,
  type DesignReferenceImage,
  encodeUploadedImage,
  extractMarkCropBlobUrl,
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
      appearance="ghost"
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

function ReferenceTile({
  ctx,
  refItem,
  sessionItem,
  badgeLabel,
  removeLabel,
  onRemove,
}: {
  readonly ctx: ClientContext
  readonly refItem: DesignReferenceImage
  readonly sessionItem?: DesignImageItem | undefined
  readonly badgeLabel: string
  readonly removeLabel: string
  readonly onRemove: () => void
}) {
  const { url: sessionUrl } = useSessionImagePreview(ctx, refItem.previewUrl ? undefined : sessionItem)
  const previewSrc = refItem.previewUrl || sessionUrl

  return (
    <div className="agnes-dv-ref-tile" data-testid="design-view-ref-chip" title={refItem.name}>
      {previewSrc ? (
        <img src={previewSrc} alt={refItem.name} className="agnes-dv-ref-tile-img" />
      ) : (
        <span className="agnes-dv-ref-tile-fallback">{refItem.name}</span>
      )}
      <span className="agnes-dv-ref-tile-badge">{badgeLabel}</span>
      <IconButton name="x" label={removeLabel} className="agnes-dv-ref-tile-remove" onClick={onRemove} />
    </div>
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
    const [compareMode, setCompareMode] = useState(false)
    const [compareSha, setCompareSha] = useState<string | undefined>()
    const [sending, setSending] = useState(false)
    const [error, setError] = useState<string | undefined>()
    const [notice, setNotice] = useState<string | undefined>()
    const stageImageRef = useRef<HTMLImageElement | null>(null)
    const fileInputRef = useRef<HTMLInputElement | null>(null)
    const lastSelectionTs = useRef<number | undefined>()
    const ownedBlobUrlsRef = useRef<Set<string>>(new Set())

    const trackBlobUrl = useCallback((url?: string): string | undefined => {
      if (url?.startsWith('blob:')) ownedBlobUrlsRef.current.add(url)
      return url
    }, [])

    const revokeBlobUrl = useCallback((url?: string): void => {
      if (url && ownedBlobUrlsRef.current.has(url)) {
        URL.revokeObjectURL(url)
        ownedBlobUrlsRef.current.delete(url)
      }
    }, [])

    useEffect(() => {
      const urls = ownedBlobUrlsRef.current
      return () => {
        for (const u of urls) URL.revokeObjectURL(u)
        urls.clear()
      }
    }, [])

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
      const cropUrl = trackBlobUrl(
        stageImageRef.current
          ? extractMarkCropBlobUrl(stageImageRef.current, { kind: 'pin', x, y })
          : undefined,
      )
      setAnnotations((prev) => [
        ...prev,
        { id, kind: 'pin', x, y, note: '', ...(cropUrl ? { cropUrl } : {}) },
      ])
      setActiveMarkId(id)
      setNotice(undefined)
      setError(undefined)
    }

    const addBox = (x: number, y: number, w: number, h: number) => {
      const id = nextMarkId
      const cropUrl = trackBlobUrl(
        stageImageRef.current
          ? extractMarkCropBlobUrl(stageImageRef.current, { kind: 'box', x, y, w, h })
          : undefined,
      )
      setAnnotations((prev) => [
        ...prev,
        { id, kind: 'box', x, y, w, h, note: '', ...(cropUrl ? { cropUrl } : {}) },
      ])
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
        const previewUrl = trackBlobUrl(encoded.previewUrl)
        setReferences((prev) => [
          ...prev,
          {
            id: `up:${Date.now()}:${file.name}`,
            source: 'upload',
            name: file.name,
            mimeType: encoded.mimeType,
            base64: encoded.base64,
            ...(previewUrl ? { previewUrl } : {}),
          },
        ])
        setError(undefined)
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err))
      }
    }

    const addSessionReference = (item: DesignImageItem) => {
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
      setNotice(undefined)
      setError(undefined)
    }

    const canSend =
      annotations.some((item) => item.note.trim().length > 0) ||
      overallNote.trim().length > 0 ||
      references.length > 0

    const handleSend = async () => {
      if (!activeImage || sending) return
      if (!canSend) {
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
        for (const mark of annotations) revokeBlobUrl(mark.cropUrl)
        for (const ref of references) revokeBlobUrl(ref.previewUrl)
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

    const statusMessage = error || previewError || notice
    const statusTone = error || previewError ? 'error' : 'notice'
    const shortHint = compareMode
      ? t('hintCompareShort')
      : mode === 'pin'
        ? t('hintPinShort')
        : t('hintBoxShort')

    return (
      <section className="agnes-dv-panel" data-testid="design-view-panel" aria-label={t('title')}>
        <input
          ref={fileInputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          hidden
          onChange={(event) => void handleUploadRef(event)}
        />

        {images.length > 1 || statusMessage ? (
          <div className="agnes-dv-top-overlay">
            {images.length > 1 ? (
              <nav className="agnes-dv-strip-dock" aria-label={t('sessionStrip')}>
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
                        for (const mark of annotations) revokeBlobUrl(mark.cropUrl)
                        setActiveSha(item.artifact.sha256)
                        setAnnotations([])
                        setActiveMarkId(undefined)
                        setNotice(undefined)
                      }
                    }}
                  />
                ))}
              </nav>
            ) : null}

            {statusMessage ? (
              <div className="agnes-dv-toast" data-tone={statusTone} role="status">
                <span className="agnes-dv-toast-text">{statusMessage}</span>
                {error || notice ? (
                  <IconButton
                    name="x"
                    label={t('dismiss')}
                    className="agnes-dv-toast-close"
                    onClick={() => {
                      setError(undefined)
                      setNotice(undefined)
                    }}
                  />
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}

        <div className="agnes-dv-stage-area">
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

          {references.length > 0 ? (
            <section className="agnes-dv-canvas-refs" aria-label={t('referencesHeading')}>
              {references.map((ref, idx) => (
                <ReferenceTile
                  key={ref.id}
                  ctx={ctx}
                  refItem={ref}
                  sessionItem={
                    ref.artifactSha256
                      ? images.find((img) => img.artifact.sha256 === ref.artifactSha256)
                      : undefined
                  }
                  badgeLabel={`R${idx + 1}`}
                  removeLabel={t('removeReference')}
                  onRemove={() => {
                    revokeBlobUrl(ref.previewUrl)
                    setReferences((prev) => prev.filter((item) => item.id !== ref.id))
                  }}
                />
              ))}
            </section>
          ) : null}
        </div>

        <aside className="agnes-dv-rail" aria-label={t('modeLabel')}>
          <IconButton
            name="pin"
            label={t('modePin')}
            data-testid="design-view-mode-pin"
            data-active={!compareMode && mode === 'pin' ? 'true' : 'false'}
            className="agnes-dv-rail-btn"
            onClick={() => {
              setCompareMode(false)
              setMode('pin')
            }}
          />
          <IconButton
            name="square"
            label={t('modeBox')}
            data-testid="design-view-mode-box"
            data-active={!compareMode && mode === 'box' ? 'true' : 'false'}
            className="agnes-dv-rail-btn"
            onClick={() => {
              setCompareMode(false)
              setMode('box')
            }}
          />
          <span className="agnes-dv-rail-sep" aria-hidden="true" />
          <IconButton
            name="upload"
            label={t('addUpload')}
            data-testid="design-view-rail-upload"
            className="agnes-dv-rail-btn"
            disabled={sending}
            onClick={() => fileInputRef.current?.click()}
          />
          {otherImages.length > 0 ? (
            <IconButton
              name="git-compare-arrows"
              label={compareMode ? t('compareActive') : t('compare')}
              data-testid="design-view-compare"
              data-active={compareMode ? 'true' : 'false'}
              className="agnes-dv-rail-btn"
              onClick={() => setCompareMode((prev) => !prev)}
            />
          ) : null}
          {annotations.length > 0 ? (
            <>
              <span className="agnes-dv-rail-sep" aria-hidden="true" />
              <IconButton
                name="arrow-left"
                label={t('undo')}
                data-testid="design-view-undo"
                className="agnes-dv-rail-btn"
                disabled={sending}
                onClick={() => {
                  const last = annotations.at(-1)
                  revokeBlobUrl(last?.cropUrl)
                  setAnnotations((prev) => prev.slice(0, -1))
                }}
              />
              <IconButton
                name="trash-2"
                label={t('clear')}
                data-testid="design-view-clear"
                className="agnes-dv-rail-btn"
                disabled={sending}
                onClick={() => {
                  for (const mark of annotations) revokeBlobUrl(mark.cropUrl)
                  setAnnotations([])
                  setActiveMarkId(undefined)
                }}
              />
            </>
          ) : null}
        </aside>

        <DesignComposer
          ctx={ctx}
          t={t}
          annotations={annotations}
          activeMarkId={activeMarkId}
          overallNote={overallNote}
          canSend={canSend}
          sending={sending}
          hint={shortHint}
          otherImages={otherImages}
          onSelectMark={setActiveMarkId}
          onUpdateMarkNote={(id, note) =>
            setAnnotations((prev) => prev.map((item) => (item.id === id ? { ...item, note } : item)))
          }
          onRemoveMark={(id) => {
            const victim = annotations.find((item) => item.id === id)
            revokeBlobUrl(victim?.cropUrl)
            setAnnotations((prev) => prev.filter((item) => item.id !== id))
          }}
          onChangeOverallNote={setOverallNote}
          onTriggerUpload={() => fileInputRef.current?.click()}
          onAddSessionReference={addSessionReference}
          onSend={() => void handleSend()}
        />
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
