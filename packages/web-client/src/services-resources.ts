import { type Context, Service } from '@agnes/cordis'
import { ARTIFACT_READ_RPC_MAX_BYTES, type ArtifactReadResult } from '@agnes/protocol'
import { downloadArtifact, readArtifactRangeBytes } from './artifact-download.js'
import { prepareHtmlPreview } from './html-preview-resources.js'
import type {
  ClientDocumentArtifact,
  ClientDocumentKind,
  ClientDocumentLoader,
  ClientDocumentResource,
  ClientImageArtifact,
  ClientImageLoader,
  ClientImageResource,
  HostAgnesClient,
} from './service-contracts.js'
import type { SessionService } from './services-session.js'

const IMAGE_MIMES = new Set(['image/png', 'image/jpeg'])
const SHA256 = /^[0-9a-f]{64}$/
export const DOCUMENT_INLINE_MAX_BYTES = 1024 * 1024
export const IMAGE_ORIGINAL_PREVIEW_MAX_BYTES = 3 * 1024 * 1024
export const IMAGE_COMPRESSED_PREVIEW_MAX_BYTES = 20 * 1024 * 1024
const IMAGE_PREVIEW_MAX_EDGE = 2048
const IMAGE_PREVIEW_QUALITY = 0.85

function hasArtifactIdentity(value: unknown): value is ClientImageArtifact {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const artifact = value as Record<string, unknown>
  return (
    typeof artifact.sha256 === 'string' &&
    SHA256.test(artifact.sha256) &&
    typeof artifact.size === 'number' &&
    Number.isSafeInteger(artifact.size) &&
    artifact.size >= 0 &&
    typeof artifact.mime === 'string' &&
    artifact.mime.length > 0 &&
    artifact.mime.length <= 128
  )
}

function isImageArtifact(value: unknown): value is ClientImageArtifact {
  return (
    hasArtifactIdentity(value) &&
    value.size <= IMAGE_COMPRESSED_PREVIEW_MAX_BYTES &&
    IMAGE_MIMES.has(value.mime)
  )
}

function isArtifact(value: unknown): value is ClientImageArtifact {
  return hasArtifactIdentity(value) && value.size <= DOCUMENT_INLINE_MAX_BYTES
}

function isPreviewArtifact(kind: ClientDocumentKind, artifact: ClientImageArtifact): boolean {
  if (kind === 'image' && IMAGE_MIMES.has(artifact.mime))
    return artifact.size <= IMAGE_COMPRESSED_PREVIEW_MAX_BYTES
  return artifact.size <= DOCUMENT_INLINE_MAX_BYTES
}

function acceptsDocumentMime(kind: ClientDocumentKind, mime: string, name?: string): boolean {
  if (kind === 'image')
    return (
      IMAGE_MIMES.has(mime) ||
      mime === 'image/svg+xml' ||
      (mime === 'application/octet-stream' && typeof name === 'string' && /\.svg$/i.test(name))
    )
  if (kind === 'pdf') return mime === 'application/pdf'
  if (kind === 'html') return mime === 'text/html'
  if (kind === 'markdown') return mime === 'text/markdown' || mime === 'text/plain'
  return mime.startsWith('text/') || mime === 'application/json' || mime === 'application/javascript'
}

function isBoundedText(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 512 &&
    ![...value].some((character) => {
      const code = character.codePointAt(0) ?? 0
      return code <= 0x1f || code === 0x7f
    })
  )
}

function sameImageArtifact(left: ClientImageArtifact, right: ClientImageArtifact): boolean {
  return left.sha256 === right.sha256 && left.size === right.size && left.mime === right.mime
}

function copyToArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(new ArrayBuffer(bytes.byteLength))
  copy.set(bytes)
  return copy.buffer
}

async function encodeCanvasPreview(
  bitmap: ImageBitmap,
  width: number,
  height: number,
): Promise<{ bytes: ArrayBuffer; mime: string } | undefined> {
  if (typeof globalThis.OffscreenCanvas === 'function') {
    const canvas = new globalThis.OffscreenCanvas(width, height)
    const context = canvas.getContext('2d')
    if (context) {
      context.drawImage(bitmap, 0, 0, width, height)
      for (const mime of ['image/webp', 'image/jpeg'] as const) {
        try {
          const blob = await canvas.convertToBlob({ type: mime, quality: IMAGE_PREVIEW_QUALITY })
          if (blob.size > 0) return { bytes: await blob.arrayBuffer(), mime: blob.type || mime }
        } catch {
          // Try next encoder fallback when an environment lacks WebP canvas export.
        }
      }
    }
  }
  const createElement = globalThis.document?.createElement?.bind(globalThis.document)
  if (!createElement) return undefined
  const canvas = createElement('canvas') as HTMLCanvasElement
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')
  if (!context || typeof canvas.toBlob !== 'function') return undefined
  context.drawImage(bitmap, 0, 0, width, height)
  for (const mime of ['image/webp', 'image/jpeg'] as const) {
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((next) => resolve(next), mime, IMAGE_PREVIEW_QUALITY),
    )
    if (blob && blob.size > 0) return { bytes: await blob.arrayBuffer(), mime: blob.type || mime }
  }
  return undefined
}

async function compressRasterForPreview(
  bytes: ArrayBuffer,
  mime: string,
): Promise<{ bytes: ArrayBuffer; mime: string; compressed: boolean }> {
  if (typeof globalThis.createImageBitmap !== 'function') return { bytes, mime, compressed: false }
  let bitmap: ImageBitmap | undefined
  try {
    bitmap = await globalThis.createImageBitmap(new Blob([bytes], { type: mime }))
    const maxEdge = Math.max(bitmap.width, bitmap.height)
    const scale = maxEdge > IMAGE_PREVIEW_MAX_EDGE ? IMAGE_PREVIEW_MAX_EDGE / maxEdge : 1
    const width = Math.max(1, Math.round(bitmap.width * scale))
    const height = Math.max(1, Math.round(bitmap.height * scale))
    const encoded = await encodeCanvasPreview(bitmap, width, height)
    if (!encoded || encoded.bytes.byteLength >= bytes.byteLength) return { bytes, mime, compressed: false }
    return { bytes: encoded.bytes, mime: encoded.mime, compressed: true }
  } catch {
    return { bytes, mime, compressed: false }
  } finally {
    bitmap?.close?.()
  }
}

function decodeBase64(value: string): ArrayBuffer {
  const binary = globalThis.atob(value)
  const bytes = new Uint8Array(new ArrayBuffer(binary.length))
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
  return bytes.buffer
}

/** Session-authorized image access for DSH components; raw URLs are intentionally not accepted. */
/** The daemon no longer holds this resource because the retention policy removed it. */
export class ClientResourceReclaimedError extends Error {
  constructor() {
    super('document resource was reclaimed by retention')
    this.name = 'ClientResourceReclaimedError'
    Object.assign(this, { code: 'artifact_reclaimed' })
  }
}

export class ClientResourceService extends Service {
  private active = true
  private readonly closed = new AbortController()
  private readonly objectUrls = new Set<string>()

  readonly images: ClientImageLoader = Object.freeze({
    load: (input) => this.loadImage(input),
  })

  readonly files = Object.freeze({
    load: async (
      input: Readonly<{ laneId: string; artifact: ClientDocumentArtifact; signal?: AbortSignal }>,
    ) => {
      const sessionId = this.session.sessionId
      if (!this.active || !sessionId) throw new Error('deliverable requires an active session')
      const signal = input.signal ? AbortSignal.any([this.closed.signal, input.signal]) : this.closed.signal
      const resource = await downloadArtifact(this.client, sessionId, input.laneId, input.artifact, signal)
      if (!this.active || this.session.sessionId !== sessionId) {
        resource.release()
        throw new Error('deliverable session changed')
      }
      this.objectUrls.add(resource.url)
      return {
        ...resource,
        release: () => {
          this.objectUrls.delete(resource.url)
          resource.release()
        },
      }
    },
  })

  readonly documents: ClientDocumentLoader = Object.freeze({
    load: (input) => this.loadDocument(input),
  })

  constructor(
    ctx: Context,
    private readonly client: HostAgnesClient,
    private readonly session: SessionService,
  ) {
    super(ctx, 'resources')
    ctx.effect(() => () => {
      this.active = false
      this.closed.abort()
      this.releaseAll()
    })
  }

  private async loadImage(
    input: Readonly<{ laneId: string; artifact: ClientImageArtifact }>,
  ): Promise<ClientImageResource> {
    const sessionId = this.session.sessionId
    if (!sessionId) throw new Error('image resource requires an active session')
    if (!isBoundedText(input.laneId) || !isImageArtifact(input.artifact))
      throw new TypeError('image resource reference is invalid')

    const resource = await this.loadDocument({ ...input, kind: 'image' })
    if (!resource.url) throw new Error('image resource URL is unavailable')
    return Object.freeze({
      artifact: resource.artifact,
      url: resource.url,
      ...(resource.compressed ? { compressed: true } : {}),
      release: resource.release,
    })
  }

  private async loadDocument(
    input: Parameters<ClientDocumentLoader['load']>[0],
  ): Promise<ClientDocumentResource> {
    const sessionId = this.session.sessionId
    if (!sessionId) throw new Error('document resource requires an active session')
    if (
      !isBoundedText(input.laneId) ||
      !hasArtifactIdentity(input.artifact) ||
      !isPreviewArtifact(input.kind, input.artifact) ||
      !acceptsDocumentMime(input.kind, input.artifact.mime, input.name)
    )
      throw new TypeError('document resource reference is invalid')

    const { bytes, base64 } =
      input.kind === 'image' && input.artifact.size > ARTIFACT_READ_RPC_MAX_BYTES
        ? await this.readLargeArtifact(sessionId, input.laneId, input.artifact)
        : await this.readArtifact(sessionId, input.laneId, input.artifact)
    const svg = input.kind === 'image' && !IMAGE_MIMES.has(input.artifact.mime)
    if (svg) {
      const parsed = new DOMParser().parseFromString(new TextDecoder().decode(bytes), 'image/svg+xml')
      if (parsed.documentElement.localName !== 'svg' || parsed.querySelector('parsererror'))
        throw new Error('SVG preview is invalid')
    }
    const needsUrl = input.kind === 'image' || input.kind === 'pdf'
    let content = input.kind === 'pdf' ? base64 : needsUrl ? undefined : new TextDecoder().decode(bytes)
    if (input.kind === 'html') {
      content = await prepareHtmlPreview(
        content ?? '',
        input.artifact,
        async () => {
          const handle = this.client.sessions.get(sessionId)
          if (!handle) throw new Error('HTML preview session is unavailable')
          let { callSeq, resultSeq } = input.source ?? {}
          // Older surface/inline cards carry no tool coordinates. Resolve only one exact durable match.
          if (callSeq === undefined || resultSeq === undefined) {
            const matches = []
            for (let afterSeq: number | undefined = 0; afterSeq !== undefined; ) {
              if (!this.active || this.session.sessionId !== sessionId)
                throw new Error('document resource session changed')
              const page = await handle.deliverables({ afterSeq })
              for (const item of page.items) {
                const data = item.structured as
                  | { surfaceId?: string; deliverables?: Array<{ ref?: ClientImageArtifact }> }
                  | undefined
                if (
                  (callSeq === undefined || item.callSeq === callSeq) &&
                  (input.source?.surfaceId === undefined || data?.surfaceId === input.source.surfaceId) &&
                  Array.isArray(data?.deliverables) &&
                  data.deliverables.some((row) => row?.ref && sameImageArtifact(row.ref, input.artifact))
                )
                  matches.push(item)
              }
              if (matches.length > 1) throw new Error('HTML preview source is ambiguous')
              afterSeq = page.nextAfterSeq
            }
            if (matches.length !== 1 || !matches[0])
              throw new Error('HTML preview source is ambiguous or unavailable')
            callSeq = matches[0].callSeq
            resultSeq = matches[0].resultSeq
          }
          if (
            typeof callSeq !== 'number' ||
            typeof resultSeq !== 'number' ||
            !Number.isSafeInteger(callSeq) ||
            !Number.isSafeInteger(resultSeq) ||
            callSeq < 1 ||
            callSeq >= resultSeq
          )
            throw new Error('HTML preview source is unavailable')
          return handle.readToolDetail(callSeq, resultSeq)
        },
        (ref) => this.readArtifact(sessionId, input.laneId, ref),
      )
    }
    let previewBytes = bytes
    let previewMime = svg ? 'image/svg+xml' : input.artifact.mime
    let compressed = false
    if (
      input.kind === 'image' &&
      IMAGE_MIMES.has(input.artifact.mime) &&
      input.artifact.size > IMAGE_ORIGINAL_PREVIEW_MAX_BYTES
    ) {
      const result = await compressRasterForPreview(bytes, input.artifact.mime)
      previewBytes = result.bytes
      previewMime = result.mime
      compressed = result.compressed
    }
    if (!this.active || this.session.sessionId !== sessionId)
      throw new Error('document resource session changed')
    const url = needsUrl ? this.createObjectUrl(previewBytes, previewMime) : undefined
    let released = false
    return Object.freeze({
      artifact: input.artifact,
      kind: input.kind,
      ...(content === undefined ? {} : { content }),
      ...(url === undefined ? {} : { url }),
      ...(compressed ? { compressed: true } : {}),
      release: () => {
        if (released) return
        released = true
        if (url !== undefined) {
          this.objectUrls.delete(url)
          globalThis.URL.revokeObjectURL(url)
        }
      },
    })
  }

  private async readLargeArtifact(sessionId: string, laneId: string, artifact: ClientImageArtifact) {
    if (!this.active || this.session.sessionId !== sessionId)
      throw new Error('document resource session changed')
    try {
      const raw = await readArtifactRangeBytes(this.client, sessionId, laneId, artifact, this.closed.signal)
      if (!this.active || this.session.sessionId !== sessionId)
        throw new Error('document resource session changed')
      return { bytes: copyToArrayBuffer(raw), base64: undefined }
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code === 'artifact_reclaimed')
        throw new ClientResourceReclaimedError()
      throw error
    }
  }

  private async readArtifact(sessionId: string, laneId: string, artifact: ClientImageArtifact) {
    if (!this.active || this.session.sessionId !== sessionId)
      throw new Error('document resource session changed')
    if (!isArtifact(artifact)) throw new TypeError('document resource reference is invalid')
    const result = await this.client.call<ArtifactReadResult>('_agnes/v1/artifact.read', {
      sessionId,
      laneId,
      artifact,
    })
    if (this.session.sessionId !== sessionId) throw new Error('document resource session changed')
    if (!result.ok && result.status === 410 && result.code === 'artifact_reclaimed')
      throw new ClientResourceReclaimedError()
    if (!result.ok)
      throw Object.assign(new Error(`document resource is unavailable: ${result.code}`), {
        code: result.code,
      })
    if (!sameImageArtifact(result.artifact, artifact) || result.contentLength !== artifact.size)
      throw new Error('document resource identity mismatch')

    const bytes = decodeBase64(result.base64)
    if (bytes.byteLength !== result.contentLength) throw new Error('document resource length mismatch')
    return { bytes, base64: result.base64 }
  }

  private createObjectUrl(bytes: ArrayBuffer, mime: string): string {
    const createObjectUrl = globalThis.URL?.createObjectURL
    if (!createObjectUrl) throw new Error('document resource URLs are unavailable')
    const url = createObjectUrl(new Blob([bytes], { type: mime }))
    this.objectUrls.add(url)
    return url
  }

  private releaseAll(): void {
    for (const url of this.objectUrls) globalThis.URL.revokeObjectURL(url)
    this.objectUrls.clear()
  }
}
