import { homeNavigation } from '@agnes/web-client'

function makeHandoffId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `rmx-${crypto.randomUUID()}`
  }
  return `rmx-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

export function remixImageToCanvas(material, { promptOverride } = {}) {
  const prompt = String(promptOverride ?? material?.inputs?.promptZh ?? material?.inputs?.prompt ?? '').trim()
  const referencePaths = [
    ...(material?.coverPath ? [material.coverPath] : []),
    ...(Array.isArray(material?.inputPaths) ? material.inputPaths : []),
  ]
    .filter((p, idx, arr) => typeof p === 'string' && p.trim() && arr.indexOf(p) === idx)
    .slice(0, 6)

  const handoff = {
    handoffId: makeHandoffId(),
    materialId: material.id,
    kind: 'image',
    title: material.titleZh || material.title || material.id,
    sourceLabel: material.source?.label || '素材库',
    ratioLabel: material.ratioLabel || '',
    coverPath: material.coverPath || '',
    referencePaths,
    prompt,
    createdAt: Date.now(),
  }

  try {
    sessionStorage.setItem('agnes:canvas-remix-handoff', JSON.stringify(handoff))
  } catch {
    // sessionStorage can be restricted in private frames
  }
  window.dispatchEvent(new CustomEvent('agnes:canvas-remix', { detail: handoff }))
  homeNavigation.open('canvas-studio', { remix: handoff, ts: Date.now() })
  return handoff
}

export function remixVideoToAiVideo(material, { promptOverride } = {}) {
  const prompt = String(promptOverride ?? material?.inputs?.promptZh ?? material?.inputs?.prompt ?? '').trim()
  const referencePaths = [
    ...(Array.isArray(material?.inputPaths) ? material.inputPaths : []),
    ...(material?.inputPaths?.length ? [] : material?.coverPath ? [material.coverPath] : []),
  ]
    .filter((p, idx, arr) => typeof p === 'string' && p.trim() && arr.indexOf(p) === idx)
    .slice(0, 4)

  const params = material?.inputs?.params || {}
  const handoff = {
    handoffId: makeHandoffId(),
    materialId: material.id,
    kind: 'video',
    title: material.titleZh || material.title || material.id,
    sourceLabel: material.source?.label || '素材库',
    coverPath: material.coverPath || '',
    videoPath: material.videoPath || '',
    referencePaths,
    prompt,
    mode: material?.inputs?.mode === 'frames' ? 'frames' : 'reference',
    ratioLabel: String(params.ratio || material.ratioLabel || '16:9'),
    durationSec: Number(params.duration ?? material.durationSec ?? 5) || 5,
    resolution: String(params.resolution || material.resolution || '720p').toLowerCase(),
    generateAudio: params.generateAudio !== false,
    createdAt: Date.now(),
  }

  try {
    sessionStorage.setItem('agnes:aivideo-remix-handoff', JSON.stringify(handoff))
  } catch {
    // ignore
  }
  window.dispatchEvent(new CustomEvent('agnes:aivideo-remix', { detail: handoff }))
  homeNavigation.open('ai-video', { remix: handoff, ts: Date.now() })
  return handoff
}
