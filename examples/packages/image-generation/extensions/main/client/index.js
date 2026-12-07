import { createElement as h, useEffect, useState } from 'react'

function parsePreviewArgs(argsPreview) {
  if (typeof argsPreview !== 'string' || !argsPreview.trim()) return {}
  try {
    const parsed = JSON.parse(argsPreview)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

function modeText(mode, zh) {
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

function ImageTile({ item, laneId, ctx, zh }) {
  const [url, setUrl] = useState(undefined)
  const [compressed, setCompressed] = useState(false)
  const [error, setError] = useState(undefined)
  const [downloadError, setDownloadError] = useState(undefined)
  const [expanded, setExpanded] = useState(false)

  useEffect(() => {
    let active = true
    let releaseFn
    const controller = new AbortController()

    async function load() {
      const imageLoader = ctx?.resources?.images?.load
      const fileLoader = ctx?.resources?.files?.load
      if ((!imageLoader && !fileLoader) || !item?.ref) return
      try {
        const resource = imageLoader
          ? await imageLoader({
              laneId: laneId || 'main',
              artifact: item.ref,
            })
          : await fileLoader({
              laneId: laneId || 'main',
              artifact: item.ref,
              signal: controller.signal,
            })
        if (!active) {
          resource.release()
          return
        }
        releaseFn = resource.release
        setUrl(resource.url)
        setCompressed(Boolean(resource.compressed))
        setError(undefined)
      } catch (err) {
        if (active && !controller.signal.aborted) {
          setError(err instanceof Error ? err.message : String(err))
        }
      }
    }

    void load()
    return () => {
      active = false
      controller.abort()
      if (releaseFn) releaseFn()
    }
  }, [ctx, item?.ref?.sha256, item?.ref?.size, item?.ref?.mime, laneId])

  const handleDownload = async () => {
    const filename = item.name || 'generated-image.png'
    setDownloadError(undefined)
    if (ctx?.resources?.files?.load && item?.ref) {
      try {
        const resource = await ctx.resources.files.load({
          laneId: laneId || 'main',
          artifact: item.ref,
        })
        const link = document.createElement('a')
        link.href = resource.url
        link.download = filename
        link.click()
        setTimeout(() => resource.release(), 1000)
        return
      } catch (err) {
        setDownloadError(err instanceof Error ? err.message : String(err))
        return
      }
    }
    if (!url) return
    const link = document.createElement('a')
    link.href = url
    link.download = filename
    link.click()
  }

  const expandLabel = expanded ? (zh ? '收起' : 'Collapse') : zh ? '放大' : 'Expand'
  const downloadLabel = zh ? '下载' : 'Download'

  return h(
    'figure',
    {
      className: 'agnes-imggen-card agnes-imggen-card--hero',
      'data-testid': 'imggen-tile',
      'data-imggen-file': item.name,
    },
    h(
      'div',
      { className: 'agnes-imggen-media' },
      url
        ? h(
            'button',
            {
              type: 'button',
              className: 'agnes-imggen-thumb-btn',
              onClick: () => setExpanded((prev) => !prev),
              title: zh ? '点击放大或收起预览' : 'Click to toggle enlarged preview',
              'aria-label': `${expandLabel}: ${item.name || (zh ? '生成图片' : 'generated image')}`,
            },
            h('img', {
              src: url,
              alt: item.prompt || item.name,
              className: expanded ? 'agnes-imggen-img agnes-imggen-img--expanded' : 'agnes-imggen-img',
            }),
          )
        : h(
            'div',
            { className: 'agnes-imggen-placeholder' },
            error
              ? zh
                ? `预览加载失败：${error}`
                : `Preview failed: ${error}`
              : zh
                ? '加载图片预览中…'
                : 'Loading preview…',
          ),
      url && compressed
        ? h(
            'span',
            { className: 'agnes-imggen-compressed-badge', 'data-testid': 'imggen-compressed-badge' },
            zh ? '已压缩预览' : 'Compressed preview',
          )
        : null,
      url
        ? h(
            'div',
            { className: 'agnes-imggen-overlay-actions' },
            h(
              'button',
              {
                type: 'button',
                className: 'agnes-imggen-btn agnes-imggen-overlay-btn',
                onClick: () => setExpanded((prev) => !prev),
                'aria-label': `${expandLabel} ${item.name || ''}`.trim(),
              },
              expandLabel,
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'agnes-imggen-btn agnes-imggen-overlay-btn',
                onClick: () => void handleDownload(),
                'aria-label': `${downloadLabel} ${item.name || ''}`.trim(),
              },
              downloadLabel,
            ),
          )
        : null,
    ),
    downloadError ? h('div', { className: 'agnes-imggen-error' }, downloadError) : null,
  )
}

function createImageGenToolView(ctx) {
  return function ImageGenToolView({ owner }) {
    const block = owner?.block
    const zh = ctx?.locale?.locale === 'zh-CN'
    const [detail, setDetail] = useState(undefined)
    const [loadError, setLoadError] = useState(undefined)

    const status = block?.status || 'running'
    const seq = block?.seq
    const resultSeq = block?.resultSeq

    useEffect(() => {
      let active = true
      if (status !== 'completed' || typeof seq !== 'number' || typeof resultSeq !== 'number') {
        return
      }
      const handle = ctx?.session?.handle
      if (!handle?.readToolDetail) return

      handle
        .readToolDetail(seq, resultSeq)
        .then((res) => {
          if (active) {
            setDetail(res?.result?.structured)
            setLoadError(undefined)
          }
        })
        .catch((err) => {
          if (active) {
            setLoadError(err instanceof Error ? err.message : String(err))
          }
        })

      return () => {
        active = false
      }
    }, [status, seq, resultSeq])

    const args = parsePreviewArgs(block?.argsPreview)
    const images = Array.isArray(detail?.images) ? detail.images : []
    const model = detail?.model || args.model || 'gemini-nano-banana-2.1'
    const responseMode =
      detail?.responseMode === 'image_only' || (!detail?.responseMode && args.response_mode === 'image_only')
        ? 'image_only'
        : 'with_text'
    const inferredMode =
      detail?.mode ||
      (Array.isArray(args.reference_images) && args.reference_images.length > 0
        ? args.count > 1 || (Array.isArray(args.prompts) && args.prompts.length > 1)
          ? 'image-to-image-batch'
          : 'image-to-image'
        : args.count > 1 || (Array.isArray(args.prompts) && args.prompts.length > 1)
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

    return h(
      'section',
      {
        className: 'agnes-imggen-view',
        'data-testid': 'imggen-inline-gallery',
        'data-imggen-status': status,
        'data-imggen-mode': inferredMode,
        'data-imggen-response-mode': responseMode,
        'data-imggen-minimal': !showHeader ? 'true' : 'false',
        'aria-label': zh ? '生成图片画廊' : 'Generated image gallery',
      },
      showHeader
        ? h(
            'header',
            { className: 'agnes-imggen-header' },
            h('span', { className: 'agnes-imggen-badge' }, modeText(inferredMode, zh)),
            h('span', { className: 'agnes-imggen-model' }, model),
            h('span', { className: 'agnes-imggen-status' }, statusLabel),
          )
        : null,
      showHeader && promptSummary ? h('p', { className: 'agnes-imggen-prompt' }, promptSummary) : null,
      status === 'failed'
        ? h(
            'div',
            { className: 'agnes-imggen-error' },
            block?.resultPreview || (zh ? '图像生成调用失败。' : 'Image generation failed.'),
          )
        : null,
      loadError ? h('div', { className: 'agnes-imggen-error' }, loadError) : null,
      images.length > 0
        ? h(
            'div',
            {
              className:
                images.length === 1 ? 'agnes-imggen-grid agnes-imggen-grid--single' : 'agnes-imggen-grid',
            },
            images.map((item, index) =>
              h(ImageTile, {
                key: item?.ref?.sha256 ? `${item.ref.sha256}-${index}` : `img-${index}`,
                item,
                laneId: detail?.laneId || 'main',
                ctx,
                zh,
              }),
            ),
          )
        : status === 'completed' && !loadError
          ? h(
              'div',
              { className: 'agnes-imggen-placeholder' },
              zh ? '正在读取生成图片…' : 'Loading generated images…',
            )
          : null,
    )
  }
}

export function apply(ctx) {
  const ToolView = createImageGenToolView(ctx)
  return ctx.slots.inject('tool.call.toolview', () =>
    ctx.slots.register(
      {
        name: 'tool.call.toolview',
        key: 'generate_image',
        id: 'agnes-examples-image-generation-view',
        priority: 25,
      },
      ToolView,
    ),
  )
}
