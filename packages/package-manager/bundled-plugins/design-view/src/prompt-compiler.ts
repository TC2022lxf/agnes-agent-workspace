export interface DesignImageArtifact {
  readonly sha256: string
  readonly size: number
  readonly mime: string
}

export interface DesignImageItem {
  readonly id: string
  readonly name: string
  readonly savedPath?: string | undefined
  readonly laneId: string
  readonly artifact: DesignImageArtifact
  readonly seq?: number | undefined
}

export interface DesignAnnotation {
  readonly id: number
  readonly kind: 'pin' | 'box'
  readonly x: number
  readonly y: number
  readonly w?: number | undefined
  readonly h?: number | undefined
  readonly note: string
}

export interface DesignReferenceImage {
  readonly id: string
  readonly source: 'session' | 'upload'
  readonly name: string
  readonly savedPath?: string | undefined
  readonly mimeType: string
  readonly base64?: string | undefined
  readonly previewUrl?: string | undefined
  readonly artifactSha256?: string | undefined
}

export type DesignPromptBlock =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'image'; readonly data: string; readonly mimeType: string }

function pct(value: number): string {
  return `${Math.round(Math.max(0, Math.min(1, value)) * 100)}%`
}

function formatAnnotationLine(mark: DesignAnnotation, zh: boolean): string {
  const note = mark.note.trim() || (zh ? '请按此标记位置调整' : 'Adjust this marked area')
  if (mark.kind === 'box') {
    const w = mark.w ?? 0
    const h = mark.h ?? 0
    return zh
      ? `- #${mark.id} [框选区域 left=${pct(mark.x)}, top=${pct(mark.y)}, width=${pct(w)}, height=${pct(h)}]: ${note}`
      : `- #${mark.id} [Box region left=${pct(mark.x)}, top=${pct(mark.y)}, width=${pct(w)}, height=${pct(h)}]: ${note}`
  }
  return zh
    ? `- #${mark.id} [落点标记 x=${pct(mark.x)}, y=${pct(mark.y)}]: ${note}`
    : `- #${mark.id} [Pin x=${pct(mark.x)}, y=${pct(mark.y)}]: ${note}`
}

/** Compile spatial canvas annotations, notes, and optional references into structured ContentBlocks for the main agent. */
export function compileDesignEditPrompt(input: {
  readonly target: DesignImageItem
  readonly annotations: readonly DesignAnnotation[]
  readonly overallNote?: string | undefined
  readonly references?: readonly DesignReferenceImage[] | undefined
  readonly annotatedPreview?: { readonly base64: string; readonly mimeType: string } | undefined
  readonly locale?: string | undefined
}): DesignPromptBlock[] {
  const zh = input.locale?.toLowerCase().startsWith('zh') ?? false
  const targetRef = input.target.savedPath || input.target.name
  const shaShort = input.target.artifact.sha256.slice(0, 12)
  const lines: string[] = zh
    ? [
        `请基于我在设计视图中标记的以下修改要求编辑目标图片：`,
        `目标原图：${targetRef}（artifact sha256:${shaShort}，未涂改原始资产）`,
      ]
    : [
        `Please edit the target image according to these Design View annotations:`,
        `Target original image: ${targetRef} (artifact sha256:${shaShort}, unmodified source asset)`,
      ]

  if (input.annotations.length > 0) {
    lines.push(zh ? '局部标注清单：' : 'Spatial annotations:')
    for (const mark of input.annotations) {
      lines.push(formatAnnotationLine(mark, zh))
    }
  }

  const extra = input.overallNote?.trim()
  if (extra) {
    lines.push(zh ? `整体补充说明：${extra}` : `Additional notes: ${extra}`)
  }

  const refs = input.references ?? []
  if (refs.length > 0) {
    lines.push(zh ? '附加参考图：' : 'Reference images:')
    for (const ref of refs) {
      const refTarget = ref.savedPath || ref.name
      lines.push(
        ref.source === 'session'
          ? zh
            ? `- 会话图片参考：${refTarget}${ref.artifactSha256 ? ` (sha256:${ref.artifactSha256.slice(0, 12)})` : ''}`
            : `- Session image reference: ${refTarget}${ref.artifactSha256 ? ` (sha256:${ref.artifactSha256.slice(0, 12)})` : ''}`
          : zh
            ? `- 本地上传参考图：${ref.name}（见随附图像）`
            : `- Uploaded reference image: ${ref.name} (attached)`,
      )
    }
  }

  if (input.annotatedPreview) {
    lines.push(
      zh
        ? '定位说明：随附的标注预览图包含序号标签，仅用于帮助你精确对齐 #1/#2 的空间位置；调用改图工具时请以原图为基础进行编辑，不要保留标注数字或选框线条。'
        : 'Placement guide: The attached annotated preview image highlights numbered markers only to show exact spatial coordinates; edit from the clean original image and do not draw any marker numbers or boxes in the output.',
    )
  }

  const blocks: DesignPromptBlock[] = [{ type: 'text', text: lines.join('\n') }]
  if (input.annotatedPreview) {
    blocks.push({
      type: 'image',
      data: input.annotatedPreview.base64,
      mimeType: input.annotatedPreview.mimeType,
    })
  }
  for (const ref of refs) {
    if (ref.base64 && ref.mimeType) {
      blocks.push({ type: 'image', data: ref.base64, mimeType: ref.mimeType })
    }
  }
  return blocks
}

export function readCanvasThemeColors(element: Element): {
  readonly accent: string
  readonly ink: string
  readonly badgeText: string
} {
  const styles = getComputedStyle(element)
  return {
    accent: styles.getPropertyValue('--agnes-status-danger-solid').trim() || 'Highlight',
    ink: styles.getPropertyValue('--agnes-brand-primary').trim() || 'Highlight',
    badgeText: styles.getPropertyValue('--agnes-button-primary-content').trim() || 'HighlightText',
  }
}

export function drawAnnotationsOnContext(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  annotations: readonly DesignAnnotation[],
  colors: { readonly accent: string; readonly ink: string; readonly badgeText: string },
  activeId?: number,
): void {
  const scale = Math.max(1, Math.min(width, height) / 480)
  const radius = Math.round(12 * scale)
  const fontSize = Math.round(12 * scale)
  ctx.save()
  ctx.lineWidth = Math.max(2, Math.round(2.5 * scale))
  ctx.font = `600 ${fontSize}px system-ui, sans-serif`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'

  for (const mark of annotations) {
    const stroke = mark.id === activeId ? colors.ink : colors.accent
    if (mark.kind === 'box') {
      const bx = mark.x * width
      const by = mark.y * height
      const bw = Math.max(4, (mark.w ?? 0) * width)
      const bh = Math.max(4, (mark.h ?? 0) * height)
      ctx.strokeStyle = stroke
      ctx.setLineDash([Math.round(6 * scale), Math.round(4 * scale)])
      ctx.strokeRect(bx, by, bw, bh)
      ctx.setLineDash([])
      ctx.fillStyle = stroke
      ctx.beginPath()
      ctx.arc(bx + radius * 0.9, by + radius * 0.9, radius, 0, Math.PI * 2)
      ctx.fill()
      ctx.fillStyle = colors.badgeText
      ctx.fillText(String(mark.id), bx + radius * 0.9, by + radius * 0.9)
    } else {
      const px = mark.x * width
      const py = mark.y * height
      ctx.fillStyle = stroke
      ctx.strokeStyle = colors.badgeText
      ctx.beginPath()
      ctx.arc(px, py, radius, 0, Math.PI * 2)
      ctx.fill()
      ctx.stroke()
      ctx.fillStyle = colors.badgeText
      ctx.fillText(String(mark.id), px, py)
    }
  }
  ctx.restore()
}

/** Render an offscreen annotated preview image (scaled <= maxEdge JPEG) for spatial grounding. */
export function compositeAnnotatedImage(
  image: HTMLImageElement,
  annotations: readonly DesignAnnotation[],
  colors: { readonly accent: string; readonly ink: string; readonly badgeText: string },
  maxEdge = 1536,
): { readonly base64: string; readonly mimeType: 'image/jpeg' } | undefined {
  const natW = image.naturalWidth || image.width
  const natH = image.naturalHeight || image.height
  if (!natW || !natH) return undefined
  const scale = Math.min(1, maxEdge / Math.max(natW, natH))
  const w = Math.max(1, Math.round(natW * scale))
  const h = Math.max(1, Math.round(natH * scale))
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')
  if (!ctx) return undefined
  ctx.drawImage(image, 0, 0, w, h)
  drawAnnotationsOnContext(ctx, w, h, annotations, colors)
  const dataUrl = canvas.toDataURL('image/jpeg', 0.88)
  const comma = dataUrl.indexOf(',')
  if (comma < 0) return undefined
  return { base64: dataUrl.slice(comma + 1), mimeType: 'image/jpeg' }
}

/** Encode an uploaded File into a bounded <= 1536px JPEG/PNG base64 block for prompt submission. */
export async function encodeUploadedImage(
  file: File,
  maxEdge = 1536,
): Promise<{ readonly base64: string; readonly mimeType: string; readonly previewUrl: string }> {
  const objectUrl = URL.createObjectURL(file)
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image()
      el.onload = () => resolve(el)
      el.onerror = () => reject(new Error(`Failed to decode reference image: ${file.name}`))
      el.src = objectUrl
    })
    const natW = img.naturalWidth || img.width
    const natH = img.naturalHeight || img.height
    const scale = Math.min(1, maxEdge / Math.max(natW, natH))
    const w = Math.max(1, Math.round(natW * scale))
    const h = Math.max(1, Math.round(natH * scale))
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Canvas 2D context unavailable')
    ctx.drawImage(img, 0, 0, w, h)
    const mimeType = file.type === 'image/png' && w * h <= 1024 * 1024 ? 'image/png' : 'image/jpeg'
    const dataUrl = canvas.toDataURL(mimeType, 0.88)
    const comma = dataUrl.indexOf(',')
    return {
      base64: comma >= 0 ? dataUrl.slice(comma + 1) : '',
      mimeType,
      previewUrl: dataUrl,
    }
  } finally {
    URL.revokeObjectURL(objectUrl)
  }
}
