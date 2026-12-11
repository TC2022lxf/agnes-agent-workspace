/** @vitest-environment happy-dom */
Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { value: true, configurable: true })

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { Context } from '@agnes/cordis'
import * as webClient from '@agnes/web-client'
import * as webUi from '@agnes/web-ui'
import * as reactMod from 'react'
import { act, createElement } from 'react'
import * as jsxRuntime from 'react/jsx-runtime'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'

function loadDesignViewClient(): {
  apply: (ctx: webClient.ClientContext) => () => void
  compileDesignEditPrompt: (
    input: Record<string, unknown>,
  ) => Array<{ type: string; text?: string; data?: string; mimeType?: string }>
} {
  const bundlePath = resolve('packages/package-manager/bundled-plugins/design-view/src/client.js')
  const raw = readFileSync(bundlePath, 'utf8')
  const mapBindings = (clause: string, reverse: boolean) =>
    clause
      .split(',')
      .map((part) => {
        const match = /^\s*([^\s]+)\s+as\s+([^\s]+)\s*$/.exec(part)
        if (!match) return part.trim()
        return reverse ? `${match[2]}: ${match[1]}` : `${match[1]}: ${match[2]}`
      })
      .join(', ')
  const body = raw
    .replace(/import\{([^}]+)\}from"([^"]+)";?/g, (_full, clause: string, spec: string) => {
      return `const{${mapBindings(clause, false)}}=__ext[${JSON.stringify(spec)}];`
    })
    .replace(/export\{([^}]+)\};?\s*$/, (_full, clause: string) => {
      return `return{${mapBindings(clause, true)}};`
    })
  const factory = new Function('__ext', body) as (
    ext: Record<string, unknown>,
  ) => ReturnType<typeof loadDesignViewClient>
  return factory({
    '@agnes/web-client': webClient,
    '@agnes/web-ui': webUi,
    react: reactMod,
    'react/jsx-runtime': jsxRuntime,
  })
}

const designView = loadDesignViewClient()

const SHA_A = 'a'.repeat(64)
const SHA_B = 'b'.repeat(64)

it('compiles target original asset, spatial annotations, and references into ContentBlocks', () => {
  const blocks = designView.compileDesignEditPrompt({
    target: {
      id: 'img-1',
      name: 'cup.png',
      savedPath: 'output/cup.png',
      laneId: 'main',
      artifact: { sha256: SHA_A, size: 2048, mime: 'image/png' },
    },
    annotations: [
      { id: 1, kind: 'pin', x: 0.25, y: 0.5, note: '杯子右侧放一块曲奇' },
      { id: 2, kind: 'box', x: 0.1, y: 0.1, w: 0.4, h: 0.3, note: '提亮背景木纹' },
    ],
    overallNote: '保持自然晨光质感',
    references: [
      {
        id: 'up-1',
        source: 'upload',
        name: 'cookie-ref.jpg',
        mimeType: 'image/jpeg',
        base64: 'AAA',
      },
      {
        id: 'sess-2',
        source: 'session',
        name: 'prev-cup.png',
        savedPath: 'output/prev-cup.png',
        mimeType: 'image/png',
        artifactSha256: SHA_B,
      },
    ],
    annotatedPreview: { base64: 'PREVIEW_B64', mimeType: 'image/jpeg' },
    locale: 'zh-CN',
  })

  expect(blocks).toHaveLength(3)
  expect(blocks[0]).toMatchObject({ type: 'text' })
  const text = blocks[0]?.text ?? ''
  expect(text).toContain('output/cup.png')
  expect(text).toContain('#1 [落点标记 x=25%, y=50%]: 杯子右侧放一块曲奇')
  expect(text).toContain('#2 [框选区域 left=10%, top=10%, width=40%, height=30%]: 提亮背景木纹')
  expect(text).toContain('整体补充说明：保持自然晨光质感')
  expect(text).toContain('output/prev-cup.png')
  expect(text).toContain('不要保留标注数字或选框线条')
  expect(blocks[1]).toEqual({ type: 'image', data: 'PREVIEW_B64', mimeType: 'image/jpeg' })
  expect(blocks[2]).toEqual({ type: 'image', data: 'AAA', mimeType: 'image/jpeg' })
})

it('registers the design-view panel, loads incoming selection, and prompts the main agent', async () => {
  const cordis = new Context()
  const prompt = vi.fn(async () => ({ stopReason: 'end_turn', reason: 'completed', lastSeq: 10 }))
  const listeners = new Set<(...args: never[]) => void>()
  const handle = {
    id: 'session-dv',
    listeners,
    projectUI: async () => ({ turns: [], nodes: [] }),
    prompt,
    steer: vi.fn(),
    followUp: vi.fn(),
    compact: vi.fn(),
    cancel: vi.fn(),
    uiRead: async () => ({ surfaces: [] }),
    readToolDetail: async () => ({ result: {} }),
  }
  const client = {
    sessions: { get: () => handle },
    call: vi.fn(),
    on: vi.fn(() => () => {}),
  }
  const session = new webClient.SessionService(cordis, 'session-dv', client as never)
  session.setReadiness('ready')
  const locale = new webClient.LocaleService(cordis, 'zh-CN')
  const release = vi.fn()
  const loadImage = vi.fn(async () => ({ url: 'blob:cup', release }))
  const panelCtx = {
    agnes: client,
    session,
    locale,
    workbenchPanels: webClient.workbenchPanels,
    resources: { images: { load: loadImage } },
  } as unknown as webClient.ClientContext

  const stop = designView.apply(panelCtx)
  const panel = webClient.workbenchPanels.get('design-view')
  expect(panel).toBeDefined()
  if (!panel) throw new Error('design-view panel missing')
  expect(panel.edge).toBe('right')

  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  try {
    const selection = {
      artifact: { sha256: SHA_A, size: 1024, mime: 'image/png' },
      name: 'cup.png',
      savedPath: 'output/cup.png',
      laneId: 'main',
      ts: 123,
    }
    await act(async () => {
      root.render(createElement(panel.component, { context: { selection } as never }))
    })
    await vi.waitFor(() => expect(host.querySelector('[data-testid="design-view-canvas"]')).not.toBeNull())
    expect(loadImage).toHaveBeenCalledWith({
      laneId: 'main',
      artifact: { sha256: SHA_A, size: 1024, mime: 'image/png' },
    })

    const pinBtn = host.querySelector<HTMLButtonElement>('[data-testid="design-view-mode-pin"]')
    const boxBtn = host.querySelector<HTMLButtonElement>('[data-testid="design-view-mode-box"]')
    expect(pinBtn?.getAttribute('data-active')).toBe('true')
    expect(boxBtn?.getAttribute('data-active')).toBe('false')
    await act(async () => {
      boxBtn?.click()
    })
    expect(boxBtn?.getAttribute('data-active')).toBe('true')
    await act(async () => {
      pinBtn?.click()
    })
    expect(pinBtn?.getAttribute('data-active')).toBe('true')

    const canvas = host.querySelector<HTMLCanvasElement>('[data-testid="design-view-canvas"]')
    expect(canvas).not.toBeNull()
    await act(async () => {
      canvas?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 50, clientY: 50 }))
    })
    expect(host.querySelector('[data-testid="design-view-mark-row"]')).not.toBeNull()
    const markInput = host.querySelector<HTMLInputElement>('[data-testid="design-view-mark-input-1"]')
    expect(markInput).not.toBeNull()
    const inputSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    await act(async () => {
      inputSetter?.call(markInput, '这里加一束小雏菊')
      markInput?.dispatchEvent(new Event('input', { bubbles: true }))
    })

    const textarea = host.querySelector<HTMLTextAreaElement>('[data-testid="design-view-overall-note"]')
    expect(textarea).not.toBeNull()
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
    expect(setter).toBeTypeOf('function')
    await act(async () => {
      setter?.call(textarea, '把背景色调改成暖木色')
      textarea?.dispatchEvent(new Event('input', { bubbles: true }))
    })

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="design-view-submit"]')?.click()
    })
    expect(prompt).toHaveBeenCalledTimes(1)
    const sentBlocks = (prompt.mock.calls[0] as unknown[] | undefined)?.[0] as Array<{
      type: string
      text?: string
    }>
    expect(sentBlocks[0]?.type).toBe('text')
    expect(sentBlocks[0]?.text).toContain('output/cup.png')
    expect(sentBlocks[0]?.text).toContain('这里加一束小雏菊')
    expect(sentBlocks[0]?.text).toContain('把背景色调改成暖木色')
  } finally {
    await act(async () => root.unmount())
    host.remove()
    stop()
    await cordis.fiber.dispose()
  }
})
