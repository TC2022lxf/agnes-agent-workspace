import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Button } from '../ui/button.js'
import { Icon } from '../ui/icon.js'
import { IconButton } from '../ui/icon-button.js'

export interface ImageGalleryArtifactRef {
  readonly sha256: string
  readonly size: number
  readonly mime: string
}

export interface ImageGalleryItem {
  readonly index?: number | undefined
  readonly name: string
  readonly savedPath?: string | undefined
  readonly prompt?: string | undefined
  readonly revisedPrompt?: string | undefined
  readonly size?: number | undefined
  readonly ref: ImageGalleryArtifactRef
}

export type ImageGalleryLoader = (input: {
  readonly laneId: string
  readonly artifact: ImageGalleryArtifactRef
}) => Promise<{ readonly url: string; readonly compressed?: boolean; release(): void }>

export type ImageGalleryDownloader = (input: {
  readonly laneId: string
  readonly artifact: ImageGalleryArtifactRef
  readonly signal?: AbortSignal
}) => Promise<{ readonly url: string; release(): void }>

export type ImageGalleryActionInput = {
  readonly item: ImageGalleryItem
  readonly laneId: string
}

const LIGHTBOX_ZOOM_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3] as const

export function useLoadedGalleryImage({
  item,
  laneId,
  loadImage,
  downloadFile,
}: {
  readonly item: ImageGalleryItem | undefined
  readonly laneId: string
  readonly loadImage?: ImageGalleryLoader | undefined
  readonly downloadFile?: ImageGalleryDownloader | undefined
}) {
  const [url, setUrl] = useState<string | undefined>()
  const [compressed, setCompressed] = useState(false)
  const [error, setError] = useState<string | undefined>()
  const sha256 = item?.ref.sha256
  const size = item?.ref.size
  const mime = item?.ref.mime

  useEffect(() => {
    let active = true
    let releaseFn: (() => void) | undefined
    const loader = loadImage ?? (downloadFile ? (input) => downloadFile(input) : undefined)
    setUrl(undefined)
    setCompressed(false)
    setError(undefined)
    if (!loader || !sha256 || size === undefined || !mime) return undefined

    void (async () => {
      try {
        const resource = await loader({ laneId: laneId || 'main', artifact: { sha256, size, mime } })
        if (!active) {
          resource.release()
          return
        }
        releaseFn = resource.release
        setUrl(resource.url)
        setCompressed('compressed' in resource && Boolean(resource.compressed))
        setError(undefined)
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : String(err))
      }
    })()

    return () => {
      active = false
      releaseFn?.()
    }
  }, [loadImage, downloadFile, sha256, size, mime, laneId])

  return { url, compressed, error }
}

export function useOriginalDownload({
  laneId,
  downloadFile,
  fallbackUrl,
}: {
  readonly laneId: string
  readonly downloadFile?: ImageGalleryDownloader | undefined
  readonly fallbackUrl?: string | undefined
}) {
  const [downloadError, setDownloadError] = useState<string | undefined>()
  const [downloadUrl, setDownloadUrl] = useState<string | undefined>()
  const [downloadRequested, setDownloadRequested] = useState(false)
  const [downloading, setDownloading] = useState(false)
  const downloadLink = useRef<HTMLAnchorElement>(null)
  const pendingDownloads = useRef(new Set<() => void>())

  useEffect(() => {
    const releases = pendingDownloads.current
    return () => {
      for (const release of releases) release()
      releases.clear()
    }
  }, [])

  useEffect(() => {
    if (downloadRequested && downloadUrl) {
      downloadLink.current?.click()
      setDownloadRequested(false)
    }
  }, [downloadRequested, downloadUrl])

  const triggerDownload = useCallback(
    async (item: ImageGalleryItem) => {
      setDownloadError(undefined)
      if (!downloadFile) {
        if (fallbackUrl) {
          setDownloadUrl(fallbackUrl)
          setDownloadRequested(true)
        }
        return
      }
      if (downloading) return
      setDownloading(true)
      try {
        const resource = await downloadFile({ laneId: laneId || 'main', artifact: item.ref })
        setDownloadUrl(resource.url)
        setDownloadRequested(true)
        const release = () => {
          clearTimeout(timer)
          resource.release()
          pendingDownloads.current.delete(release)
        }
        const timer = setTimeout(release, 1000)
        pendingDownloads.current.add(release)
      } catch (err) {
        setDownloadError(err instanceof Error ? err.message : String(err))
      } finally {
        setDownloading(false)
      }
    },
    [downloadFile, downloading, fallbackUrl, laneId],
  )

  return { downloadError, downloadUrl, downloading, downloadLink, triggerDownload }
}

export function ImageGalleryLightbox({
  images,
  activeIndex,
  laneId,
  zh,
  initialUrl,
  loadImage,
  downloadFile,
  onSelectIndex,
  onClose,
  onInspect,
  onEdit,
}: {
  readonly images: readonly ImageGalleryItem[]
  readonly activeIndex: number
  readonly laneId: string
  readonly zh: boolean
  readonly initialUrl?: string | undefined
  readonly loadImage?: ImageGalleryLoader | undefined
  readonly downloadFile?: ImageGalleryDownloader | undefined
  readonly onSelectIndex: (index: number) => void
  readonly onClose: () => void
  readonly onInspect?: ((input: ImageGalleryActionInput) => void) | undefined
  readonly onEdit?: ((input: ImageGalleryActionInput) => void) | undefined
}) {
  const item = images[activeIndex]
  const [zoom, setZoom] = useState<number | null>(null)
  const [naturalSize, setNaturalSize] = useState<{ readonly w: number; readonly h: number } | undefined>()
  const {
    url: loadedUrl,
    compressed,
    error,
  } = useLoadedGalleryImage({
    item,
    laneId,
    loadImage,
    downloadFile,
  })
  const activeUrl = loadedUrl ?? (initialUrl && activeIndex >= 0 ? initialUrl : undefined)
  const { downloading, downloadUrl, downloadLink, triggerDownload } = useOriginalDownload({
    laneId,
    downloadFile,
    fallbackUrl: activeUrl,
  })

  const stepZoom = useCallback((direction: -1 | 1) => {
    setZoom((current) => {
      const base = current ?? 1
      if (direction > 0) {
        return LIGHTBOX_ZOOM_STEPS.find((step) => step > base) ?? LIGHTBOX_ZOOM_STEPS.at(-1) ?? 3
      }
      const lower = [...LIGHTBOX_ZOOM_STEPS].reverse().find((step) => step < base)
      return lower ?? LIGHTBOX_ZOOM_STEPS[0]
    })
  }, [])

  const goRelative = useCallback(
    (delta: -1 | 1) => {
      if (images.length <= 1) return
      setZoom(null)
      setNaturalSize(undefined)
      onSelectIndex((activeIndex + delta + images.length) % images.length)
    },
    [activeIndex, images.length, onSelectIndex],
  )

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault()
        goRelative(-1)
      } else if (event.key === 'ArrowRight') {
        event.preventDefault()
        goRelative(1)
      } else if (event.key === '+' || event.key === '=') {
        event.preventDefault()
        stepZoom(1)
      } else if (event.key === '-' || event.key === '_') {
        event.preventDefault()
        stepZoom(-1)
      } else if (event.key === '0') {
        event.preventDefault()
        setZoom(null)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [goRelative, onClose, stepZoom])

  if (!item) return null

  const zoomText = zoom === null ? (zh ? '适应' : 'Fit') : `${Math.round(zoom * 100)}%`
  const imageStyle =
    zoom === null
      ? undefined
      : naturalSize
        ? { width: `${Math.round(naturalSize.w * zoom)}px`, height: 'auto' }
        : { transform: `scale(${zoom})` }

  const dialog = (
    <div
      className="agnes-imggen-lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={zh ? `图片预览：${item.name}` : `Image preview: ${item.name}`}
      data-testid="imggen-lightbox"
    >
      <div className="agnes-imggen-lightbox-toolbar">
        <span className="agnes-imggen-lightbox-meta">
          {images.length > 1 ? `${activeIndex + 1} / ${images.length} · ` : ''}
          {item.name}
          {compressed ? (zh ? '（已压缩预览）' : ' (Compressed)') : ''}
        </span>
        <div className="agnes-imggen-lightbox-controls">
          <Button
            size="small"
            className="agnes-imggen-btn"
            aria-label={zh ? '缩小' : 'Zoom out'}
            data-testid="imggen-lightbox-zoom-out"
            onClick={() => stepZoom(-1)}
          >
            <Icon name="minus" size={16} />
          </Button>
          <Button
            size="small"
            className="agnes-imggen-btn"
            aria-label={zh ? '适应屏幕' : 'Fit screen'}
            data-testid="imggen-lightbox-zoom-fit"
            onClick={() => setZoom(null)}
          >
            {zoomText}
          </Button>
          <Button
            size="small"
            className="agnes-imggen-btn"
            aria-label={zh ? '原始大小' : '1:1'}
            data-testid="imggen-lightbox-zoom-actual"
            onClick={() => setZoom(1)}
          >
            1:1
          </Button>
          <Button
            size="small"
            className="agnes-imggen-btn"
            aria-label={zh ? '放大' : 'Zoom in'}
            data-testid="imggen-lightbox-zoom-in"
            onClick={() => stepZoom(1)}
          >
            <Icon name="plus" size={16} />
          </Button>
          <Button
            size="small"
            className="agnes-imggen-btn"
            disabled={downloading}
            data-testid="imggen-lightbox-download"
            onClick={() => void triggerDownload(item)}
          >
            {downloading ? (zh ? '下载中…' : 'Downloading…') : zh ? '下载' : 'Download'}
          </Button>
          {onEdit ? (
            <Button
              size="small"
              className="agnes-imggen-btn"
              data-testid="imggen-lightbox-edit"
              onClick={() => {
                onClose()
                onEdit({ item, laneId })
              }}
            >
              {zh ? '编辑' : 'Edit'}
            </Button>
          ) : null}
          {onInspect ? (
            <Button
              size="small"
              className="agnes-imggen-btn"
              data-testid="imggen-lightbox-inspect"
              onClick={() => {
                onClose()
                onInspect({ item, laneId })
              }}
            >
              {zh ? '查看' : 'Inspect'}
            </Button>
          ) : null}
          <IconButton
            name="x"
            label={zh ? '关闭预览' : 'Close preview'}
            data-testid="imggen-lightbox-close"
            onClick={onClose}
          />
        </div>
      </div>
      <div
        className="agnes-imggen-lightbox-stage"
        data-zoom-mode={zoom === null ? 'fit' : 'custom'}
        onWheel={(event) => {
          event.preventDefault()
          stepZoom(event.deltaY < 0 ? 1 : -1)
        }}
      >
        <Button
          appearance="ghost"
          className="agnes-imggen-lightbox-backdrop"
          aria-label={zh ? '关闭预览' : 'Close preview'}
          tabIndex={-1}
          onClick={onClose}
        />
        {images.length > 1 ? (
          <IconButton
            name="chevron-left"
            label={zh ? '上一张' : 'Previous image'}
            className="agnes-imggen-lightbox-nav agnes-imggen-lightbox-nav--prev"
            data-testid="imggen-lightbox-prev"
            onClick={() => goRelative(-1)}
          />
        ) : null}
        {activeUrl ? (
          <img
            src={activeUrl}
            alt={item.prompt || item.name}
            className="agnes-imggen-lightbox-img"
            style={imageStyle}
            onLoad={(event) => {
              const el = event.currentTarget
              if (el.naturalWidth > 0 && el.naturalHeight > 0) {
                setNaturalSize({ w: el.naturalWidth, h: el.naturalHeight })
              }
            }}
          />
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
        {images.length > 1 ? (
          <IconButton
            name="chevron-right"
            label={zh ? '下一张' : 'Next image'}
            className="agnes-imggen-lightbox-nav agnes-imggen-lightbox-nav--next"
            data-testid="imggen-lightbox-next"
            onClick={() => goRelative(1)}
          />
        ) : null}
      </div>
      <a
        ref={downloadLink}
        href={downloadUrl ?? activeUrl}
        download={item.name || 'generated-image.png'}
        hidden
        tabIndex={-1}
      >
        {item.name || (zh ? '下载图片' : 'Download image')}
      </a>
    </div>
  )

  return typeof document !== 'undefined' && document.body ? createPortal(dialog, document.body) : dialog
}
