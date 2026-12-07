import { useEffect, useState } from 'react'
import { Button } from '../ui/button.js'
import {
  type ImageGalleryActionInput,
  type ImageGalleryArtifactRef,
  type ImageGalleryDownloader,
  type ImageGalleryItem,
  ImageGalleryLightbox,
  type ImageGalleryLoader,
  useLoadedGalleryImage,
  useOriginalDownload,
} from './image-gallery-lightbox.js'
import type { ToolNode } from './messages/context.js'

export type {
  ImageGalleryActionInput,
  ImageGalleryArtifactRef,
  ImageGalleryDownloader,
  ImageGalleryItem,
  ImageGalleryLoader,
} from './image-gallery-lightbox.js'

export interface ImageGalleryPayload {
  readonly schema?: string | undefined
  readonly responseMode?: 'image_only' | 'with_text' | undefined
  readonly mode?: string | undefined
  readonly model?: string | undefined
  readonly laneId?: string | undefined
  readonly images: readonly ImageGalleryItem[]
}

export type ImageGalleryDetailReader = (
  callSeq: number,
  resultSeq?: number,
  options?: { readonly signal?: AbortSignal },
) => Promise<{ readonly result?: { readonly structured?: unknown } } | undefined>

export interface ImageGalleryToolCardProps {
  readonly node: ToolNode
  readonly locale?: string | undefined
  readonly structured?: unknown
  readonly readToolDetail?: ImageGalleryDetailReader | undefined
  readonly loadImage?: ImageGalleryLoader | undefined
  readonly downloadFile?: ImageGalleryDownloader | undefined
  readonly onInspect?: ((input: ImageGalleryActionInput) => void) | undefined
  readonly onEdit?: ((input: ImageGalleryActionInput) => void) | undefined
}

const IMAGE_ARTIFACT_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp'])
const SHA256_RE = /^[0-9a-f]{64}$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function parseArtifactRef(value: unknown): ImageGalleryArtifactRef | undefined {
  if (!isRecord(value)) return undefined
  const { sha256, size, mime } = value
  if (
    typeof sha256 !== 'string' ||
    !SHA256_RE.test(sha256) ||
    typeof size !== 'number' ||
    !Number.isSafeInteger(size) ||
    size < 0 ||
    typeof mime !== 'string' ||
    !mime
  )
    return undefined
  return { sha256, size, mime }
}

function parseImageItem(value: unknown, fallbackIndex: number): ImageGalleryItem | undefined {
  if (!isRecord(value)) return undefined
  const ref = parseArtifactRef(value.ref)
  if (!ref || !IMAGE_ARTIFACT_MIMES.has(ref.mime)) return undefined
  const name =
    typeof value.name === 'string' && value.name.trim()
      ? value.name.trim()
      : `generated-${fallbackIndex + 1}.png`
  return {
    ...(typeof value.index === 'number' ? { index: value.index } : {}),
    name,
    ...(typeof value.savedPath === 'string' && value.savedPath.trim()
      ? { savedPath: value.savedPath.trim() }
      : {}),
    ...(typeof value.prompt === 'string' && value.prompt.trim() ? { prompt: value.prompt.trim() } : {}),
    ...(typeof value.revisedPrompt === 'string' && value.revisedPrompt.trim()
      ? { revisedPrompt: value.revisedPrompt.trim() }
      : {}),
    ...(typeof value.size === 'number' ? { size: value.size } : { size: ref.size }),
    ref,
  }
}

/** Extract standardized image-generation gallery payload from structured tool output when present. */
export function extractImageGalleryPayload(structured: unknown): ImageGalleryPayload | undefined {
  if (!isRecord(structured)) return undefined
  if (structured.schema === 'agnes-examples.image-generation/1') {
    const rawImages = Array.isArray(structured.images) ? structured.images : []
    const images = rawImages.flatMap((entry, index) => {
      const parsed = parseImageItem(entry, index)
      return parsed ? [parsed] : []
    })
    return {
      schema: structured.schema,
      responseMode: structured.responseMode === 'image_only' ? 'image_only' : 'with_text',
      ...(typeof structured.mode === 'string' ? { mode: structured.mode } : {}),
      ...(typeof structured.model === 'string' ? { model: structured.model } : {}),
      ...(typeof structured.laneId === 'string' ? { laneId: structured.laneId } : {}),
      images,
    }
  }
  if (!Array.isArray(structured.images) || structured.images.length === 0) return undefined
  const images = structured.images.flatMap((entry, index) => {
    const parsed = parseImageItem(entry, index)
    return parsed ? [parsed] : []
  })
  if (!images.length) return undefined
  return {
    ...(typeof structured.schema === 'string' ? { schema: structured.schema } : {}),
    ...(structured.responseMode === 'image_only' || structured.responseMode === 'with_text'
      ? { responseMode: structured.responseMode }
      : {}),
    ...(typeof structured.mode === 'string' ? { mode: structured.mode } : {}),
    ...(typeof structured.model === 'string' ? { model: structured.model } : {}),
    ...(typeof structured.laneId === 'string' ? { laneId: structured.laneId } : {}),
    images,
  }
}

function inlineStructuredOf(node: ToolNode): unknown {
  return (node as ToolNode & { readonly structured?: unknown }).structured
}

/** Identify tool calls that should promote and render via the host-owned inline image gallery. */
export function isImageGalleryToolNode(node: {
  readonly kind: string
  readonly name?: string
  readonly structured?: unknown
}): boolean {
  if (node.kind !== 'tool') return false
  if (node.name === 'generate_image') return true
  return extractImageGalleryPayload(node.structured) !== undefined
}

function parsePreviewArgs(argsPreview?: string): Record<string, unknown> {
  if (typeof argsPreview !== 'string' || !argsPreview.trim()) return {}
  try {
    const parsed: unknown = JSON.parse(argsPreview)
    return isRecord(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

function modeText(mode: string, zh: boolean): string {
  switch (mode) {
    case 'image-to-image':
      return zh ? '图生图' : 'Image-to-Image'
    case 'image-to-image-batch':
      return zh ? '图生图 · 批量' : 'Image-to-Image Batch'
    case 'batch':
      return zh ? '批量生图' : 'Batch Generation'
    default:
      return zh ? '文生图' : 'Text-to-Image'
  }
}

function ImageTile({
  item,
  index,
  laneId,
  zh,
  loadImage,
  downloadFile,
  onOpenLightbox,
  onInspect,
  onEdit,
}: {
  readonly item: ImageGalleryItem
  readonly index: number
  readonly laneId: string
  readonly zh: boolean
  readonly loadImage?: ImageGalleryLoader | undefined
  readonly downloadFile?: ImageGalleryDownloader | undefined
  readonly onOpenLightbox: (index: number, initialUrl?: string) => void
  readonly onInspect?: ((input: ImageGalleryActionInput) => void) | undefined
  readonly onEdit?: ((input: ImageGalleryActionInput) => void) | undefined
}) {
  const { url, compressed, error } = useLoadedGalleryImage({ item, laneId, loadImage, downloadFile })
  const { downloadError, downloadUrl, downloading, downloadLink, triggerDownload } = useOriginalDownload({
    laneId,
    downloadFile,
    fallbackUrl: url,
  })

  const previewLabel = zh ? '查看大图' : 'View full image'
  const downloadLabel = downloading ? (zh ? '下载中…' : 'Downloading…') : zh ? '下载' : 'Download'
  const editLabel = zh ? '编辑' : 'Edit'
  const inspectLabel = zh ? '查看' : 'Inspect'

  return (
    <figure
      className="agnes-imggen-card agnes-imggen-card--hero"
      data-testid="imggen-tile"
      data-imggen-file={item.name}
    >
      <div className="agnes-imggen-media">
        {url ? (
          <Button
            appearance="ghost"
            className="agnes-imggen-thumb-btn"
            onClick={() => onOpenLightbox(index, url)}
            title={previewLabel}
            aria-label={`${previewLabel}: ${item.name || (zh ? '生成图片' : 'generated image')}`}
          >
            <img src={url} alt={item.prompt || item.name} className="agnes-imggen-img" />
          </Button>
        ) : (
          <div className="agnes-imggen-placeholder">
            {error
              ? zh
                ? `预览加载失败：${error}`
                : `Preview failed: ${error}`
              : zh
                ? '加载图片预览中…'
                : 'Loading preview…'}
          </div>
        )}
        {url && compressed ? (
          <span className="agnes-imggen-compressed-badge" data-testid="imggen-compressed-badge">
            {zh ? '已压缩预览' : 'Compressed preview'}
          </span>
        ) : null}
        {url ? (
          <div className="agnes-imggen-overlay-actions">
            <Button
              size="small"
              className="agnes-imggen-btn agnes-imggen-overlay-btn"
              disabled={downloading}
              data-testid="imggen-action-download"
              onClick={(event) => {
                event.stopPropagation()
                void triggerDownload(item)
              }}
              aria-label={`${zh ? '下载' : 'Download'} ${item.name || ''}`.trim()}
            >
              {downloadLabel}
            </Button>
            {onEdit ? (
              <Button
                size="small"
                className="agnes-imggen-btn agnes-imggen-overlay-btn"
                data-testid="imggen-action-edit"
                onClick={(event) => {
                  event.stopPropagation()
                  onEdit({ item, laneId })
                }}
                aria-label={`${editLabel} ${item.name || ''}`.trim()}
              >
                {editLabel}
              </Button>
            ) : null}
            {onInspect ? (
              <Button
                size="small"
                className="agnes-imggen-btn agnes-imggen-overlay-btn"
                data-testid="imggen-action-inspect"
                onClick={(event) => {
                  event.stopPropagation()
                  onInspect({ item, laneId })
                }}
                aria-label={`${inspectLabel} ${item.name || ''}`.trim()}
              >
                {inspectLabel}
              </Button>
            ) : null}
          </div>
        ) : null}
        <a
          ref={downloadLink}
          href={downloadUrl ?? url}
          download={item.name || 'generated-image.png'}
          hidden
          tabIndex={-1}
        >
          {item.name || (zh ? '下载图片' : 'Download image')}
        </a>
      </div>
      {downloadError ? <div className="agnes-imggen-error">{downloadError}</div> : null}
    </figure>
  )
}

/** Host-owned inline image gallery renderer for image-generation tools across sessions. */
export function ImageGalleryToolCard({
  node,
  locale,
  structured,
  readToolDetail,
  loadImage,
  downloadFile,
  onInspect,
  onEdit,
}: ImageGalleryToolCardProps) {
  const zh = locale?.toLowerCase().startsWith('zh') ?? false
  const inlineStructured = structured ?? inlineStructuredOf(node)
  const [loadedStructured, setLoadedStructured] = useState<unknown>(undefined)
  const [loadError, setLoadError] = useState<string | undefined>()
  const [lightbox, setLightbox] = useState<{ readonly index: number; readonly initialUrl?: string } | null>(
    null,
  )

  const status = node.status || 'running'
  const seq = node.seq
  const resultSeq = node.resultSeq

  useEffect(() => {
    let active = true
    setLoadedStructured(undefined)
    setLoadError(undefined)
    if (
      inlineStructured !== undefined ||
      status !== 'completed' ||
      typeof seq !== 'number' ||
      typeof resultSeq !== 'number' ||
      !readToolDetail
    )
      return undefined

    const controller = new AbortController()
    void readToolDetail(seq, resultSeq, { signal: controller.signal })
      .then((res) => {
        if (!active) return
        setLoadedStructured(res?.result?.structured)
        setLoadError(undefined)
      })
      .catch((err) => {
        if (active && !controller.signal.aborted) {
          setLoadError(err instanceof Error ? err.message : String(err))
        }
      })

    return () => {
      active = false
      controller.abort()
    }
  }, [inlineStructured, status, seq, resultSeq, readToolDetail])

  const detail = extractImageGalleryPayload(inlineStructured ?? loadedStructured)
  const args = parsePreviewArgs(node.argsPreview)
  const images = detail?.images ?? []
  const laneId = detail?.laneId || 'main'
  const model = detail?.model || (typeof args.model === 'string' ? args.model : 'gemini-nano-banana-2.1')
  const responseMode: 'image_only' | 'with_text' =
    detail?.responseMode === 'image_only' || (!detail?.responseMode && args.response_mode === 'image_only')
      ? 'image_only'
      : 'with_text'
  const inferredMode =
    detail?.mode ||
    (Array.isArray(args.reference_images) && args.reference_images.length > 0
      ? (typeof args.count === 'number' && args.count > 1) ||
        (Array.isArray(args.prompts) && args.prompts.length > 1)
        ? 'image-to-image-batch'
        : 'image-to-image'
      : (typeof args.count === 'number' && args.count > 1) ||
          (Array.isArray(args.prompts) && args.prompts.length > 1)
        ? 'batch'
        : 'text-to-image')

  const statusLabel =
    status === 'completed'
      ? zh
        ? `已生成 ${images.length || ''} 张`
        : `Generated ${images.length || ''}`
      : status === 'failed'
        ? zh
          ? '生成失败'
          : 'Failed'
        : status === 'cancelled'
          ? zh
            ? '已取消'
            : 'Cancelled'
          : zh
            ? '正在生成图片…'
            : 'Generating images…'

  const promptSummary =
    typeof args.prompt === 'string' && args.prompt.trim()
      ? args.prompt.trim()
      : Array.isArray(args.prompts) && args.prompts.length > 0
        ? args.prompts.join(' / ')
        : ''

  const showHeader = status !== 'completed' || Boolean(loadError) || images.length === 0

  return (
    <section
      className="agnes-imggen-view"
      data-testid="imggen-inline-gallery"
      data-imggen-status={status}
      data-imggen-mode={inferredMode}
      data-imggen-response-mode={responseMode}
      data-imggen-minimal={!showHeader ? 'true' : 'false'}
      aria-label={zh ? '生成图片画廊' : 'Generated image gallery'}
    >
      {showHeader ? (
        <header className="agnes-imggen-header">
          <span className="agnes-imggen-badge">{modeText(inferredMode, zh)}</span>
          <span className="agnes-imggen-model">{model}</span>
          <span className="agnes-imggen-status">{statusLabel}</span>
        </header>
      ) : null}
      {showHeader && promptSummary ? <p className="agnes-imggen-prompt">{promptSummary}</p> : null}
      {status === 'failed' ? (
        <div className="agnes-imggen-error">
          {node.resultPreview || (zh ? '图像生成调用失败。' : 'Image generation failed.')}
        </div>
      ) : null}
      {loadError ? <div className="agnes-imggen-error">{loadError}</div> : null}
      {images.length > 0 ? (
        <div
          className={
            images.length === 1 ? 'agnes-imggen-grid agnes-imggen-grid--single' : 'agnes-imggen-grid'
          }
        >
          {images.map((item, index) => (
            <ImageTile
              key={item.ref.sha256 ? `${item.ref.sha256}-${index}` : `img-${index}`}
              item={item}
              index={index}
              laneId={laneId}
              zh={zh}
              loadImage={loadImage}
              downloadFile={downloadFile}
              onOpenLightbox={(targetIndex, initialUrl) =>
                setLightbox({ index: targetIndex, ...(initialUrl ? { initialUrl } : {}) })
              }
              onInspect={onInspect}
              onEdit={onEdit}
            />
          ))}
        </div>
      ) : status === 'completed' && !loadError ? (
        <div className="agnes-imggen-placeholder">
          {zh ? '正在读取生成图片…' : 'Loading generated images…'}
        </div>
      ) : null}
      {lightbox !== null && images.length > 0 ? (
        <ImageGalleryLightbox
          images={images}
          activeIndex={lightbox.index}
          laneId={laneId}
          zh={zh}
          initialUrl={lightbox.initialUrl}
          loadImage={loadImage}
          downloadFile={downloadFile}
          onSelectIndex={(nextIndex) => setLightbox({ index: nextIndex })}
          onClose={() => setLightbox(null)}
          onInspect={onInspect}
          onEdit={onEdit}
        />
      ) : null}
    </section>
  )
}
