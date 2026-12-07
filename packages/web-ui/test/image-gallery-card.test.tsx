/** @vitest-environment happy-dom */
Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { value: true, configurable: true })

import type { UINode } from '@agnes/protocol'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ImageGalleryToolCard } from '../src/conversation/image-gallery-card.js'

const SHA_A = 'a'.repeat(64)
const SHA_B = 'b'.repeat(64)

const completedNode = {
  kind: 'tool',
  id: 'img-tool-1',
  seq: 5,
  resultSeq: 6,
  toolUseId: 'call-1',
  name: 'generate_image',
  status: 'completed',
  summary: 'Generated 2 images',
  argsPreview: JSON.stringify({ prompt: 'minimal coffee cup', response_mode: 'image_only', count: 2 }),
} satisfies Extract<UINode, { kind: 'tool' }>

const structured = {
  schema: 'agnes-examples.image-generation/1',
  responseMode: 'image_only',
  mode: 'batch',
  laneId: 'main',
  images: [
    {
      name: 'cup-1.png',
      savedPath: 'output/cup-1.png',
      ref: { sha256: SHA_A, size: 1200, mime: 'image/png' },
    },
    {
      name: 'cup-2.png',
      savedPath: 'output/cup-2.png',
      ref: { sha256: SHA_B, size: 1400, mime: 'image/png' },
    },
  ],
}

describe('ImageGalleryToolCard Lightbox and hover actions', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
  })

  it('opens a full-screen lightbox on image click with zoom and Escape close, and gates Edit on onEdit', async () => {
    const onInspect = vi.fn()
    const onEdit = vi.fn()
    const loadImage = vi.fn(async ({ artifact }: { readonly artifact: { readonly sha256: string } }) => ({
      url: `blob:preview-${artifact.sha256.slice(0, 6)}`,
      release: vi.fn(),
    }))
    const downloadFile = vi.fn(async () => ({
      url: 'blob:original',
      release: vi.fn(),
    }))

    await act(async () => {
      root.render(
        createElement(ImageGalleryToolCard, {
          node: completedNode,
          locale: 'zh-CN',
          structured,
          loadImage,
          downloadFile,
          onInspect,
        }),
      )
    })

    // Decoupled: when onEdit is omitted (Design View plugin absent), Edit button is hidden.
    expect(host.querySelectorAll('[data-testid="imggen-action-download"]')).toHaveLength(2)
    expect(host.querySelectorAll('[data-testid="imggen-action-inspect"]')).toHaveLength(2)
    expect(host.querySelectorAll('[data-testid="imggen-action-edit"]')).toHaveLength(0)

    // Re-render with onEdit wired: Edit action appears cleanly alongside Download and Inspect.
    await act(async () => {
      root.render(
        createElement(ImageGalleryToolCard, {
          node: completedNode,
          locale: 'zh-CN',
          structured,
          loadImage,
          downloadFile,
          onInspect,
          onEdit,
        }),
      )
    })

    const editBtns = host.querySelectorAll<HTMLButtonElement>('[data-testid="imggen-action-edit"]')
    const inspectBtns = host.querySelectorAll<HTMLButtonElement>('[data-testid="imggen-action-inspect"]')
    expect(editBtns).toHaveLength(2)

    await act(async () => editBtns[0]?.click())
    expect(onEdit).toHaveBeenCalledWith({
      item: expect.objectContaining(structured.images[0]),
      laneId: 'main',
    })

    await act(async () => inspectBtns[1]?.click())
    expect(onInspect).toHaveBeenCalledWith({
      item: expect.objectContaining(structured.images[1]),
      laneId: 'main',
    })

    // Clicking the thumbnail opens the full-screen Lightbox dialog (never inline height expansion).
    const thumb = host.querySelector<HTMLButtonElement>('.agnes-imggen-thumb-btn')
    await act(async () => thumb?.click())
    expect(host.querySelector('.agnes-imggen-img--expanded')).toBeNull()

    const lightbox = document.body.querySelector('[data-testid="imggen-lightbox"]')
    expect(lightbox).not.toBeNull()
    expect(lightbox?.textContent).toContain('1 / 2 · cup-1.png')

    // Test zoom in & 1:1 toggle, then navigate to next image and close with Escape.
    const zoomIn = document.body.querySelector<HTMLButtonElement>('[data-testid="imggen-lightbox-zoom-in"]')
    const zoomFit = document.body.querySelector<HTMLButtonElement>('[data-testid="imggen-lightbox-zoom-fit"]')
    await act(async () => zoomIn?.click())
    expect(zoomFit?.textContent).toBe('125%')

    const nextBtn = document.body.querySelector<HTMLButtonElement>('[data-testid="imggen-lightbox-next"]')
    await act(async () => nextBtn?.click())
    expect(document.body.querySelector('[data-testid="imggen-lightbox"]')?.textContent).toContain(
      '2 / 2 · cup-2.png',
    )

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(document.body.querySelector('[data-testid="imggen-lightbox"]')).toBeNull()
  })
})
