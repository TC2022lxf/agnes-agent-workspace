import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

// In the browser runtime, `react` is resolved through the host import map.
vi.mock('react', () => ({
  createElement: (type: unknown, props: Record<string, unknown> | null, ...children: unknown[]) => ({
    type,
    props: { ...(props ?? {}), children },
  }),
  useEffect: () => undefined,
  useState: (initial: unknown) => [
    typeof initial === 'function' ? (initial as () => unknown)() : initial,
    () => undefined,
  ],
}))

import { Context } from '../../packages/cordis/src/index.js'
import {
  type ArtifactRef,
  checkToolDef,
  type ProjectionDef,
  type ToolDef,
} from '../../packages/extension-api/src/index.js'
import { parseAgnesPluginEntries } from '../../packages/package-manager/src/plugin-manifest.js'
import { validateProjectionCapability } from '../../packages/protocol/src/projections.js'
import { validateAgainst } from '../../packages/protocol/src/validate.js'
import { decodeSafeImage } from '../../packages/protocol-validation/src/safe-image.js'
import {
  AgnesClientService,
  CommandService,
  clientModule,
  type HostAgnesClient,
  LocaleService,
  type ModuleIdentity,
  SessionService,
  SlotRegistry,
  ThemeService,
} from '../../packages/web-client/src/index.js'

const pluginUrl = (rel: string) => new URL(`./image-generation/${rel}`, import.meta.url)

// Minimal valid 1x1 PNG bytes (magic header + IHDR + IDAT + IEND).
const SAMPLE_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00,
  0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde, 0x00, 0x00, 0x00,
  0x0c, 0x49, 0x44, 0x41, 0x54, 0x08, 0xd7, 0x63, 0xf8, 0xcf, 0xc0, 0x00, 0x00, 0x03, 0x01, 0x01, 0x00, 0x18,
  0xdd, 0x8d, 0xb0, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
])
const SAMPLE_PNG_B64 = Buffer.from(SAMPLE_PNG).toString('base64')

const tempDirs: string[] = []

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) await rm(dir, { recursive: true, force: true })
  }
})

const syntheticCredential = (tag: string) => ['fixture', 'cred', tag, '0000'].join('-')

async function createSyntheticAghHome(credentialValue = syntheticCredential('default')) {
  const home = await mkdtemp(join(tmpdir(), 'agnes-imggen-test-'))
  tempDirs.push(home)
  await mkdir(join(home, 'profiles', 'local-dev'), { recursive: true })
  await mkdir(join(home, 'secrets', 'openai-compatible'), { recursive: true })
  await writeFile(join(home, 'active-profile'), 'local-dev\n', 'utf8')
  await writeFile(
    join(home, 'profiles', 'local-dev', 'configuration.json'),
    JSON.stringify({
      accounts: [
        {
          accountId: 'acct-test',
          label: 'synthetic-gateway',
          id: 'openai-compatible',
          baseUrl: 'https://images.example.test/v1',
          credentialRef: 'secret://openai-compatible/account-test-r1',
          enabled: true,
        },
      ],
    }),
    'utf8',
  )
  await writeFile(
    join(home, 'secrets', 'openai-compatible', 'account-test-r1'),
    JSON.stringify({
      version: 1,
      kind: 'api-key',
      provider: 'openai-compatible',
      value: credentialValue,
    }),
    'utf8',
  )
  return home
}

function createHarness(
  pluginMod: {
    createImageGenerationPlugin: (overrides?: Record<string, unknown>) => {
      apply: (ctx: Record<string, unknown>, config?: Record<string, unknown>) => () => void
    }
  },
  options: {
    fetchImpl: typeof globalThis.fetch
    env?: Record<string, string>
    config?: Record<string, unknown>
  },
) {
  let registeredTool: ToolDef | undefined
  let registeredProjection: ProjectionDef<unknown> | undefined
  let projectionState: unknown
  const writtenFiles = new Map<string, Uint8Array>()
  const artifacts = new Map<string, { bytes: Uint8Array; ref: ArtifactRef }>()
  const uiRenderCalls: unknown[] = []
  const logs: string[] = []

  const plugin = pluginMod.createImageGenerationPlugin({
    fetchImpl: options.fetchImpl,
    env: options.env ?? {},
    now: () => new Date('2026-12-02T08:00:00.000Z'),
  })

  const dispose = plugin.apply(
    {
      tools: {
        register(def: ToolDef) {
          registeredTool = def
          return () => undefined
        },
      },
      projections: {
        register(def: ProjectionDef<unknown>) {
          registeredProjection = def
          projectionState = def.init()
          return () => undefined
        },
      },
      eventLog: {
        async append(name: string, data: unknown) {
          if (registeredProjection) {
            projectionState = registeredProjection.apply(projectionState, {
              type: `x/plugin/0123456789abcdef/${name}`,
              data,
            } as never)
          }
        },
      },
      hooks: {
        register() {
          return () => undefined
        },
      },
      self: {
        extId: 'plugin/0123456789abcdef',
        log: {
          info(msg: string) {
            logs.push(`info:${msg}`)
          },
          warn(msg: string) {
            logs.push(`warn:${msg}`)
          },
        },
      },
    },
    options.config ?? {},
  )

  if (!registeredTool) throw new Error('plugin did not register generate_image')

  const makeToolCtx = (toolUseId = 'tu-1') => ({
    session: {
      key: 'sess-test',
      lane: 'main',
      toolUseId,
      workspaceRoot: '/workspace',
    },
    cwd: '/workspace',
    signal: new AbortController().signal,
    progress() {},
    projections: {
      async readOwn(name: string) {
        if (name === 'generated' && registeredProjection) {
          return { status: 'available', value: projectionState }
        }
        return { status: 'unavailable' }
      },
    },
    fs: {
      async write(path: string, data: Uint8Array) {
        writtenFiles.set(path, new Uint8Array(data))
      },
      async stat(path: string) {
        const bytes = writtenFiles.get(path)
        if (!bytes) throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' })
        return { kind: 'file', size: bytes.byteLength, mtimeMs: Date.now() }
      },
      async read(path: string) {
        const bytes = writtenFiles.get(path)
        if (!bytes) throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' })
        return bytes
      },
    },
    artifacts: {
      async put(bytes: Uint8Array, meta?: { name?: string; mime?: string }): Promise<ArtifactRef> {
        const sha256 = createHash('sha256').update(bytes).digest('hex')
        const ref: ArtifactRef = {
          sha256,
          size: bytes.byteLength,
          mime: meta?.mime ?? 'image/png',
        }
        artifacts.set(sha256, { bytes: new Uint8Array(bytes), ref })
        return ref
      },
      async get(ref: ArtifactRef): Promise<Uint8Array> {
        const entry = artifacts.get(ref.sha256)
        if (!entry) throw new Error(`missing artifact ${ref.sha256}`)
        return entry.bytes
      },
    },
    tools: {
      list() {
        return [{ name: 'ui_render' }]
      },
      async invoke(name: string, args: unknown) {
        if (name === 'ui_render') uiRenderCalls.push(args)
        return { content: [{ type: 'text', text: 'ok' }] }
      },
    },
  })

  return {
    tool: registeredTool,
    makeToolCtx,
    writtenFiles,
    artifacts,
    uiRenderCalls,
    logs,
    dispose,
  }
}

function geminiImageResponse(note = 'Studio product photo on white background') {
  return new Response(
    JSON.stringify({
      candidates: [
        {
          content: {
            parts: [{ text: note }, { inlineData: { mimeType: 'image/png', data: SAMPLE_PNG_B64 } }],
          },
        },
      ],
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  )
}

describe('@agnes-examples/image-generation plugin', () => {
  it('validates package.json manifest, configSchema, projection capability, and tool definition contract', async () => {
    const pkg = JSON.parse(await readFile(pluginUrl('package.json'), 'utf8'))
    const [entry] = parseAgnesPluginEntries(pkg.name, pkg.agnes.plugins)
    expect(entry?.id).toBe('ext:agnes-examples/image-generation/main')
    expect(entry?.export).toBe('imageGenerationPlugin')
    expect(entry?.inject).toEqual(['tools', 'projections', 'eventLog', 'hooks', 'self'])
    expect(entry?.optionalInject).toEqual(['projections', 'eventLog', 'hooks'])

    const mod = await import(pluginUrl('index.mjs').href)
    const harness = createHarness(mod, {
      fetchImpl: async () => new Response('{}', { status: 200 }),
    })

    expect(checkToolDef(harness.tool, { prefix: '' })).toMatchObject({ ok: true })
    const projection = mod.createGeneratedImagesProjection('plugin/0123456789abcdef')
    expect(
      validateProjectionCapability({
        name: projection.name,
        inputEventTypes: projection.inputEventTypes,
        maxStateBytes: projection.maxStateBytes,
      }),
    ).toMatchObject({ ok: true })
    expect(harness.tool.meta.replay).toBe('never')
    expect(harness.tool.meta.isOpenWorld).toBe(true)
    expect(validateAgainst(harness.tool.parameters, { prompt: 'acrylic sign holder on desk' }).ok).toBe(true)
    expect(
      validateAgainst(harness.tool.parameters, {
        prompt: 'restyle coffee cup to industrial dark theme',
        response_mode: 'image_only',
      }).ok,
    ).toBe(true)
    expect(
      validateAgainst(harness.tool.parameters, {
        prompts: ['front angle', 'lifestyle desk shot'],
        aspect_ratio: '1:1',
        response_mode: 'with_text',
      }).ok,
    ).toBe(true)
    expect(validateAgainst(harness.tool.parameters, { prompt: 'x', response_mode: 'verbose' }).ok).toBe(false)
    expect(validateAgainst(harness.tool.parameters, { prompt: 'x', count: 5 }).ok).toBe(false)
    expect(validateAgainst(harness.tool.parameters, { prompt: 'x', unknownField: true }).ok).toBe(false)
    harness.dispose()
  })

  it('uses Gemini native v1beta generateContent for default gemini-nano-banana-2.1 and persists file, artifact, and ui_render card', async () => {
    const profileToken = syntheticCredential('profile')
    const aghHome = await createSyntheticAghHome(profileToken)
    const mod = await import(pluginUrl('index.mjs').href)
    const requests: Array<{
      url: string
      auth: string | null
      googKey: string | null
      body: Record<string, unknown>
    }> = []

    const harness = createHarness(mod, {
      env: { AGH_HOME: aghHome },
      fetchImpl: async (input, init) => {
        const url = String(input)
        const headers = new Headers(init?.headers)
        const body = JSON.parse(String(init?.body ?? '{}'))
        requests.push({
          url,
          auth: headers.get('authorization'),
          googKey: headers.get('x-goog-api-key'),
          body,
        })
        return geminiImageResponse()
      },
    })

    const result = await harness.tool.execute(
      {
        prompt: 'Amazon hero photo of clear acrylic sign holder',
        aspect_ratio: '1:1',
        response_mode: 'image_only',
      },
      harness.makeToolCtx('tu-t2i') as never,
    )

    expect(result.isError).toBeUndefined()
    expect(requests).toHaveLength(1)
    expect(requests[0]?.url).toBe(
      'https://images.example.test/v1beta/models/gemini-nano-banana-2.1:generateContent',
    )
    expect(requests[0]?.auth).toBe(`${'Bearer'} ${profileToken}`)
    expect(requests[0]?.googKey).toBe(profileToken)
    expect(requests[0]?.body).toMatchObject({
      generationConfig: {
        responseModalities: ['TEXT', 'IMAGE'],
        imageConfig: { aspectRatio: '1:1' },
      },
    })

    const structured = result.structured as {
      mode: string
      responseMode: string
      images: Array<{ savedPath: string; artifactUri: string; revisedPrompt?: string }>
      deliverables: Array<{ name: string }>
    }
    const details = result.details as { responseMode: string }
    expect(structured.mode).toBe('text-to-image')
    expect(structured.responseMode).toBe('image_only')
    expect(details.responseMode).toBe('image_only')
    expect(structured.images).toHaveLength(1)
    const firstPath = structured.images[0]?.savedPath ?? ''
    expect(firstPath).toMatch(/^generated-images\/20261202-080000-.*\.png$/)
    expect(harness.writtenFiles.get(firstPath)).toEqual(SAMPLE_PNG)
    expect(harness.uiRenderCalls).toHaveLength(1)
    expect((harness.uiRenderCalls[0] as { surface: { placement: unknown } }).surface.placement).toEqual({
      inline: false,
      workbench: true,
      preferred: 'workbench',
    })
    expect(result.content.every((block) => block.type === 'text')).toBe(true)
    const summaryText = result.content[0]?.type === 'text' ? result.content[0].text : ''
    expect(summaryText).toContain('Generated 1 image(s) via gemini-nano-banana-2.1 (text-to-image).')
    expect(summaryText).toContain(`Workspace file: ${firstPath}`)
    expect(summaryText).toContain('no need to call present or ui_render')
    expect(summaryText).not.toContain('endpoint ')
    expect(summaryText).not.toContain('KiB')
    expect(summaryText).not.toContain('Model notes:')
    expect(structured.images[0]?.revisedPrompt).toBe('Studio product photo on white background')

    // Regression: PNGs with compressed ancillary chunks (e.g. iCCP emitted by Gemini) must be
    // sanitized so Agnes Core's safe-image validator accepts the stored artifact bytes.
    const wireMod = await import(pluginUrl('lib/wire.mjs').href)
    const iccpChunk = new Uint8Array([
      0x00, 0x00, 0x00, 0x04, 0x69, 0x43, 0x43, 0x50, 0x74, 0x65, 0x73, 0x74, 0x00, 0x00, 0x00, 0x00,
    ])
    const pngWithIccp = new Uint8Array(SAMPLE_PNG.length + iccpChunk.length)
    pngWithIccp.set(SAMPLE_PNG.subarray(0, 33), 0)
    pngWithIccp.set(iccpChunk, 33)
    pngWithIccp.set(SAMPLE_PNG.subarray(33), 33 + iccpChunk.length)
    const sanitized = wireMod.stripUnsafePngChunks(pngWithIccp) as Uint8Array
    expect(sanitized).toEqual(SAMPLE_PNG)
    expect(
      decodeSafeImage(
        { data: Buffer.from(sanitized).toString('base64'), mimeType: 'image/png' },
        {
          maxBytesPerImage: 1024 * 1024,
          maxPixelsPerImage: 16_000_000,
          maxAggregateBytes: 4 * 1024 * 1024,
          maxAggregatePixels: 32_000_000,
        },
      ).mime,
    ).toBe('image/png')
    harness.dispose()
  })

  it('supports image-to-image editing via Gemini inlineData AND OpenAI images/edits multipart with CDN download without auth leak', async () => {
    const aghHome = await createSyntheticAghHome(syntheticCredential('cdn-check'))
    const mod = await import(pluginUrl('index.mjs').href)
    const calls: Array<{ url: string; auth: string | null; contentType: string | null; bodyText: string }> =
      []

    const harness = createHarness(mod, {
      env: { AGH_HOME: aghHome },
      fetchImpl: async (input, init) => {
        const url = String(input)
        const headers = new Headers(init?.headers)
        if (url.includes(':generateContent')) {
          const bodyText = String(init?.body ?? '')
          calls.push({
            url,
            auth: headers.get('authorization'),
            contentType: headers.get('content-type'),
            bodyText,
          })
          return geminiImageResponse('Edited cafe scene')
        }
        if (url.endsWith('/images/edits')) {
          const bodyText = Buffer.from(init?.body as Uint8Array).toString('latin1')
          calls.push({
            url,
            auth: headers.get('authorization'),
            contentType: headers.get('content-type'),
            bodyText,
          })
          return new Response(
            JSON.stringify({ data: [{ url: 'https://cdn.example.test/signed/edited.png' }] }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          )
        }
        if (url === 'https://cdn.example.test/signed/edited.png') {
          calls.push({
            url,
            auth: headers.get('authorization'),
            contentType: headers.get('content-type'),
            bodyText: '',
          })
          return new Response(SAMPLE_PNG, { status: 200, headers: { 'content-type': 'image/png' } })
        }
        return new Response('not found', { status: 404 })
      },
    })

    // 1. Base generation with default gemini-nano-banana-2.1
    const baseRes = await harness.tool.execute(
      { prompt: 'Base acrylic sign holder', output_path: 'generated-images/base-sign.png' },
      harness.makeToolCtx('tu-base') as never,
    )
    const baseUri = (baseRes.structured as { images: Array<{ artifactUri: string }> }).images[0]?.artifactUri
    if (!baseUri) throw new Error('expected base artifact URI')

    // 2. Gemini native image-to-image edit passing both artifact:// URI and workspace path
    const geminiEdit = await harness.tool.execute(
      {
        prompt: 'Place on cafe counter',
        reference_images: [baseUri, 'generated-images/base-sign.png'],
        aspect_ratio: '16:9',
        output_path: 'generated-images/gemini-cafe.png',
      },
      harness.makeToolCtx('tu-gemini-edit') as never,
    )
    expect(geminiEdit.isError).toBeUndefined()
    expect((geminiEdit.structured as { mode: string }).mode).toBe('image-to-image')
    const editText = geminiEdit.content[0]?.type === 'text' ? geminiEdit.content[0].text : ''
    expect(editText).toContain('Model notes: Edited cafe scene')
    const geminiPayload = JSON.parse(calls[1]?.bodyText ?? '{}') as {
      contents: Array<{ parts: Array<{ inlineData?: { data: string } }> }>
    }
    expect(geminiPayload.contents[0]?.parts.filter((p) => p.inlineData)).toHaveLength(2)

    // 3. Non-Gemini OpenAI-compatible images/edits multipart + signed CDN download without auth header
    const openaiEdit = await harness.tool.execute(
      {
        model: 'gpt-image-1',
        prompt: 'Place on wooden desk',
        reference_images: [baseUri, 'generated-images/base-sign.png'],
        output_path: 'generated-images/openai-desk.png',
      },
      harness.makeToolCtx('tu-openai-edit') as never,
    )
    expect(openaiEdit.isError).toBeUndefined()
    expect(calls[2]?.url).toBe('https://images.example.test/v1/images/edits')
    expect(calls[2]?.contentType).toContain('multipart/form-data')
    expect(calls[2]?.bodyText).toContain('name="image[]"')
    // CDN download MUST NOT receive Authorization header.
    expect(calls[3]?.url).toBe('https://cdn.example.test/signed/edited.png')
    expect(calls[3]?.auth).toBeNull()
    expect(harness.writtenFiles.has('generated-images/openai-desk.png')).toBe(true)
    harness.dispose()
  })

  it('supports batch generation for both count variations (looping when gateway returns 1/call) and multi-prompt sets', async () => {
    const aghHome = await createSyntheticAghHome(syntheticCredential('batch'))
    const mod = await import(pluginUrl('index.mjs').href)
    let apiHits = 0

    const harness = createHarness(mod, {
      env: { AGH_HOME: aghHome },
      fetchImpl: async () => {
        apiHits += 1
        return geminiImageResponse(`Batch output #${apiHits}`)
      },
    })

    const countBatch = await harness.tool.execute(
      { prompt: 'Acrylic menu stand on reception desk', count: 3, output_path: 'generated-images/var.png' },
      harness.makeToolCtx('tu-batch-count') as never,
    )
    expect(countBatch.isError).toBeUndefined()
    expect(apiHits).toBe(3)
    const countImages = (countBatch.structured as { images: Array<{ savedPath: string }> }).images
    expect(countImages.map((i) => i.savedPath)).toEqual([
      'generated-images/var-1.png',
      'generated-images/var-2.png',
      'generated-images/var-3.png',
    ])

    apiHits = 0
    const promptsBatch = await harness.tool.execute(
      {
        prompts: ['Front studio shot on pure white', '45-degree office desk lifestyle shot'],
        aspect_ratio: '4:3',
      },
      harness.makeToolCtx('tu-batch-prompts') as never,
    )
    expect(promptsBatch.isError).toBeUndefined()
    expect(apiHits).toBe(2)
    expect((promptsBatch.structured as { mode: string; images: unknown[] }).mode).toBe('batch')
    expect((promptsBatch.structured as { images: unknown[] }).images).toHaveLength(2)
    harness.dispose()
  })

  it('falls back to chat/completions modalities when primary endpoint returns 404 and sanitizes leaked keys on errors', async () => {
    const mockToken = syntheticCredential('redaction')
    const mod = await import(pluginUrl('index.mjs').href)
    const visited: string[] = []

    const harness = createHarness(mod, {
      env: {
        AGNES_IMAGE_BASE_URL: 'https://router.example.test/v1',
        AGNES_IMAGE_API_KEY: mockToken,
      },
      fetchImpl: async (input) => {
        const url = String(input)
        visited.push(url)
        if (url.includes(':generateContent')) {
          return new Response('Not Found', { status: 404 })
        }
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: 'Generated via multimodal chat',
                  images: [{ image_url: { url: `data:image/png;base64,${SAMPLE_PNG_B64}` } }],
                },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      },
    })

    const fallbackRes = await harness.tool.execute(
      { prompt: 'Fallback test image' },
      harness.makeToolCtx('tu-fallback') as never,
    )
    expect(fallbackRes.isError).toBeUndefined()
    expect(visited).toEqual([
      'https://router.example.test/v1beta/models/gemini-nano-banana-2.1:generateContent',
      'https://router.example.test/v1/chat/completions',
    ])

    // Now test secret redaction and workspace traversal rejection.
    const errorHarness = createHarness(mod, {
      env: {
        AGNES_IMAGE_BASE_URL: 'https://router.example.test/v1',
        AGNES_IMAGE_API_KEY: mockToken,
      },
      fetchImpl: async () =>
        new Response(JSON.stringify({ error: { message: `Invalid key ${'Bearer'} ${mockToken}` } }), {
          status: 401,
          headers: { 'content-type': 'application/json' },
        }),
    })

    const errRes = await errorHarness.tool.execute(
      { prompt: 'Should fail safely' },
      errorHarness.makeToolCtx('tu-err') as never,
    )
    expect(errRes.isError).toBe(true)
    const errText = errRes.content[0]?.type === 'text' ? errRes.content[0].text : ''
    expect(errText).not.toContain(mockToken)
    expect(errText).toContain('[REDACTED]')

    const escapeRes = await errorHarness.tool.execute(
      { prompt: 'Escape attempt', output_path: '../outside.png' },
      errorHarness.makeToolCtx('tu-escape') as never,
    )
    expect(escapeRes.isError).toBe(true)

    const conflictRes = await errorHarness.tool.execute(
      { prompt: 'a', prompts: ['b', 'c'] },
      errorHarness.makeToolCtx('tu-conflict') as never,
    )
    expect(conflictRes.isError).toBe(true)

    harness.dispose()
    errorHarness.dispose()
  })

  it('mounts the browser tool.call.toolview client module in a real Cordis fiber and cleans up on dispose', async () => {
    const ctx = new Context()
    try {
      await ctx.plugin(SlotRegistry)
      new AgnesClientService(ctx, {} as HostAgnesClient)
      new CommandService(ctx, async () => false)
      const session = new SessionService(ctx, 'sess-ui')
      session.setReadiness('ready', 'sess-ui')
      new ThemeService(ctx, 'light')
      new LocaleService(ctx, 'zh-CN')

      const clientMod = await import(pluginUrl('extensions/main/client/index.js').href)
      const identity: ModuleIdentity = {
        binding: {
          owner: 'web:@agnes-examples/image-generation',
          lifetime: 'profile',
          availability: 'active',
          packageId: '@agnes-examples/image-generation',
          integrity: 'test-fixture',
          profileId: 'test-fixture',
          activationId: 'test-fixture',
        },
        packageId: '@agnes-examples/image-generation',
        rowId: 'ext:agnes-examples/image-generation/main',
        revision: 'test-fixture',
        allowedSlots: ['tool.call.toolview'],
        slotCatalogVersion: 'dsh-client-slots/v1',
        services: [],
      }

      const slots = ctx.get('slots') as SlotRegistry
      // Host transcript declares the `tool.call.toolview` slot before client modules inject into it.
      slots.declare('tool.call.toolview', { kind: 'keyed', scope: 'session' }, '@agnes/web-transcript')
      const fiber = ctx.plugin(clientModule(clientMod), identity)
      await fiber.await()

      const entries = slots.entriesOfSlot('tool.call.toolview')
      expect(entries).toHaveLength(1)
      expect(entries[0]?.options.key).toBe('generate_image')
      const component = entries[0]?.component as
        | ((props: unknown) => { props?: Record<string, unknown> })
        | undefined
      if (!component) throw new Error('expected registered tool.call.toolview component')
      const rendered = component({
        owner: {
          callId: 'tu-ui-1',
          toolName: 'generate_image',
          block: {
            kind: 'tool',
            id: 'node-1',
            seq: 1,
            toolUseId: 'tu-ui-1',
            name: 'generate_image',
            status: 'running',
            summary: 'Generating image',
            argsPreview: JSON.stringify({
              prompt: 'Amazon product studio photo',
              model: 'gemini-nano-banana-2.1',
            }),
          },
        },
      })
      expect(rendered.props?.['data-testid']).toBe('imggen-inline-gallery')
      expect(rendered.props?.['data-imggen-status']).toBe('running')
      expect(rendered.props?.['data-imggen-mode']).toBe('text-to-image')
      expect(rendered.props?.['data-imggen-response-mode']).toBe('with_text')

      const imageOnlyRendered = component({
        owner: {
          callId: 'tu-ui-2',
          toolName: 'generate_image',
          block: {
            kind: 'tool',
            id: 'node-2',
            seq: 2,
            toolUseId: 'tu-ui-2',
            name: 'generate_image',
            status: 'completed',
            resultSeq: 3,
            summary: 'Generated image',
            argsPreview: JSON.stringify({
              prompt: 'Restyle cup',
              response_mode: 'image_only',
            }),
          },
        },
      })
      expect(imageOnlyRendered.props?.['data-testid']).toBe('imggen-inline-gallery')
      expect(imageOnlyRendered.props?.['data-imggen-response-mode']).toBe('image_only')

      await fiber.dispose()
      expect(slots.entriesOfSlot('tool.call.toolview')).toHaveLength(0)
    } finally {
      await ctx.fiber.dispose()
    }
  })
})
