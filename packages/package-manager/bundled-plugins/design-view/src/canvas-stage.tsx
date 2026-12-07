import { useCallback, useEffect, useRef, useState } from 'react'
import { type DesignAnnotation, drawAnnotationsOnContext, readCanvasThemeColors } from './prompt-compiler.js'

type DraftBox = {
  readonly startX: number
  readonly startY: number
  readonly currentX: number
  readonly currentY: number
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value))
}

export function CanvasStage({
  imageUrl,
  alt,
  mode,
  annotations,
  activeId,
  hint,
  onAddPin,
  onAddBox,
  onSelectMark,
  onImageReady,
}: {
  readonly imageUrl: string
  readonly alt: string
  readonly mode: 'pin' | 'box'
  readonly annotations: readonly DesignAnnotation[]
  readonly activeId?: number | undefined
  readonly hint: string
  readonly onAddPin: (x: number, y: number) => void
  readonly onAddBox: (x: number, y: number, w: number, h: number) => void
  readonly onSelectMark: (id: number) => void
  readonly onImageReady: (img: HTMLImageElement | null) => void
}) {
  const imgRef = useRef<HTMLImageElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const [size, setSize] = useState<{ readonly w: number; readonly h: number }>({ w: 0, h: 0 })
  const [draftBox, setDraftBox] = useState<DraftBox | null>(null)

  const syncCanvasSize = useCallback(() => {
    const img = imgRef.current
    if (!img) return
    const rect = img.getBoundingClientRect()
    const w = Math.max(0, Math.round(rect.width))
    const h = Math.max(0, Math.round(rect.height))
    setSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }))
  }, [])

  useEffect(() => {
    const img = imgRef.current
    if (!img || typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver(syncCanvasSize)
    observer.observe(img)
    return () => observer.disconnect()
  }, [syncCanvasSize])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || size.w <= 0 || size.h <= 0) return
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    canvas.width = Math.round(size.w * dpr)
    canvas.height = Math.round(size.h * dpr)
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, size.w, size.h)
    const colors = readCanvasThemeColors(canvas)
    drawAnnotationsOnContext(ctx, size.w, size.h, annotations, colors, activeId)
    if (draftBox) {
      const left = Math.min(draftBox.startX, draftBox.currentX) * size.w
      const top = Math.min(draftBox.startY, draftBox.currentY) * size.h
      const width = Math.abs(draftBox.currentX - draftBox.startX) * size.w
      const height = Math.abs(draftBox.currentY - draftBox.startY) * size.h
      ctx.save()
      ctx.strokeStyle = colors.ink
      ctx.lineWidth = 2
      ctx.setLineDash([6, 4])
      ctx.strokeRect(left, top, width, height)
      ctx.restore()
    }
  }, [size, annotations, activeId, draftBox])

  const normalizedPoint = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = event.currentTarget.getBoundingClientRect()
    if (!rect.width || !rect.height) return { x: 0.5, y: 0.5 }
    return {
      x: clamp01((event.clientX - rect.left) / rect.width),
      y: clamp01((event.clientY - rect.top) / rect.height),
    }
  }

  const hitExistingMark = (x: number, y: number): DesignAnnotation | undefined => {
    for (let i = annotations.length - 1; i >= 0; i--) {
      const mark = annotations[i]
      if (!mark) continue
      if (mark.kind === 'pin') {
        if (Math.hypot(x - mark.x, y - mark.y) <= 0.04) return mark
      } else {
        const w = mark.w ?? 0
        const h = mark.h ?? 0
        if (x >= mark.x && x <= mark.x + w && y >= mark.y && y <= mark.y + h) return mark
      }
    }
    return undefined
  }

  return (
    <div className="agnes-dv-stage-wrap">
      <div className="agnes-dv-stage-frame">
        <img
          ref={(node) => {
            imgRef.current = node
            onImageReady(node)
          }}
          src={imageUrl}
          alt={alt}
          className="agnes-dv-stage-img"
          onLoad={syncCanvasSize}
        />
        <canvas
          ref={canvasRef}
          data-testid="design-view-canvas"
          className="agnes-dv-canvas"
          aria-label={hint}
          onPointerDown={(event) => {
            const point = normalizedPoint(event)
            if (mode === 'box') {
              event.currentTarget.setPointerCapture?.(event.pointerId)
              setDraftBox({
                startX: point.x,
                startY: point.y,
                currentX: point.x,
                currentY: point.y,
              })
              return
            }
            const hit = hitExistingMark(point.x, point.y)
            if (hit) {
              onSelectMark(hit.id)
              return
            }
            onAddPin(point.x, point.y)
          }}
          onPointerMove={(event) => {
            if (!draftBox) return
            const point = normalizedPoint(event)
            setDraftBox((prev) => (prev ? { ...prev, currentX: point.x, currentY: point.y } : null))
          }}
          onPointerUp={(event) => {
            if (!draftBox) return
            const point = normalizedPoint(event)
            const x = Math.min(draftBox.startX, point.x)
            const y = Math.min(draftBox.startY, point.y)
            const w = Math.abs(point.x - draftBox.startX)
            const h = Math.abs(point.y - draftBox.startY)
            setDraftBox(null)
            if (w < 0.015 || h < 0.015) {
              const hit = hitExistingMark(point.x, point.y)
              if (hit) onSelectMark(hit.id)
              else onAddPin(point.x, point.y)
            } else {
              onAddBox(x, y, w, h)
            }
          }}
          onPointerCancel={() => setDraftBox(null)}
        />
      </div>
      <p className="agnes-dv-hint">{hint}</p>
    </div>
  )
}
