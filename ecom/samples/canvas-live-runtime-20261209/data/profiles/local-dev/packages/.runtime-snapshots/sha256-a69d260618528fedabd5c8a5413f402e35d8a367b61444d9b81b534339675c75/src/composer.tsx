import type { ClientContext } from '@agnes/web-client'
import { Button, Icon, IconButton, SettingsInput, SettingsTextArea } from '@agnes/web-ui'
import { useEffect, useRef, useState } from 'react'
import type { DesignAnnotation, DesignImageItem } from './prompt-compiler.js'

/** Load and release an image object URL for a session deliverable artifact. */
export function useSessionImagePreview(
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

function SessionPickerThumb({
  ctx,
  item,
  onPick,
}: {
  readonly ctx: ClientContext
  readonly item: DesignImageItem
  readonly onPick: () => void
}) {
  const { url } = useSessionImagePreview(ctx, item)
  return (
    <Button
      size="small"
      appearance="ghost"
      className="agnes-dv-popover-thumb"
      title={item.savedPath || item.name}
      aria-label={item.name}
      onClick={onPick}
    >
      {url ? (
        <img src={url} alt={item.name} className="agnes-dv-popover-thumb-img" />
      ) : (
        <span className="agnes-dv-thumb-fallback">{item.name}</span>
      )}
    </Button>
  )
}

export function DesignComposer({
  ctx,
  t,
  annotations,
  activeMarkId,
  overallNote,
  canSend,
  sending,
  hint,
  otherImages,
  onSelectMark,
  onUpdateMarkNote,
  onRemoveMark,
  onChangeOverallNote,
  onTriggerUpload,
  onAddSessionReference,
  onSend,
}: {
  readonly ctx: ClientContext
  readonly t: (key: string) => string
  readonly annotations: readonly DesignAnnotation[]
  readonly activeMarkId?: number | undefined
  readonly overallNote: string
  readonly canSend: boolean
  readonly sending: boolean
  readonly hint: string
  readonly otherImages: readonly DesignImageItem[]
  readonly onSelectMark: (id: number) => void
  readonly onUpdateMarkNote: (id: number, note: string) => void
  readonly onRemoveMark: (id: number) => void
  readonly onChangeOverallNote: (note: string) => void
  readonly onTriggerUpload: () => void
  readonly onAddSessionReference: (item: DesignImageItem) => void
  readonly onSend: () => void
}) {
  const [pickerOpen, setPickerOpen] = useState(false)
  const plusWrapRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!pickerOpen) return undefined
    const onPointerDown = (event: PointerEvent) => {
      if (plusWrapRef.current && !plusWrapRef.current.contains(event.target as Node)) {
        setPickerOpen(false)
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setPickerOpen(false)
    }
    window.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [pickerOpen])

  return (
    <div className="agnes-dv-composer" data-testid="design-view-composer">
      {annotations.length > 0 ? (
        <ul className="agnes-dv-mark-list">
          {annotations.map((mark) => (
            <li
              key={mark.id}
              className="agnes-dv-mark-row"
              data-active={activeMarkId === mark.id ? 'true' : 'false'}
              data-testid="design-view-mark-row"
            >
              {mark.cropUrl ? <img src={mark.cropUrl} alt="" className="agnes-dv-mark-crop" /> : null}
              <span className="agnes-dv-mark-badge">{mark.id}</span>
              <SettingsInput
                className="agnes-dv-mark-input"
                value={mark.note}
                placeholder={t('markNotePlaceholder')}
                data-testid={`design-view-mark-input-${mark.id}`}
                onFocus={() => onSelectMark(mark.id)}
                onChange={(event) => onUpdateMarkNote(mark.id, event.target.value)}
              />
              <IconButton
                name="x"
                label={t('removeMark')}
                className="agnes-dv-mark-remove"
                onClick={() => onRemoveMark(mark.id)}
              />
            </li>
          ))}
        </ul>
      ) : null}

      <SettingsTextArea
        presentation="plain"
        rows={1}
        className="agnes-dv-prompt-input"
        value={overallNote}
        placeholder={t('composerPlaceholder')}
        data-testid="design-view-overall-note"
        onChange={(event) => onChangeOverallNote(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault()
            onSend()
          }
        }}
      />

      <div className="agnes-dv-composer-bar">
        <div className="agnes-dv-composer-left">
          <div className="agnes-dv-plus-wrap" ref={plusWrapRef}>
            <IconButton
              name="plus"
              label={t('addReference')}
              data-testid="design-view-ref-trigger"
              className="agnes-dv-plus-btn"
              disabled={sending}
              onClick={() => setPickerOpen((prev) => !prev)}
            />
            {pickerOpen ? (
              <div className="agnes-dv-add-popover" role="dialog" aria-label={t('addReference')}>
                <Button
                  size="small"
                  appearance="ghost"
                  className="agnes-dv-popover-upload"
                  data-testid="design-view-ref-upload"
                  icon={<Icon name="upload" size={16} />}
                  onClick={() => {
                    setPickerOpen(false)
                    onTriggerUpload()
                  }}
                >
                  {t('addUpload')}
                </Button>
                {otherImages.length > 0 ? (
                  <>
                    <div className="agnes-dv-popover-sep" aria-hidden="true" />
                    <span className="agnes-dv-popover-title">{t('addFromSession')}</span>
                    <div className="agnes-dv-popover-grid" data-testid="design-view-ref-session">
                      {otherImages.map((item) => (
                        <SessionPickerThumb
                          key={item.artifact.sha256}
                          ctx={ctx}
                          item={item}
                          onPick={() => {
                            onAddSessionReference(item)
                            setPickerOpen(false)
                          }}
                        />
                      ))}
                    </div>
                  </>
                ) : null}
              </div>
            ) : null}
          </div>
          <span className="agnes-dv-composer-hint">{hint}</span>
        </div>

        <Button
          appearance="primary"
          className="agnes-dv-send-btn"
          data-ready={canSend ? 'true' : 'false'}
          data-testid="design-view-submit"
          aria-label={sending ? t('sending') : t('send')}
          title={sending ? t('sending') : t('send')}
          disabled={sending}
          loading={sending}
          icon={sending ? undefined : <Icon name="arrow-up" size={16} />}
          onClick={onSend}
        />
      </div>
    </div>
  )
}
