import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

const GUIDE_PROMPT = '镜头环绕角色，夜雨停在城市上空，霓虹在积水里慢慢散开。'

function classNames(...parts) {
  return parts.filter(Boolean).join(' ')
}

function formatBytes(bytes) {
  const size = Number(bytes) || 0
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  return `${(size / (1024 * 1024)).toFixed(1)} MB`
}

function dayLabel(iso) {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '更早'
  const today = new Date()
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate())
  const that = new Date(date.getFullYear(), date.getMonth(), date.getDate())
  const diff = Math.round((start - that) / 86400000)
  if (diff === 0) return '今天'
  if (diff === 1) return '昨天'
  return `${date.getMonth() + 1}月${date.getDate()}日`
}

function currentVersion(asset) {
  return asset?.versions?.find((item) => item.id === asset.currentVersionId) ?? asset?.versions?.at(-1)
}

async function fileToChunks(file) {
  const bytes = new Uint8Array(await file.arrayBuffer())
  const size = 32_000
  const chunks = []
  for (let offset = 0; offset < bytes.length; offset += size) chunks.push(bytes.subarray(offset, offset + size))
  if (!chunks.length) chunks.push(new Uint8Array())
  return chunks
}

function encodeChunk(bytes) {
  let binary = ''
  const step = 0x8000
  for (let i = 0; i < bytes.length; i += step) binary += String.fromCharCode(...bytes.subarray(i, i + step))
  return btoa(binary)
}

async function loadWorkspaceBlob(call, path, mime) {
  const parts = []
  let offset = 0
  let total = 1
  while (offset < total) {
    const slice = await call('query', 'aivideo.media', { path, offset })
    parts.push(Uint8Array.from(atob(slice.data || ''), (ch) => ch.charCodeAt(0)))
    offset += slice.bytes
    total = slice.total
    if (!slice.bytes) break
  }
  return new Blob(parts, { type: mime })
}

function seekVideo(video, time) {
  const duration = Number.isFinite(video.duration) ? video.duration : 0
  const target = Math.min(Math.max(0, time), duration > 0 ? Math.max(0, duration - 0.001) : 0)
  if (video.readyState >= 2 && Math.abs(video.currentTime - target) < 0.02) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      video.removeEventListener('seeked', done)
      reject(new Error('画面定位超时'))
    }, 8000)
    const done = () => {
      clearTimeout(timer)
      resolve()
    }
    video.addEventListener('seeked', done, { once: true })
    video.currentTime = target
  })
}

function frameBlob(video) {
  const longest = Math.max(video.videoWidth || 0, video.videoHeight || 0)
  if (!longest) return Promise.reject(new Error('这段视频没有画面'))
  const scale = Math.min(1, 480 / longest)
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(video.videoWidth * scale))
  canvas.height = Math.max(1, Math.round(video.videoHeight * scale))
  canvas.getContext('2d', { alpha: false }).drawImage(video, 0, 0, canvas.width, canvas.height)
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('无法抽出画面'))), 'image/jpeg', 0.72)
  })
}

function waitForVideo(video, eventName, timeoutMs, failure) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      video.removeEventListener(eventName, done)
      reject(new Error(failure))
    }, timeoutMs)
    const done = () => {
      clearTimeout(timer)
      resolve()
    }
    video.addEventListener(eventName, done, { once: true })
  })
}

async function captureEnds(url, { poster, last }) {
  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true
  video.preload = 'auto'
  video.style.cssText = 'position:fixed;left:-9999px;width:320px;height:180px;opacity:0;pointer-events:none'
  document.body.appendChild(video)
  video.src = url
  try {
    await waitForVideo(video, 'loadeddata', 20000, '画面读取超时')
    if (!video.videoWidth) {
      try {
        await video.play()
        video.pause()
      } catch {
        // A paused, muted element can still draw the current frame.
      }
    }
    const frames = {}
    if (poster) {
      await seekVideo(video, 0.001)
      frames.poster = await frameBlob(video)
    }
    if (last) {
      const end = Number.isFinite(video.duration) && video.duration > 0.08 ? video.duration - 0.05 : 0
      await seekVideo(video, end)
      frames.last = await frameBlob(video)
    }
    return frames
  } finally {
    video.removeAttribute('src')
    video.load()
    video.remove()
  }
}

async function uploadImageBlob(call, blob) {
  const uploadId = `up-${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`
  const chunks = await fileToChunks(blob)
  let saved
  for (let index = 0; index < chunks.length; index += 1) {
    saved = await call('effect', 'aivideo.upload', {
      uploadId,
      index,
      count: chunks.length,
      name: 'frame.jpg',
      mime: 'image/jpeg',
      data: encodeChunk(chunks[index]),
    })
  }
  if (!saved?.path) throw new Error('画面没有保存下来')
  return saved.path
}

export function createAiVideoPage({ agnes, profileServices } = {}) {
  return function AiVideoPage({ context } = {}) {
    const [library, setLibrary] = useState(null)
    const [error, setError] = useState('')
    const [busy, setBusy] = useState(false)
    const [selection, setSelection] = useState(null)
    const [mediaUrl, setMediaUrl] = useState('')
    const [advanced, setAdvanced] = useState(false)
    const [refPreviewUrls, setRefPreviewUrls] = useState({})
    const [frameUrls, setFrameUrls] = useState({})
    const [remixBanner, setRemixBanner] = useState(null)
    const [pendingRemix, setPendingRemix] = useState(null)
    const consumedRemixRef = useRef(new Set())
    const hydratingRefPaths = useRef(new Set())
    const hydratingFrames = useRef(new Set())
    const frameAttempted = useRef(new Set())
    const fileRef = useRef(null)
    const frameRole = useRef('reference')

    const call = useCallback(async (kind, name, input) => {
      if (kind === 'query' && profileServices?.query) return profileServices.query(name, input)
      if (kind === 'effect' && profileServices?.effect) {
        const operationId = `av-${crypto.randomUUID()}`
        let result = await profileServices.effect(name, input, { operationId })
        const started = Date.now()
        while (result && typeof result === 'object' && result.state && result.state !== 'completed') {
          if (result.state === 'refused' || result.state === 'cancelled') throw new Error(result.code || '操作被拒绝')
          if (result.state === 'unknown') throw new Error(result.code || '操作结果未知')
          if (Date.now() - started > 180000) throw new Error('视频服务还没有返回结果')
          await new Promise((resolve) => setTimeout(resolve, 1000))
          result = await profileServices.readOperation(name, operationId)
        }
        if (result && typeof result === 'object' && 'output' in result) return result.output
        return result
      }
      const services = agnes?.services
      if (kind === 'query' && services?.call) return services.call(name, input)
      if (kind === 'effect' && services?.effect) return services.effect(name, input, { operationId: `av-${crypto.randomUUID()}` })
      throw new Error('页面服务不可用')
    }, [agnes, profileServices])

    const applyLibrary = useCallback((next) => {
      setLibrary(next)
      if (next?.focus?.assetId) setSelection(next.focus)
    }, [])

    useEffect(() => {
      let live = true
      call('query', 'aivideo.library', {})
        .then((next) => {
          if (live) applyLibrary(next)
        })
        .catch((err) => {
          if (live) setError(err instanceof Error ? err.message : String(err))
        })
      return () => {
        live = false
      }
    }, [applyLibrary, call])

    const draft = library?.draft
    const model = library?.models?.find((item) => item.id === draft?.model) ?? library?.models?.[0]
    const running = (library?.assets || []).flatMap((asset) =>
      asset.versions.filter((version) => version.status === 'running').map((version) => version.taskId),
    )

    useEffect(() => {
      if (!running.length || !library) return undefined
      const timer = setInterval(() => {
        const taskId = running[0]
        call('effect', 'aivideo.poll', { taskId })
          .then((next) => setLibrary(next))
          .catch((err) => setError(err instanceof Error ? err.message : String(err)))
      }, 4000)
      return () => clearInterval(timer)
    }, [call, library, running])

    const selected = library?.assets?.find((asset) => asset.id === selection?.assetId)
    const selectedVersion = selected?.versions?.find((item) => item.id === (selection?.versionId || selected.currentVersionId))

    useEffect(() => {
      let revoked = ''
      let cancelled = false
      async function load() {
        setMediaUrl('')
        if (!selectedVersion) return
        if (selectedVersion.previewUrl) {
          setMediaUrl(selectedVersion.previewUrl)
          return
        }
        if (!selectedVersion.path) return
        const parts = []
        let offset = 0
        let total = 1
        while (offset < total) {
          const slice = await call('query', 'aivideo.media', { path: selectedVersion.path, offset })
          parts.push(Uint8Array.from(atob(slice.data || ''), (char) => char.charCodeAt(0)))
          offset += slice.bytes
          total = slice.total
          if (!slice.bytes) break
        }
        if (cancelled) return
        const blob = new Blob(parts, { type: selectedVersion.outputFormat === 'mov' ? 'video/quicktime' : 'video/mp4' })
        revoked = URL.createObjectURL(blob)
        setMediaUrl(revoked)
      }
      load().catch((err) => setError(err instanceof Error ? err.message : String(err)))
      return () => {
        cancelled = true
        if (revoked) URL.revokeObjectURL(revoked)
      }
    }, [call, selectedVersion])

    const saveDraft = useCallback(async (patch) => {
      const nextDraft = { ...draft, ...patch }
      setLibrary((current) => ({ ...current, draft: nextDraft }))
      try {
        const next = await call('effect', 'aivideo.update', { draft: nextDraft })
        setLibrary(next)
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err))
      }
    }, [call, draft])

    useEffect(() => {
      const refs = library?.draft?.references || []
      for (const item of refs) {
        if (!item?.path) continue
        const cur = refPreviewUrls[item.path]
        if (cur || hydratingRefPaths.current.has(item.path)) continue
        hydratingRefPaths.current.add(item.path)
        ;(async () => {
          try {
            const parts = []
            let offset = 0
            let total = 1
            while (offset < total) {
              const slice = await call('query', 'aivideo.media', { path: item.path, offset })
              parts.push(Uint8Array.from(atob(slice.data || ''), (ch) => ch.charCodeAt(0)))
              offset += slice.bytes
              total = slice.total
              if (!slice.bytes) break
            }
            const lower = item.path.toLowerCase()
            const mime = lower.endsWith('.png')
              ? 'image/png'
              : lower.endsWith('.webp')
                ? 'image/webp'
                : lower.endsWith('.avif')
                  ? 'image/avif'
                  : 'image/jpeg'
            const blobUrl = URL.createObjectURL(new Blob(parts, { type: mime }))
            setRefPreviewUrls((prev) => ({ ...prev, [item.path]: blobUrl }))
          } catch {
            // keep fallback gracefully
          } finally {
            hydratingRefPaths.current.delete(item.path)
          }
        })()
      }
    }, [call, library?.draft?.references, refPreviewUrls])

    useEffect(() => {
      const paths = []
      for (const asset of library?.assets || []) {
        const version = currentVersion(asset)
        if (version?.posterPath) paths.push(version.posterPath)
        if (version?.lastFramePath) paths.push(version.lastFramePath)
      }
      for (const path of paths) {
        if (frameUrls[path] || hydratingFrames.current.has(path)) continue
        hydratingFrames.current.add(path)
        const lower = path.toLowerCase()
        const mime = lower.endsWith('.png') ? 'image/png' : lower.endsWith('.webp') ? 'image/webp' : 'image/jpeg'
        loadWorkspaceBlob(call, path, mime)
          .then((blob) => {
            const blobUrl = URL.createObjectURL(blob)
            setFrameUrls((prev) => ({ ...prev, [path]: blobUrl }))
          })
          .catch(() => {})
          .finally(() => hydratingFrames.current.delete(path))
      }
    }, [call, library?.assets, frameUrls])

    useEffect(() => {
      let version
      for (const asset of library?.assets || []) {
        const current = currentVersion(asset)
        if (current?.status === 'succeeded' && current.path && (!current.posterPath || !current.lastFramePath)) {
          version = current
          break
        }
      }
      if (!version || frameAttempted.current.has(version.id)) return undefined
      frameAttempted.current.add(version.id)
      let objectUrl = ''
      ;(async () => {
        try {
          const blob = await loadWorkspaceBlob(call, version.path, version.outputFormat === 'mov' ? 'video/quicktime' : 'video/mp4')
          objectUrl = URL.createObjectURL(blob)
          const frames = await captureEnds(objectUrl, { poster: !version.posterPath, last: !version.lastFramePath })
          const payload = { versionId: version.id }
          if (frames.poster) payload.posterPath = await uploadImageBlob(call, frames.poster)
          if (frames.last) payload.lastFramePath = await uploadImageBlob(call, frames.last)
          const next = await call('effect', 'aivideo.frames', payload)
          if (next) setLibrary(next)
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err))
        } finally {
          if (objectUrl) URL.revokeObjectURL(objectUrl)
        }
      })()
      return undefined
    }, [call, library?.assets])

    useEffect(() => {
      const pick = (incoming) => {
        if (incoming?.handoffId && !consumedRemixRef.current.has(incoming.handoffId)) {
          setPendingRemix(incoming)
          return
        }
        try {
          const raw = sessionStorage.getItem('agnes:aivideo-remix-handoff')
          if (!raw) return
          const parsed = JSON.parse(raw)
          if (parsed?.handoffId && !consumedRemixRef.current.has(parsed.handoffId)) {
            setPendingRemix(parsed)
          }
        } catch {
          // ignore
        }
      }
      pick(context?.selection?.remix)
      const onEvent = (event) => pick(event?.detail)
      window.addEventListener('agnes:aivideo-remix', onEvent)
      return () => window.removeEventListener('agnes:aivideo-remix', onEvent)
    }, [context?.selection])

    useEffect(() => {
      if (!pendingRemix?.handoffId || !library?.draft || !model) return
      if (consumedRemixRef.current.has(pendingRemix.handoffId)) return
      consumedRemixRef.current.add(pendingRemix.handoffId)
      try {
        sessionStorage.removeItem('agnes:aivideo-remix-handoff')
      } catch {
        // ignore
      }
      const allowedDurations = [-1, ...sequence(model.duration.min, Math.min(model.duration.max, 15))]
      if (model.duration.max > 15) allowedDurations.push(model.duration.max)
      const rawDuration = Number(pendingRemix.durationSec)
      let matchedDuration = model.duration.default
      if (Number.isFinite(rawDuration) && rawDuration > 0) {
        matchedDuration = allowedDurations
          .filter((d) => d > 0)
          .reduce((best, cur) => (Math.abs(cur - rawDuration) < Math.abs(best - rawDuration) ? cur : best), model.duration.default)
      }
      const matchedRatio = model.ratios.includes(pendingRemix.ratioLabel) ? pendingRemix.ratioLabel : model.defaultRatio
      const normRes = String(pendingRemix.resolution || '').toLowerCase()
      const matchedRes = model.resolutions.includes(normRes) ? normRes : model.defaultResolution
      const rawRefPaths = [
        ...(Array.isArray(pendingRemix.referencePaths) ? pendingRemix.referencePaths : []),
        ...(pendingRemix.referencePaths?.length ? [] : pendingRemix.coverPath ? [pendingRemix.coverPath] : []),
      ]
        .filter((p, idx, arr) => typeof p === 'string' && p.trim() && arr.indexOf(p) === idx)
        .slice(0, model.maxReferenceImages || 4)
      const mode = pendingRemix.mode === 'frames' ? 'frames' : rawRefPaths.length > 0 ? 'reference' : 'reference'
      const nextRefs = rawRefPaths.map((path, idx) => ({
        name: path.split('/').pop() || `ref-${idx + 1}`,
        role: mode === 'frames' ? (idx === 0 ? 'first_frame' : 'last_frame') : 'reference',
        path,
      }))
      setSelection(null)
      setRemixBanner({
        title: pendingRemix.title || '素材同款',
        ratio: matchedRatio,
        duration: matchedDuration,
        resolution: matchedRes,
        refCount: nextRefs.length,
      })
      void saveDraft({
        prompt: pendingRemix.prompt || '',
        mode,
        ratio: matchedRatio,
        duration: matchedDuration,
        resolution: matchedRes,
        generateAudio: pendingRemix.generateAudio !== false,
        references: nextRefs,
      })
      setPendingRemix(null)
    }, [library?.draft, model, pendingRemix, saveDraft])

    const onFiles = async (files, role) => {
      const list = [...files].slice(0, 4)
      const references = [...(draft.references || [])]
      for (const file of list) {
        if (!file.type.startsWith('image/')) continue
        const uploadId = `up-${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`
        const chunks = await fileToChunks(file)
        let saved
        for (let index = 0; index < chunks.length; index += 1) {
          saved = await call('effect', 'aivideo.upload', {
            uploadId,
            index,
            count: chunks.length,
            name: file.name,
            mime: file.type,
            data: encodeChunk(chunks[index]),
          })
        }
        if (saved?.path) {
          const item = { name: file.name, role, path: saved.path, previewUrl: URL.createObjectURL(file) }
          if (role === 'reference') references.push(item)
          else {
            const kept = references.filter((row) => row.role !== role)
            references.splice(0, references.length, ...kept, item)
          }
        }
      }
      const next = role === 'reference'
        ? references.filter((item) => item.role === 'reference').slice(-4)
        : references.filter((item) => item.role === 'first_frame' || item.role === 'last_frame')
      await saveDraft({ references: next, mode: role === 'reference' ? 'reference' : 'frames' })
    }

    const generate = async () => {
      if (!draft) return
      const hasImage = (draft.references || []).length > 0
      if (!draft.prompt.trim() && !(draft.mode !== 'text' && hasImage)) {
        setError('先写提示词，或添加参考图 / 首帧。')
        return
      }
      setBusy(true)
      setError('')
      try {
        const next = await call('effect', 'aivideo.submit', {
          ...draft,
          prompt: draft.prompt.trim(),
          assetId: selection?.reuseAssetId,
          draft,
          references: draft.references,
        })
        setLibrary(next)
        setSelection(null)
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err))
      } finally {
        setBusy(false)
      }
    }

    const groups = useMemo(() => {
      const map = new Map()
      for (const asset of library?.assets || []) {
        const label = dayLabel(asset.createdAt)
        if (!map.has(label)) map.set(label, [])
        map.get(label).push(asset)
      }
      return [...map.entries()]
    }, [library])

    if (!library || !draft || !model) {
      return <div className="av-root" data-testid="av-loading">正在打开 AI 视频…</div>
    }

    const ratioLocked = draft.mode === 'frames' && model.frameRatio
    const durations = [-1, ...sequence(model.duration.min, Math.min(model.duration.max, 15))]
    if (model.duration.max > 15) durations.push(model.duration.max)

    return (
      <div className="av-root" data-testid="av-root">
        {!selected && (
          <aside className="av-dock" aria-label="视频参数">
            <header className="av-project">
              <span className="av-mark" aria-hidden="true" />
              <input
                aria-label="项目名称"
                value={library.project.name}
                onChange={(event) => setLibrary({ ...library, project: { ...library.project, name: event.target.value } })}
                onBlur={(event) => call('effect', 'aivideo.update', { projectName: event.target.value }).then(setLibrary)}
              />
            </header>
              <div className="av-tabs" role="group" aria-label="素材方式">
              <button type="button" data-testid="av-mode-reference" aria-pressed={draft.mode !== 'frames'} onClick={() => saveDraft({ mode: 'reference' })}>参考素材</button>
              <button type="button" data-testid="av-mode-frames" aria-pressed={draft.mode === 'frames'} onClick={() => saveDraft({ mode: 'frames' })}>首尾帧</button>
            </div>
            {remixBanner && (
              <div className="av-remix-banner" data-testid="av-remix-banner">
                <div>
                  <strong>已载入同款素材</strong>
                  <span>{remixBanner.title}</span>
                  <small>{remixBanner.duration}s · {remixBanner.ratio} · {remixBanner.resolution}{remixBanner.refCount ? ` · ${remixBanner.refCount} 张参考` : ''}</small>
                </div>
                <button type="button" aria-label="关闭同款提示" onClick={() => setRemixBanner(null)}>×</button>
              </div>
            )}
            <div className="av-dock-scroll">
              {draft.mode === 'frames' ? (
                <FrameSlots
                  references={draft.references}
                  refPreviewUrls={refPreviewUrls}
                  endFrame={model.endFrame}
                  onAdd={(role) => {
                    frameRole.current = role
                    fileRef.current?.click()
                  }}
                  onRemove={(role) => saveDraft({ references: draft.references.filter((item) => item.role !== role) })}
                  onSwap={() => {
                    const first = draft.references.find((item) => item.role === 'first_frame')
                    const last = draft.references.find((item) => item.role === 'last_frame')
                    const next = []
                    if (last) next.push({ ...last, role: 'first_frame' })
                    if (first) next.push({ ...first, role: 'last_frame' })
                    saveDraft({ references: next })
                  }}
                />
              ) : (
                <section className="av-card">
                  <div className="av-card-head">
                    <h3>参考素材</h3>
                    <span>{draft.references.filter((item) => item.role === 'reference').length} / {model.maxReferenceImages}</span>
                    {draft.references.length > 0 && <button type="button" onClick={() => saveDraft({ references: [] })}>清空</button>}
                  </div>
                  <div className="av-refs">
                    {draft.references.filter((item) => item.role === 'reference').map((item) => {
                      const src =
                        refPreviewUrls[item.path] ||
                        (String(item.previewUrl || '').startsWith('blob:') ? '' : item.previewUrl) ||
                        ''
                      return (
                        <figure key={item.path} className="av-ref" data-testid="av-ref-item">
                          {src ? (
                            <img src={src} alt={item.name} />
                          ) : (
                            <div className="av-ref-loading" aria-hidden="true" />
                          )}
                          <figcaption>{item.name}</figcaption>
                          <button type="button" aria-label={`移除 ${item.name}`} onClick={() => saveDraft({ references: draft.references.filter((row) => row !== item) })}>×</button>
                        </figure>
                      )
                    })}
                    <button type="button" className="av-add" data-testid="av-add-reference" onClick={() => { frameRole.current = 'reference'; fileRef.current?.click() }}>添加参考</button>
                  </div>
                </section>
              )}
              <label className="av-field">
                <span>提示词</span>
                <textarea data-testid="av-prompt" rows={5} maxLength={2000} value={draft.prompt} placeholder="描述镜头、动作和声音" onChange={(event) => saveDraft({ prompt: event.target.value })} />
              </label>
              <fieldset className="av-choices">
                <legend>时长</legend>
                <div data-testid="av-duration">
                  {durations.map((value) => (
                    <button type="button" key={value} aria-pressed={Number(draft.duration) === value} onClick={() => saveDraft({ duration: value })}>{value === -1 ? '自动' : `${value}s`}</button>
                  ))}
                </div>
              </fieldset>
              <fieldset className="av-choices">
                <legend>宽高比</legend>
                <div data-testid="av-ratio">
                  {(ratioLocked ? [model.frameRatio] : model.ratios).map((value) => (
                    <button type="button" key={value} disabled={Boolean(ratioLocked)} aria-pressed={(ratioLocked ? model.frameRatio : draft.ratio) === value} onClick={() => saveDraft({ ratio: value })}>{value}</button>
                  ))}
                </div>
                {ratioLocked && <p className="av-hint">首尾帧成片跟随首帧比例，只能使用 adaptive。</p>}
              </fieldset>
              <fieldset className="av-choices">
                <legend>分辨率</legend>
                <div data-testid="av-resolution">
                  {model.resolutions.map((value) => (
                    <button type="button" key={value} aria-pressed={draft.resolution === value} onClick={() => saveDraft({ resolution: value })}>{value}</button>
                  ))}
                </div>
              </fieldset>
              <label className="av-inline"><span>生成数量</span><input data-testid="av-count" type="number" min={1} max={4} value={draft.count} onChange={(event) => saveDraft({ count: Math.max(1, Math.min(4, Number(event.target.value) || 1)) })} /></label>
              <label className="av-inline"><span>同步声音</span><input data-testid="av-audio" type="checkbox" checked={draft.generateAudio} onChange={(event) => saveDraft({ generateAudio: event.target.checked })} /></label>
              <label className="av-field">
                <span>模型</span>
                <select data-testid="av-model" value={draft.model} onChange={(event) => {
                  const next = library.models.find((item) => item.id === event.target.value)
                  saveDraft({
                    model: event.target.value,
                    resolution: next.resolutions.includes(draft.resolution) ? draft.resolution : next.defaultResolution,
                    ratio: next.ratios.includes(draft.ratio) ? draft.ratio : next.defaultRatio,
                    outputFormat: next.formats.includes(draft.outputFormat) ? draft.outputFormat : next.defaultFormat,
                  })
                }}>
                  {library.models.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
                </select>
              </label>
              <button type="button" className="av-disclosure" aria-expanded={advanced} onClick={() => setAdvanced((value) => !value)}>更多参数</button>
              {advanced && (
                <div className="av-advanced" data-testid="av-advanced">
                  <label className="av-inline"><span>格式</span><select value={draft.outputFormat} onChange={(event) => saveDraft({ outputFormat: event.target.value })}>{model.formats.map((item) => <option key={item}>{item}</option>)}</select></label>
                  <label className="av-inline"><span>水印</span><input type="checkbox" checked={draft.watermark} onChange={(event) => saveDraft({ watermark: event.target.checked })} /></label>
                  <label className="av-inline"><span>返回尾帧</span><input data-testid="av-last-frame" type="checkbox" checked={draft.returnLastFrame} onChange={(event) => saveDraft({ returnLastFrame: event.target.checked })} /></label>
                  <label className="av-inline"><span>种子</span><input inputMode="numeric" value={draft.seed} onChange={(event) => saveDraft({ seed: event.target.value.replace(/[^\d]/g, '').slice(0, 10) })} /></label>
                </div>
              )}
            </div>
            {error && <p className="av-error" role="alert">{error}</p>}
            <button type="button" className="av-generate" data-testid="av-generate" disabled={busy} onClick={generate}>{busy ? '正在提交…' : '生成视频'}</button>
            <input ref={fileRef} hidden type="file" accept="image/png,image/jpeg,image/webp" multiple={draft.mode !== 'frames'} onChange={(event) => { onFiles(event.target.files, frameRole.current); event.target.value = '' }} />
          </aside>
        )}
        <main className="av-stage">
          {selected && selectedVersion ? (
            <AssetDetail
              project={library.project.name}
              asset={selected}
              version={selectedVersion}
              mediaUrl={mediaUrl}
              poster={frameUrls[selectedVersion.posterPath] || frameUrls[selectedVersion.lastFramePath]}
              onBack={() => setSelection(null)}
              onVersion={(versionId) => setSelection({ assetId: selected.id, versionId })}
              onRename={(name) => call('effect', 'aivideo.update', { assetId: selected.id, name }).then(setLibrary)}
              onFavorite={() => call('effect', 'aivideo.update', { assetId: selected.id, favorite: !selected.favorite }).then(setLibrary)}
              onCurrent={() => call('effect', 'aivideo.update', { assetId: selected.id, currentVersionId: selectedVersion.id }).then(setLibrary)}
              onTrash={() => { call('effect', 'aivideo.update', { assetId: selected.id, trashed: true }).then(setLibrary); setSelection(null) }}
              onUse={(role) => {
                const path = role === 'last_frame'
                  ? selectedVersion.lastFramePath
                  : role === 'first_frame'
                    ? selectedVersion.posterPath || selectedVersion.references?.[0]?.path
                    : selectedVersion.references?.[0]?.path
                if (!path) {
                  setError(role === 'last_frame' ? '尾帧还在从成片里提取。' : '这个版本没有可用的画面文件。')
                  return
                }
                const reference = { name: selected.name, role: role === 'last_frame' ? 'first_frame' : role, path, previewUrl: frameUrls[path] || refPreviewUrls[path] }
                saveDraft({
                  mode: role === 'reference' ? 'reference' : 'frames',
                  prompt: selectedVersion.prompt,
                  references: role === 'reference' ? [reference] : [reference],
                })
                setSelection({ reuseAssetId: role === 'edit' ? selected.id : undefined })
              }}
            />
          ) : groups.length === 0 ? (
            <Guide
              onRecreate={() => saveDraft({ prompt: GUIDE_PROMPT, duration: 5, ratio: '16:9', resolution: '480p', mode: 'reference', model: 'doubao-seedance-2-5-260628' })}
            />
          ) : (
            <section className="av-library" data-testid="av-library" aria-label="生成结果">
              {groups.map(([label, assets]) => (
                <div key={label}>
                  <h2>{label}</h2>
                  <div className="av-grid">
                    {assets.map((asset) => {
                      const version = currentVersion(asset)
                      const cover = frameUrls[version?.posterPath] || frameUrls[version?.lastFramePath] || version?.posterUrl || version?.previewUrl
                      return (
                        <button type="button" key={asset.id} className="av-tile" data-testid="av-tile" onClick={() => setSelection({ assetId: asset.id, versionId: version?.id })}>
                          <span className="av-tile-media" data-status={version?.status}>
                            {cover ? <img data-testid="av-poster" src={cover} alt="" /> : <i />}
                            {version?.status === 'running' && <em>生成中</em>}
                          </span>
                          <strong>{asset.name}</strong>
                          <small>{library.project.name} · {version?.duration === -1 ? '自动' : `${version?.duration || '—'}s`} · {version?.ratio} · {version?.resolution}</small>
                        </button>
                      )
                    })}
                  </div>
                </div>
              ))}
            </section>
          )}
        </main>
      </div>
    )
  }
}

function sequence(min, max) {
  const values = []
  for (let value = min; value <= max; value += 1) if ([4, 5, 6, 8, 10, 12, 15].includes(value)) values.push(value)
  if (!values.includes(min)) values.unshift(min)
  return values
}

function FrameSlots({ references, refPreviewUrls, endFrame, onAdd, onRemove, onSwap }) {
  const first = references.find((item) => item.role === 'first_frame')
  const last = references.find((item) => item.role === 'last_frame')
  return (
    <section className="av-card" data-testid="av-frames">
      <div className="av-card-head"><h3>首尾帧</h3><span>可选</span></div>
      <div className="av-frames">
        <FrameSlot label="首帧" item={first} previewUrl={first?.path ? refPreviewUrls?.[first.path] : ''} onAdd={() => onAdd('first_frame')} onRemove={() => onRemove('first_frame')} />
        <button type="button" className="av-swap" aria-label="交换首尾帧" onClick={onSwap}>交换</button>
        {endFrame ? <FrameSlot label="尾帧" item={last} previewUrl={last?.path ? refPreviewUrls?.[last.path] : ''} onAdd={() => onAdd('last_frame')} onRemove={() => onRemove('last_frame')} /> : <div className="av-frame is-disabled">当前模型只有首帧</div>}
      </div>
    </section>
  )
}

function FrameSlot({ label, item, previewUrl, onAdd, onRemove }) {
  if (!item) return <button type="button" className="av-frame" onClick={onAdd}>添加{label}</button>
  return (
    <div className="av-frame is-filled">
      {(previewUrl || item.previewUrl) && <img src={previewUrl || item.previewUrl} alt="" />}
      <span>{label}</span>
      <button type="button" aria-label={`移除${label}`} onClick={onRemove}>×</button>
    </div>
  )
}

function Guide({ onRecreate }) {
  return (
    <section className="av-guide" data-testid="av-guide">
      <h2>三步制作视频大片</h2>
      <p>从参考素材到动态画面，让你的想法动起来。</p>
      <ol>
        <li>
          <h3><span>01</span>添加参考</h3>
          <p>可以是人物、场景等任意参考图。</p>
          <div className="av-guide-art" aria-hidden="true"><b>场景参考</b><b>人物参考</b></div>
        </li>
        <li>
          <h3><span>02</span>输入提示词</h3>
          <p>描述你想要的画面，并设置生成参数。</p>
          <div className="av-guide-prompt">
            <p>镜头环绕<strong>人物参考</strong>，夜雨停在<strong>场景参考</strong>上空。</p>
            <div><span>5s</span><span>16:9</span><span>480p</span></div>
          </div>
        </li>
        <li>
          <h3><span>03</span>一键生成</h3>
          <p>下载成片，或继续精修。</p>
          <div className="av-guide-player" aria-hidden="true" />
        </li>
      </ol>
      <button type="button" data-testid="av-recreate" onClick={onRecreate}>试玩这个镜头</button>
    </section>
  )
}

function AssetDetail({ project, asset, version, mediaUrl, poster, onBack, onVersion, onRename, onFavorite, onCurrent, onTrash, onUse }) {
  const [name, setName] = useState(asset.name)
  const [copied, setCopied] = useState(false)
  useEffect(() => setName(asset.name), [asset.name])
  const number = asset.versions.findIndex((item) => item.id === version.id) + 1
  return (
    <section className="av-detail" data-testid="av-detail" aria-label="资产详情">
      <header>
        <button type="button" onClick={onBack}>返回</button>
        <input aria-label="资产名称" value={name} onChange={(event) => setName(event.target.value)} onBlur={() => name.trim() && name !== asset.name && onRename(name.trim())} />
        <span className="av-badge">V{number}</span>
        <a href={mediaUrl || undefined} download={`${asset.name}.mp4`}>下载</a>
      </header>
      <div className="av-detail-body">
        <div className="av-player">
          {mediaUrl && !String(mediaUrl).startsWith('data:image') ? <video data-testid="av-player" src={mediaUrl} poster={poster || version.posterUrl || undefined} controls playsInline /> : poster || version.posterUrl || (mediaUrl && String(mediaUrl).startsWith('data:image') ? mediaUrl : '') ? <img data-testid="av-player" src={poster || version.posterUrl || mediaUrl} alt="" /> : <div className="av-player-empty">{version.status === 'running' ? '正在生成…' : version.path ? '正在读取成片…' : '没有可播放的文件'}</div>}
          <footer><span>{version.resolution}</span><span>{formatBytes(version.bytes)}</span><span>V{number}{version.id === asset.currentVersionId ? ' · 当前' : ''}</span></footer>
        </div>
        <aside aria-label="资产信息">
          <h2>{asset.name}</h2>
          <p className="av-status">{version.status === 'succeeded' ? '已完成' : version.status === 'failed' ? '失败' : '生成中'} · {project}</p>
          <dl>
            <dt>创建时间</dt><dd>{new Date(version.createdAt).toLocaleString()}</dd>
            <dt>时长</dt><dd>{version.duration === -1 ? '自动' : `${version.duration}s`}</dd>
            <dt>分辨率</dt><dd>{version.resolution}</dd>
            <dt>宽高比</dt><dd>{version.ratio}</dd>
            <dt>格式</dt><dd>{version.outputFormat || 'mp4'}</dd>
            <dt>大小</dt><dd>{formatBytes(version.bytes)}</dd>
            <dt>模型</dt><dd>{version.modelLabel || version.model}</dd>
            <dt>声音</dt><dd>{version.generateAudio ? '开' : '关'}</dd>
          </dl>
          <h3>提示词</h3>
          <p className="av-prompt-copy">{version.prompt || '（无提示词）'}</p>
          <div className="av-actions">
            <button type="button" onClick={() => onFavorite()}>{asset.favorite ? '已收藏' : '收藏'}</button>
            <button type="button" onClick={() => { navigator.clipboard?.writeText(version.prompt || ''); setCopied(true) }}>{copied ? '已复制' : '复制提示词'}</button>
            <button type="button" onClick={() => onUse('reference')}>用作参考</button>
            <button type="button" onClick={() => onUse('first_frame')}>用作首帧</button>
            <button type="button" onClick={() => onUse('last_frame')}>从尾帧继续</button>
            <button type="button" onClick={() => onUse('edit')}>作为新版本编辑</button>
          </div>
          <section className="av-history" data-testid="av-version-history" aria-label="版本历史">
            <h3>版本历史 <span>{asset.versions.length}</span></h3>
            {[...asset.versions].reverse().map((item, index) => (
              <button type="button" key={item.id} aria-pressed={item.id === version.id} onClick={() => onVersion(item.id)}>
                <strong>V{asset.versions.length - index}{item.id === asset.currentVersionId ? ' 当前' : ''}</strong>
                <small>{new Date(item.createdAt).toLocaleString()} · {item.resolution}</small>
              </button>
            ))}
            {version.id !== asset.currentVersionId && <button type="button" onClick={onCurrent}>设为当前版本</button>}
          </section>
          <button type="button" className="av-quiet" onClick={onTrash}>移到回收站</button>
        </aside>
      </div>
    </section>
  )
}
