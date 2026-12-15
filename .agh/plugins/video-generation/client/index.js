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

function openInBrowser(url, title) {
  const page = window.open('', '_blank')
  if (!page) return false
  page.document.title = title || '视频'
  page.document.body.style.margin = '0'
  page.document.body.style.background = '#000'
  const video = page.document.createElement('video')
  video.controls = true
  video.autoplay = true
  video.playsInline = true
  video.src = url
  video.style.width = '100vw'
  video.style.height = '100vh'
  video.style.objectFit = 'contain'
  page.document.body.append(video)
  return true
}

function VideoPlayer({ item, laneId, ctx, zh }) {
  const [url, setUrl] = useState(undefined)
  const [error, setError] = useState(undefined)
  const [expanded, setExpanded] = useState(false)

  useEffect(() => {
    let active = true
    let releaseFn
    const controller = new AbortController()
    async function load() {
      const fileLoader = ctx?.resources?.files?.load
      if (!fileLoader || !item?.ref) return
      try {
        const resource = await fileLoader({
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
        setError(undefined)
      } catch (err) {
        if (active && !controller.signal.aborted) setError(err instanceof Error ? err.message : String(err))
      }
    }
    void load()
    return () => {
      active = false
      controller.abort()
      if (releaseFn) releaseFn()
    }
  }, [ctx, item?.ref?.sha256, item?.ref?.size, item?.ref?.mime, laneId])

  const enlarge = () => {
    if (url && openInBrowser(url, item.name)) return
    setExpanded(true)
  }

  return h(
    'figure',
    { className: 'agnes-vidgen-card', 'data-testid': 'vidgen-player' },
    url
      ? h('video', {
          className: 'agnes-vidgen-video',
          'data-testid': 'vidgen-video',
          src: url,
          controls: true,
          playsInline: true,
          preload: 'metadata',
        })
      : h(
          'div',
          { className: 'agnes-vidgen-placeholder' },
          error ? (zh ? `预览加载失败：${error}` : `Preview failed: ${error}`) : zh ? '正在加载视频…' : 'Loading video…',
        ),
    url
      ? h(
          'div',
          { className: 'agnes-vidgen-actions' },
          h(
            'button',
            { type: 'button', className: 'agnes-vidgen-btn', 'data-testid': 'vidgen-enlarge', onClick: enlarge },
            zh ? '放大播放' : 'Play larger',
          ),
        )
      : null,
    expanded && url
      ? h(
          'div',
          { className: 'agnes-vidgen-lightbox', 'data-testid': 'vidgen-lightbox', onClick: () => setExpanded(false) },
          h('video', {
            className: 'agnes-vidgen-lightbox-video',
            src: url,
            controls: true,
            autoPlay: true,
            playsInline: true,
            onClick: (event) => event.stopPropagation(),
          }),
        )
      : null,
  )
}

function createVideoToolView(ctx) {
  return function VideoToolView({ owner }) {
    const block = owner?.block
    const zh = ctx?.locale?.locale === 'zh-CN'
    const [detail, setDetail] = useState(undefined)
    const status = block?.status || 'running'
    const seq = block?.seq
    const resultSeq = block?.resultSeq
    useEffect(() => {
      let active = true
      if (status !== 'completed' || typeof seq !== 'number' || typeof resultSeq !== 'number') return
      const handle = ctx?.session?.handle
      if (!handle?.readToolDetail) return
      handle
        .readToolDetail(seq, resultSeq)
        .then((res) => {
          if (active) setDetail(res?.result?.structured)
        })
        .catch(() => {})
      return () => {
        active = false
      }
    }, [status, seq, resultSeq])

    const args = parsePreviewArgs(block?.argsPreview)
    const video = detail?.video
    const model = detail?.model || args.model || 'agnes-video-2.5'
    const seconds = detail?.seconds || args.seconds || 5
    const statusLabel =
      status === 'completed'
        ? zh
          ? `已生成 ${seconds} 秒视频`
          : `Generated a ${seconds}s video`
        : status === 'failed'
          ? zh
            ? '生成失败'
            : 'Failed'
          : zh
            ? '正在生成视频…'
            : 'Generating video…'

    return h(
      'section',
      {
        className: 'agnes-vidgen-view',
        'data-testid': 'vidgen-inline',
        'data-vidgen-status': status,
        'aria-label': zh ? '生成视频' : 'Generated video',
      },
      h(
        'header',
        { className: 'agnes-vidgen-header' },
        h('span', { className: 'agnes-vidgen-badge' }, video?.mode === 'text' ? (zh ? '文生视频' : 'Text') : zh ? '图生视频' : 'Image'),
        h('span', { className: 'agnes-vidgen-model' }, model),
        h('span', { className: 'agnes-vidgen-status' }, statusLabel),
      ),
      status === 'failed'
        ? h('div', { className: 'agnes-vidgen-error' }, block?.resultPreview || (zh ? '视频生成失败。' : 'Video generation failed.'))
        : null,
      video?.ref
        ? h(VideoPlayer, { item: video, laneId: detail?.laneId || 'main', ctx, zh })
        : status === 'completed'
          ? h('div', { className: 'agnes-vidgen-placeholder' }, zh ? '正在读取视频…' : 'Loading video…')
          : null,
    )
  }
}

export function apply(ctx) {
  const ToolView = createVideoToolView(ctx)
  return ctx.slots.inject('tool.call.toolview', () =>
    ctx.slots.register(
      {
        name: 'tool.call.toolview',
        key: 'generate_video',
        id: 'local-video-generation-view',
        priority: 25,
      },
      ToolView,
    ),
  )
}
