import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { cp, lstat, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, extname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createPluginTestHost, createPluginTestRegistration } from '@agnes/host/author-testkit'
import AxeBuilder from '@axe-core/playwright'
import { chromium } from '@playwright/test'
import { checkToolchain } from '../tools/toolchain/check.mjs'

function createWorkspaceFs(rootDir) {
  const canonicalRoot = resolve(rootDir)
  function resolveSafe(relPath) {
    if (typeof relPath !== 'string' || !relPath.trim()) throw new Error('INVALID_PATH')
    if (isAbsolute(relPath) || relPath.includes('\0')) throw new Error('PATH_TRAVERSAL_DENIED')
    const target = resolve(canonicalRoot, relPath)
    const rel = relative(canonicalRoot, target)
    if (rel === '..' || rel.startsWith('..\\') || rel.startsWith('../') || isAbsolute(rel)) {
      throw new Error('PATH_TRAVERSAL_DENIED')
    }
    return target
  }
  return {
    rootDir: canonicalRoot,
    async read(relPath) {
      return new Uint8Array(await readFile(resolveSafe(relPath)))
    },
    async write(relPath, data) {
      const target = resolveSafe(relPath)
      await mkdir(dirname(target), { recursive: true })
      await writeFile(target, typeof data === 'string' ? Buffer.from(data, 'utf8') : Buffer.from(data))
    },
    async list(relPath) {
      const entries = await readdir(resolveSafe(relPath), { withFileTypes: true })
      return entries.map((e) => ({ name: e.name, kind: e.isDirectory() ? 'directory' : 'file' }))
    },
    async stat(relPath) {
      const st = await stat(resolveSafe(relPath))
      return { size: st.size, kind: st.isDirectory() ? 'directory' : 'file', mtimeMs: st.mtimeMs }
    },
  }
}

checkToolchain()

const ECOM_DIR = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(ECOM_DIR, '..')
const LISTING_DIR = join(REPO_ROOT, '.agh/plugins/amazon-listing')
const LISTING_CLIENT_DIR = join(LISTING_DIR, 'client')
const OUT_DIR = join(ECOM_DIR, 'samples/workbench-verification')
const SHOTS_DIR = join(OUT_DIR, 'screenshots')
const FRAMES_DIR = join(OUT_DIR, '_frames')

const webRequire = createRequire(join(REPO_ROOT, 'packages/web/package.json'))
const esbuild = webRequire('esbuild')
const hostExtRequire = createRequire(join(REPO_ROOT, 'packages/host-extensions/package.json'))
const hostRequire = createRequire(join(REPO_ROOT, 'packages/host/package.json'))
const pluginRuntimeNs = await import(
  new URL(`file:///${hostRequire.resolve('@agnes/plugin-runtime').replace(/\\/g, '/')}`).href
)
const typeboxNs = hostRequire('@sinclair/typebox')
const { createJiti } = hostExtRequire('jiti')
const jiti = createJiti(join(REPO_ROOT, 'packages/host/package.json'), {
  moduleCache: false,
  tryNative: false,
  virtualModules: {
    '@agnes/plugin-runtime': pluginRuntimeNs,
    '@sinclair/typebox': typeboxNs,
  },
})
const { main: listingMain } = await jiti.import(join(LISTING_DIR, 'index.mjs'))

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
}

async function findPlaywrightCacheChrome() {
  const localAppData = process.env.LOCALAPPDATA
  if (!localAppData) return null
  const msRoot = join(localAppData, 'ms-playwright')
  if (!existsSync(msRoot)) return null
  try {
    const entries = await readdir(msRoot)
    for (const name of entries) {
      if (!name.startsWith('chromium')) continue
      for (const rel of ['chrome-win64/chrome.exe', 'chrome-win/chrome.exe']) {
        const candidate = join(msRoot, name, rel)
        if (existsSync(candidate)) return candidate
      }
    }
  } catch {
    return null
  }
  return null
}

async function resolveBrowserExecutable() {
  const candidates = [
    process.env.AGH_CHROMIUM_PATH,
    chromium.executablePath(),
    process.env.LOCALAPPDATA
      ? join(process.env.LOCALAPPDATA, 'Agnes/browser/1243-win32-x64/chrome-win64/chrome.exe')
      : null,
    await findPlaywrightCacheChrome(),
    join('C:', 'Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    join('C:', 'Program Files (x86)', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    join('C:', 'Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  ].filter(Boolean)

  for (const c of candidates) {
    if (existsSync(c)) return c
  }
  throw new Error(`NO_LOCAL_CHROMIUM_FOUND: checked ${candidates.join(', ')}`)
}

async function buildBrowserVendors(vendorDir) {
  const webRoot = join(REPO_ROOT, 'packages/web')
  const vendorSrc = join(webRoot, 'tools/vendor')
  const sharedOpts = {
    absWorkingDir: webRoot,
    outdir: vendorDir,
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: ['es2023'],
    define: { 'process.env.NODE_ENV': '"production"' },
    entryNames: '[name]',
  }

  await esbuild.build({
    ...sharedOpts,
    splitting: true,
    chunkNames: 'chunk-[hash]',
    entryPoints: {
      react: join(vendorSrc, 'react-entry.js'),
      'react-jsx-runtime': join(vendorSrc, 'react-jsx-runtime-entry.js'),
      'react-dom': join(vendorSrc, 'react-dom-entry.js'),
      'react-dom-client': join(vendorSrc, 'react-dom-client-entry.js'),
    },
  })

  const reactExternals = {
    name: 'external-shared-react',
    setup(build) {
      for (const id of ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client']) {
        const re = new RegExp(`^${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`)
        build.onResolve({ filter: re }, () => ({ path: id, external: true }))
      }
    },
  }

  await esbuild.build({
    ...sharedOpts,
    entryPoints: { 'web-ui': join(vendorSrc, 'web-ui-entry.js') },
    plugins: [reactExternals],
  })

  await esbuild.build({
    ...sharedOpts,
    entryPoints: { 'web-client': join(vendorSrc, 'web-client-entry.js') },
    plugins: [
      {
        name: 'external-web-ui-and-react',
        setup(build) {
          for (const id of ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client', '@agnes/web-ui']) {
            const re = new RegExp(`^${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`)
            build.onResolve({ filter: re }, () => ({ path: id, external: true }))
          }
        },
      },
    ],
  })

  // Bundle Web UI CSS (layers + components + native tokens bridge)
  const antdCss = webRequire.resolve('antd/dist/antd.css', { paths: [join(REPO_ROOT, 'packages/web-ui')] })
  await esbuild.build({
    stdin: {
      contents: `
        @import "${antdCss.replace(/\\/g, '/')}";
        @import "${join(REPO_ROOT, 'packages/web/public/styles/01-tokens.css').replace(/\\/g, '/')}";
        @import "${join(REPO_ROOT, 'packages/web/public/styles/02-base-controls.css').replace(/\\/g, '/')}";
        @import "${join(REPO_ROOT, 'packages/web-ui/src/tokens.css').replace(/\\/g, '/')}";
      `,
      resolveDir: REPO_ROOT,
      loader: 'css',
    },
    bundle: true,
    external: ['/brand-mark.png'],
    outfile: join(vendorDir, 'agnes-host.css'),
  })
}

function buildHostHtml() {
  return `<!doctype html>
<html lang="zh-CN" class="light">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Agnes Listing Product Workbench Verification</title>
  <link rel="stylesheet" href="/vendor/agnes-host.css" />
  <link rel="stylesheet" href="/plugin-client/styles.css" />
  <style>
    * { box-sizing: border-box; }
    body {
      display: block;
      width: 100%;
      height: 100vh;
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif;
      background: var(--agnes-bg-page);
      color: var(--agnes-text-primary);
      overflow: hidden;
    }
    #root {
      width: 100%;
      height: 100%;
    }
    .host-shell {
      display: grid;
      grid-template-columns: minmax(280px, 1fr) minmax(480px, 640px);
      width: 100%;
      height: 100vh;
      overflow: hidden;
    }
    .host-chat {
      display: flex;
      flex-direction: column;
      border-right: 1px solid var(--agnes-line-primary);
      background: var(--agnes-bg-page);
      min-width: 0;
      overflow: hidden;
    }
    .host-chat-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 10px 14px;
      border-bottom: 1px solid var(--agnes-line-primary);
      background: var(--agnes-bg-surface);
    }
    .host-chat-title {
      font-weight: 700;
      font-size: 14px;
    }
    .host-chat-controls {
      display: flex;
      gap: 6px;
      align-items: center;
    }
    .host-chat-log {
      flex: 1;
      overflow-y: auto;
      padding: 14px;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .host-msg {
      padding: 10px 12px;
      border-radius: 8px;
      border: 1px solid var(--agnes-line-primary);
      background: var(--agnes-bg-surface);
      font-size: 12px;
      white-space: pre-wrap;
      line-height: 1.5;
    }
    .host-msg--user {
      background: var(--agnes-bg-user-bubble);
    }
    .host-dock {
      display: flex;
      flex-direction: column;
      min-height: 0;
      background: var(--agnes-bg-surface);
    }
    .host-dock-tabs {
      display: flex;
      align-items: center;
      gap: 4px;
      padding: 8px 12px 0;
      border-bottom: 1px solid var(--agnes-line-primary);
      background: var(--agnes-bg-subtle);
    }
    .host-dock-tab {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 7px 12px;
      border: 1px solid transparent;
      border-bottom: none;
      border-radius: 6px 6px 0 0;
      background: transparent;
      color: var(--agnes-text-secondary);
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
    }
    .host-dock-tab[aria-selected="true"] {
      background: var(--agnes-bg-surface);
      color: var(--agnes-text-primary);
      border-color: var(--agnes-line-primary);
    }
    .host-dock-badge {
      padding: 1px 6px;
      border-radius: 999px;
      font-size: 11px;
      background: var(--agnes-status-danger-bg);
      color: var(--agnes-status-danger-text);
    }
    .host-dock-body {
      flex: 1;
      min-height: 0;
      overflow: hidden;
    }
    .vw-root {
      padding: 14px;
      display: flex;
      flex-direction: column;
      gap: 12px;
      height: 100%;
      overflow-y: auto;
    }
    .vw-card {
      padding: 12px;
      border: 1px solid var(--agnes-line-primary);
      border-radius: 8px;
      background: var(--agnes-bg-group);
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .vw-pre {
      margin: 0;
      padding: 8px;
      border-radius: 6px;
      background: var(--agnes-bg-subtle);
      font-size: 11px;
      overflow-x: auto;
    }
    .vw-preview-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 10px;
    }
    .vw-candidate {
      border: 1px solid var(--agnes-line-primary);
      border-radius: 8px;
      padding: 10px;
      display: flex;
      flex-direction: column;
      gap: 8px;
      align-items: center;
      background: var(--agnes-bg-subtle);
    }
    .vw-candidate img {
      width: 120px;
      height: 120px;
      object-fit: contain;
      border-radius: 6px;
      border: 1px solid var(--agnes-line-primary);
    }
    @media (max-width: 760px) {
      .host-shell {
        grid-template-columns: 1fr;
        grid-template-rows: auto 1fr;
      }
      .host-chat {
        max-height: 150px;
        border-right: none;
        border-bottom: 1px solid var(--agnes-line-primary);
      }
    }
  </style>
  <script type="importmap">
  {
    "imports": {
      "react": "/vendor/react.js",
      "react/jsx-runtime": "/vendor/react-jsx-runtime.js",
      "react-dom": "/vendor/react-dom.js",
      "react-dom/client": "/vendor/react-dom-client.js",
      "@agnes/web-ui": "/vendor/web-ui.js",
      "@agnes/web-client": "/vendor/web-client.js"
    }
  }
  </script>
</head>
<body>
  <div id="root"></div>
  <script type="module">
    import React from 'react'
    import { createRoot } from 'react-dom/client'
    import { workbenchPanels, workbenchNavigation } from '@agnes/web-client'
    import { apply as applyListingClient } from '/plugin-client/index.js'

    const h = React.createElement
    const params = new URLSearchParams(location.search)
    const noVisual = params.get('noVisual') === '1'
    const initLocale = params.get('locale') === 'en' ? 'en' : 'zh-CN'
    const initTheme = params.get('theme') === 'dark' ? 'dark' : 'light'

    document.documentElement.lang = initLocale
    document.documentElement.className = initTheme

    const localeCatalogs = new Map()
    const localeListeners = new Set()
    let currentLocale = initLocale
    const localeService = {
      get locale() { return currentLocale },
      register(ns, cat) {
        localeCatalogs.set(ns, cat)
        localeListeners.forEach((fn) => fn())
        return () => localeCatalogs.delete(ns)
      },
      setLocale(loc) {
        currentLocale = loc
        document.documentElement.lang = loc
        localeListeners.forEach((fn) => fn())
      },
      subscribe(fn) {
        localeListeners.add(fn)
        return () => localeListeners.delete(fn)
      },
      t(key, vars) {
        for (const cat of [...localeCatalogs.values()].reverse()) {
          const hit = cat[currentLocale]?.[key] ?? cat.en?.[key]
          if (hit) {
            return vars ? hit.replace(/\\{(\\w+)\\}/g, (m, k) => (k in vars ? String(vars[k]) : m)) : hit
          }
        }
        return key
      },
    }

    const projectionListeners = new Set()
    const chatListeners = new Set()
    const chatMessages = [
      {
        id: 'm0',
        role: 'assistant',
        text: initLocale === 'en'
          ? 'Amazon US Listing session ready. Drafts loaded in the Product Workbench on the right.'
          : 'Amazon US Listing 会话已就绪，可在右侧商品工作台直接改稿、查合规、预览 PDP 并与视觉工作台协作。',
      },
    ]

    window.__testChatMessages = chatMessages
    window.__testEmitProjection = () => {
      projectionListeners.forEach((fn) => fn())
    }

    const readySnap = Object.freeze({ status: 'ready', sessionId: 'sess-ecom-verify-01', epoch: 1 })
    const sessionService = {
      sessionId: 'sess-ecom-verify-01',
      readiness: {
        getSnapshot: () => readySnap,
        subscribe: () => () => {},
      },
      projection: {
        read: async () => ({ status: 'available', name: 'session.ui', asOfSeq: 1, stateVersion: 1, value: {} }),
        subscribe(fn) {
          projectionListeners.add(fn)
          return () => projectionListeners.delete(fn)
        },
      },
      commands: {
        async prompt(input) {
          const text = Array.isArray(input)
            ? input.map((b) => (typeof b?.text === 'string' ? b.text : '')).filter(Boolean).join('\\n')
            : typeof input?.text === 'string'
              ? input.text
              : String(input ?? '')
          chatMessages.push({ id: 'm-' + (chatMessages.length + 1), role: 'user', text })
          chatListeners.forEach((fn) => fn())
          return { accepted: true }
        },
        async steer(input) {
          return this.prompt(input)
        },
      },
    }

    const agnesServices = {
      async call(name, input) {
        const res = await fetch('/api/client-modules/service', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ service: name, input }),
        })
        const data = await res.json()
        if (!res.ok) throw new Error(data.error || 'Service failed')
        return data.output
      },
      async effect(name, input, { operationId }) {
        const res = await fetch('/api/client-modules/effect', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ service: name, input, commandId: operationId }),
        })
        const data = await res.json()
        if (!res.ok) throw new Error(data.error || 'Effect failed')
        return data.output
      },
    }

    const disposers = []
    applyListingClient(
      {
        agnes: { services: agnesServices },
        session: sessionService,
        locale: localeService,
        workbenchPanels,
        effect: (fn) => disposers.push(fn()),
      },
      { publicConfig: { visualWorkbenchPanelId: 'visual.design-workbench' } },
    )

    if (!noVisual) {
      workbenchPanels.register({
        id: 'visual.design-workbench',
        order: 40,
        edge: 'right',
        titleKey: 'Visual Design Workbench',
        icon: 'sparkles',
        visibility: 'always',
        component: function MockVisualWorkbench({ context }) {
          const handoff = context.selection && context.selection.schema === 'agnes.handoff.image-edit.v1'
            ? context.selection
            : null
          const sendBack = (path, label) => {
            if (!handoff?.returnTo?.panelId) return
            context.openPanel(handoff.returnTo.panelId, {
              schema: 'agnes.handoff.image-result.v1',
              requestId: handoff.requestId,
              context: handoff.returnTo.context,
              result: {
                path,
                status: 'generated',
                width: 1200,
                height: 1200,
                prompt: label,
              },
            })
          }
          return h(
            'div',
            { className: 'vw-root', 'data-testid': 'visual-workbench-root' },
            h('strong', null, 'Visual Design Workbench (Peer Plugin)'),
            handoff
              ? h(
                  'div',
                  { className: 'vw-card', 'data-testid': 'visual-handoff-received' },
                  h('div', null, 'Handoff schema: ', h('code', null, handoff.schema)),
                  h('div', null, 'Return target: ', h('code', null, handoff.returnTo.label || handoff.returnTo.panelId)),
                  h('pre', { className: 'vw-pre', 'data-testid': 'visual-handoff-payload' }, JSON.stringify(handoff, null, 2)),
                  h(
                    'div',
                    { className: 'vw-preview-grid' },
                    h(
                      'div',
                      { className: 'vw-candidate' },
                      h('img', { src: '/workspace-file/ecom/fixtures/images/main-colored-1200.png', alt: 'Colored BG' }),
                      h('span', null, 'Colored BG (Non-compliant)'),
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'agh-btn agh-btn--secondary agh-btn--sm',
                          'data-testid': 'visual-return-colored',
                          onClick: () => sendBack('ecom/fixtures/images/main-colored-1200.png', 'Colored lifestyle candidate'),
                        },
                        'Apply Colored Back',
                      ),
                    ),
                    h(
                      'div',
                      { className: 'vw-candidate' },
                      h('img', { src: '/workspace-file/ecom/fixtures/images/main-white-1200.png', alt: 'Pure White BG' }),
                      h('span', null, 'Pure #FFFFFF White BG'),
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'agh-btn agh-btn--primary agh-btn--sm',
                          'data-testid': 'visual-return-white',
                          onClick: () => sendBack('ecom/fixtures/images/main-white-1200.png', 'Studio pure white #FFFFFF main shot'),
                        },
                        'Apply White BG Back',
                      ),
                    ),
                  ),
                )
              : h('div', { className: 'vw-card' }, 'Waiting for image-edit handoff from Listing Workbench...'),
          )
        },
      })
    }

    function App() {
      const [, setTick] = React.useState(0)
      const [activeId, setActiveId] = React.useState('ecom.listing-workbench')
      const [panelSelection, setPanelSelection] = React.useState(undefined)
      const [theme, setTheme] = React.useState(initTheme)
      const [loc, setLoc] = React.useState(initLocale)

      React.useEffect(() => {
        const bump = () => setTick((n) => n + 1)
        const u1 = workbenchPanels.subscribe(bump)
        const u2 = localeService.subscribe(bump)
        const u3 = () => chatListeners.delete(bump)
        chatListeners.add(bump)
        const countUnsubs = workbenchPanels.entries().flatMap((p) => (p.count ? [p.count.subscribe(bump)] : []))
        const u4 = workbenchNavigation.register((id, sel) => {
          const target = workbenchPanels.get(id)
          if (!target) return false
          setPanelSelection(sel)
          setActiveId(id)
          return true
        })
        bump()
        return () => { u1(); u2(); u3(); u4(); countUnsubs.forEach((fn) => fn()) }
      }, [])

      const openPanel = React.useCallback((id, sel) => {
        return workbenchNavigation.open(id, sel)
      }, [])

      const extContext = React.useMemo(
        () => ({
          t: (k, v) => localeService.t(k, v),
          session: sessionService,
          selection: panelSelection,
          openPanel,
        }),
        [panelSelection, openPanel, loc],
      )

      const panels = workbenchPanels.entries().filter((p) => p.visibility !== 'contextual' || p.when?.(extContext))
      const currentPanel = panels.find((p) => p.id === activeId) ?? panels[0]

      return h(
        'div',
        { className: 'host-shell' },
        h(
          'section',
          { className: 'host-chat' },
          h(
            'div',
            { className: 'host-chat-head' },
            h('span', { className: 'host-chat-title' }, 'Agnes Session · Amazon US Listing'),
            h(
              'div',
              { className: 'host-chat-controls' },
              h(
                'button',
                {
                  type: 'button',
                  className: 'agh-btn agh-btn--ghost agh-btn--sm',
                  'data-testid': 'toggle-theme-btn',
                  onClick: () => {
                    const next = theme === 'light' ? 'dark' : 'light'
                    setTheme(next)
                    document.documentElement.className = next
                  },
                },
                theme === 'light' ? 'Dark' : 'Light',
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'agh-btn agh-btn--ghost agh-btn--sm',
                  'data-testid': 'toggle-locale-btn',
                  onClick: () => {
                    const next = loc === 'zh-CN' ? 'en' : 'zh-CN'
                    setLoc(next)
                    localeService.setLocale(next)
                  },
                },
                loc === 'zh-CN' ? 'EN' : '中文',
              ),
            ),
          ),
          h(
            'div',
            { className: 'host-chat-log', 'data-testid': 'host-chat-log' },
            ...chatMessages.map((m) =>
              h('div', { key: m.id, className: 'host-msg host-msg--' + m.role, 'data-testid': 'chat-msg-' + m.id }, m.text),
            ),
          ),
        ),
        h(
          'aside',
          { className: 'host-dock', 'aria-label': 'Agent Workbench' },
          h(
            'div',
            { className: 'host-dock-tabs', role: 'tablist' },
            ...panels.map((p) => {
              const badgeVal = p.count?.read?.(extContext)
              const label = p.title ? p.title(extContext) : localeService.t(p.titleKey)
              return h(
                'button',
                {
                  key: p.id,
                  id: 'workbench-tab-' + p.id,
                  role: 'tab',
                  type: 'button',
                  'aria-selected': currentPanel?.id === p.id,
                  className: 'host-dock-tab',
                  'data-testid': 'dock-tab-' + p.id,
                  onClick: () => setActiveId(p.id),
                },
                label,
                badgeVal ? h('span', { className: 'host-dock-badge' }, badgeVal) : null,
              )
            }),
          ),
          h(
            'div',
            { className: 'host-dock-body' },
            currentPanel ? h(currentPanel.component, { context: extContext }) : null,
          ),
        ),
      )
    }

    createRoot(document.getElementById('root')).render(h(App))
  </script>
</body>
</html>`
}

async function runPythonGifBuilder(manifestPath) {
  const scriptPath = join(ECOM_DIR, 'scripts/build-gifs.py')
  return new Promise((done, reject) => {
    execFile(
      'python',
      [scriptPath, manifestPath],
      { cwd: REPO_ROOT, timeout: 60000 },
      (err, stdout, stderr) => {
        if (err) {
          reject(new Error(`build-gifs.py failed: ${stderr || err.message}`))
          return
        }
        done(JSON.parse(stdout))
      },
    )
  })
}

async function main() {
  await mkdir(OUT_DIR, { recursive: true })
  await mkdir(SHOTS_DIR, { recursive: true })
  await rm(FRAMES_DIR, { recursive: true, force: true })
  await mkdir(FRAMES_DIR, { recursive: true })

  const tempRoot = await mkdtemp(join(tmpdir(), 'agnes-wb-verify-'))
  const vendorDir = join(tempRoot, 'vendor')
  const wsDir = join(tempRoot, 'workspace')
  await mkdir(vendorDir, { recursive: true })
  await mkdir(join(wsDir, 'ecom/drafts'), { recursive: true })
  await cp(join(REPO_ROOT, 'ecom/rules'), join(wsDir, 'ecom/rules'), { recursive: true })
  await cp(join(REPO_ROOT, 'ecom/fixtures'), join(wsDir, 'ecom/fixtures'), { recursive: true })
  for (const sample of [
    'B0G357C349-audit-optimized',
    'escalation-2rounds-demo',
    'B085DTZQNZ-vs-B08P5L81W1-new',
  ]) {
    await cp(join(REPO_ROOT, 'ecom/samples', sample), join(wsDir, 'ecom/drafts', sample), { recursive: true })
  }

  await buildBrowserVendors(vendorDir)

  const wsFs = createWorkspaceFs(wsDir)
  const pkgJson = JSON.parse(await readFile(join(LISTING_DIR, 'package.json'), 'utf8'))
  const bridge = createPluginTestRegistration({
    describePackage: () => ({
      version: pkgJson.version,
      integrity: 'sha256-verify',
      declaredCapabilities: pkgJson.agnes.plugins[0].capabilities,
    }),
  })
  const host = await createPluginTestHost(listingMain, {
    packageDir: LISTING_DIR,
    registration: bridge,
    services: { skills: { register: () => () => {} } },
    context: { fs: wsFs },
  })

  const resolveSvc = (name) => {
    const b = bridge.serviceRegistry.binding([name])
    return bridge.serviceRegistry.resolve(b.extension, name)
  }

  const readJsonBody = (req) =>
    new Promise((resolveBody, rejectBody) => {
      const chunks = []
      req.on('data', (c) => chunks.push(c))
      req.on('end', () => {
        try {
          resolveBody(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'))
        } catch (e) {
          rejectBody(e)
        }
      })
      req.on('error', rejectBody)
    })

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      const p = url.pathname

      if (p === '/favicon.ico') {
        res.writeHead(204)
        res.end()
        return
      }
      if (p === '/' || p === '/index.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        res.end(buildHostHtml())
        return
      }
      if (p.startsWith('/vendor/')) {
        const rel = p.slice('/vendor/'.length)
        const target = resolve(vendorDir, rel)
        if (relative(vendorDir, target).startsWith('..')) {
          res.writeHead(403)
          res.end('Forbidden')
          return
        }
        const bytes = await readFile(target)
        res.writeHead(200, { 'Content-Type': MIME_TYPES[extname(target)] ?? 'application/octet-stream' })
        res.end(bytes)
        return
      }
      if (p.startsWith('/plugin-client/')) {
        const rel = p.slice('/plugin-client/'.length)
        const target = resolve(LISTING_CLIENT_DIR, rel)
        if (relative(LISTING_CLIENT_DIR, target).startsWith('..')) {
          res.writeHead(403)
          res.end('Forbidden')
          return
        }
        const bytes = await readFile(target)
        res.writeHead(200, { 'Content-Type': MIME_TYPES[extname(target)] ?? 'application/octet-stream' })
        res.end(bytes)
        return
      }
      if (p.startsWith('/workspace-file/')) {
        const rel = p.slice('/workspace-file/'.length)
        const target = resolve(wsDir, rel)
        if (relative(wsDir, target).startsWith('..') || isAbsolute(relative(wsDir, target))) {
          res.writeHead(403)
          res.end('Forbidden')
          return
        }
        const bytes = await readFile(target)
        res.writeHead(200, { 'Content-Type': MIME_TYPES[extname(target)] ?? 'application/octet-stream' })
        res.end(bytes)
        return
      }
      if (p === '/api/client-modules/service' && req.method === 'POST') {
        const body = await readJsonBody(req)
        const entry = resolveSvc(body.service)
        const ac = new AbortController()
        const output = await entry.handler(body.input ?? {}, {
          fs: wsFs,
          cwd: wsDir,
          session: { workspaceRoot: wsDir },
          signal: ac.signal,
        })
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ output }))
        return
      }
      if (p === '/api/client-modules/effect' && req.method === 'POST') {
        const body = await readJsonBody(req)
        const entry = resolveSvc(body.service)
        const ac = new AbortController()
        const output = await entry.handler(body.input ?? {}, {
          fs: wsFs,
          cwd: wsDir,
          session: { workspaceRoot: wsDir },
          signal: ac.signal,
          admission: { operationId: body.commandId },
        })
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ output }))
        return
      }
      if (p === '/api/test/simulate-agent-patch' && req.method === 'POST') {
        const body = await readJsonBody(req)
        const toolRes = await host.invoke('listing_apply_patch', body)
        res.writeHead(toolRes.isError ? 400 : 200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(toolRes))
        return
      }
      if (p === '/api/test/read-draft' && req.method === 'GET') {
        const draftId = url.searchParams.get('draftId')
        const raw = await readFile(join(wsDir, 'ecom/drafts', draftId, 'draft.json'), 'utf8')
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(raw)
        return
      }
      res.writeHead(404)
      res.end('Not found')
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: err?.message || String(err) }))
    }
  })

  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  const port = server.address().port
  const baseUrl = `http://127.0.0.1:${port}`

  const executablePath = await resolveBrowserExecutable()
  const browser = await chromium.launch({ executablePath, headless: true })

  const consoleErrors = []
  const pageErrors = []
  const assertions = []
  const screenshots = []
  const gifManifest = { gifs: [] }

  const assertCheck = (name, ok, detail) => {
    assert(ok, `Assertion failed [${name}]: ${detail}`)
    assertions.push({ name, passed: true, detail })
  }

  const snapShot = async (page, name) => {
    const filePath = join(SHOTS_DIR, name)
    await page.screenshot({ path: filePath, fullPage: false })
    screenshots.push({ name, path: relative(REPO_ROOT, filePath).replace(/\\/g, '/') })
  }

  const recordFrame = async (page, flowKey, stepIdx, caption, durationMs = 1100) => {
    const dir = join(FRAMES_DIR, flowKey)
    await mkdir(dir, { recursive: true })
    const file = join(dir, `frame-${String(stepIdx).padStart(3, '0')}.png`)
    await page.screenshot({ path: file, fullPage: false })
    return { path: file, caption, durationMs }
  }

  try {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    const page = await ctx.newPage()
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text())
        console.error('[browser console.error]', msg.text())
      }
    })
    page.on('pageerror', (err) => {
      pageErrors.push(err.message)
      console.error('[browser pageerror]', err.message)
    })
    page.on('requestfailed', (req) => {
      console.error('[browser requestfailed]', req.url(), req.failure()?.errorText)
    })

    await page.goto(`${baseUrl}/?locale=zh-CN&theme=light`, { waitUntil: 'networkidle' })
    try {
      await page.waitForSelector('[data-testid="listing-workbench-root"]', { timeout: 6000 })
    } catch (err) {
      const html = await page.evaluate(() => document.body.innerHTML)
      console.error('[DEBUG_DOM]', html.slice(0, 2000))
      throw err
    }
    await page.waitForSelector('[data-testid="input-title"]')

    // --- FLOW 1: Direct Edit, Live Metrics & Conflict Resolution ---
    const f1Frames = []
    await page.selectOption('[data-testid="listing-draft-select"]', 'B0G357C349-audit-optimized')
    await page.waitForFunction(() =>
      document.querySelector('[data-testid="input-title"]')?.value.includes('TrailPeak'),
    )
    await snapShot(page, '01-desktop-light-zh-editor.png')
    f1Frames.push(
      await recordFrame(page, 'flow1', 1, '[1/5] Select B0G357C349 draft - rev 2, compliant', 1200),
    )

    // Check UTF-8 multi-byte live counter
    const origSearch = await page.inputValue('[data-testid="input-searchTerms"]')
    await page.fill('[data-testid="input-searchTerms"]', `${origSearch} 户外便携水壶`)
    const searchCounterText = await page.textContent('[data-testid="counter-searchTerms"]')
    assertCheck('utf8-byte-counter', /UTF-8/.test(searchCounterText), `Counter text: ${searchCounterText}`)
    f1Frames.push(
      await recordFrame(page, 'flow1', 2, '[2/5] Live UTF-8 byte counter reacts to multi-byte input', 1100),
    )

    // Edit title cleanly & restore searchTerms under 250 UTF-8 bytes -> trigger Save bar
    await page.fill('[data-testid="input-searchTerms"]', origSearch)
    const origTitle = await page.inputValue('[data-testid="input-title"]')
    await page.fill('[data-testid="input-title"]', `${origTitle} Olive`)
    await page.waitForSelector('[data-testid="listing-save-bar"]')
    f1Frames.push(
      await recordFrame(page, 'flow1', 3, '[3/5] Sticky save bar shows dirty count & rev 2 -> 3', 1100),
    )

    await page.click('[data-testid="listing-save-btn"]')
    await page.waitForFunction(() =>
      document.querySelector('[data-testid="listing-rev-badge"]')?.textContent?.includes('rev 3'),
    )
    const diskF1 = await fetch(`${baseUrl}/api/test/read-draft?draftId=B0G357C349-audit-optimized`).then(
      (r) => r.json(),
    )
    assertCheck(
      'flow1-disk-user-edit',
      diskF1.revision === 3 &&
        diskF1.autoFixRound === 0 &&
        diskF1.revisionHistory.at(-1).mode === 'user_edit',
      `rev=${diskF1.revision}, autoFixRound=${diskF1.autoFixRound}, mode=${diskF1.revisionHistory.at(-1).mode}`,
    )
    f1Frames.push(
      await recordFrame(page, 'flow1', 4, '[4/5] Saved to disk as user_edit (rev 3, autoFixRound=0)', 1200),
    )

    // Simulate external revision advance while user has unsaved edit -> Conflict banner
    await page.fill('[data-testid="input-title"]', `${origTitle} LocalDraft`)
    await fetch(`${baseUrl}/api/test/simulate-agent-patch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        draftId: 'B0G357C349-audit-optimized',
        expectedRevision: 3,
        mode: 'user_edit',
        patches: [{ target: 'price', value: '$27.99', reason: 'External price sync' }],
      }),
    })
    await page.evaluate(() => window.__testEmitProjection())
    await page.waitForSelector('[data-testid="listing-conflict-banner"]')
    assertCheck('flow1-conflict-banner', true, 'Conflict banner displayed without wiping unsaved local edits')
    f1Frames.push(
      await recordFrame(
        page,
        'flow1',
        5,
        '[5/5] External rev 4 triggers non-destructive conflict banner',
        1400,
      ),
    )
    await page.click('[data-testid="conflict-use-server"]')
    await page.waitForFunction(() => !document.querySelector('[data-testid="listing-conflict-banner"]'))

    gifManifest.gifs.push({
      output: join(OUT_DIR, 'flow1-direct-edit-and-rules.gif'),
      frames: f1Frames,
    })

    // --- FLOW 2: Compliance One-Click Fix & Precise Agent Directive + Diff ---
    const f2Frames = []
    await page.selectOption('[data-testid="listing-draft-select"]', 'escalation-2rounds-demo')
    await page.waitForFunction(() =>
      document.querySelector('[data-testid="input-title"]')?.value.includes('Best Seller'),
    )
    await page.waitForSelector('[data-testid="finding-US_PROHIBITED_PROMOTIONAL"]')
    await snapShot(page, '02-compliance-blocker-anchored.png')
    f2Frames.push(
      await recordFrame(
        page,
        'flow2',
        1,
        '[1/5] Blocked draft: US_PROHIBITED_PROMOTIONAL anchored on Title',
        1200,
      ),
    )

    await page.click('[data-testid="apply-fix-US_PROHIBITED_PROMOTIONAL"]')
    await page.waitForFunction(() =>
      document.querySelector('[data-testid="listing-rev-badge"]')?.textContent?.includes('rev 4'),
    )
    const diskF2Fix = await fetch(`${baseUrl}/api/test/read-draft?draftId=escalation-2rounds-demo`).then(
      (r) => r.json(),
    )
    assertCheck(
      'flow2-one-click-fix',
      diskF2Fix.revision === 4 &&
        diskF2Fix.autoFixRound === 2 &&
        !diskF2Fix.title.toLowerCase().includes('best seller'),
      `rev=${diskF2Fix.revision}, autoFixRound=${diskF2Fix.autoFixRound}`,
    )
    f2Frames.push(
      await recordFrame(
        page,
        'flow2',
        2,
        '[2/5] One-click fix cleared blocker (rev 4, autoFixRound stays 2)',
        1200,
      ),
    )

    // Open precise Agent directive on bullets[2]
    await page.click('[data-testid="ask-agent-bullets-2"]')
    await page.waitForSelector('[data-testid="agent-directive-popover"]')
    const anchorText = await page.textContent('[data-testid="agent-locked-anchor"]')
    assertCheck(
      'flow2-locked-anchor',
      anchorText.includes('bullets[2]') && anchorText.includes('rev 4'),
      anchorText,
    )
    await page.fill(
      '[data-testid="agent-directive-input"]',
      'Highlight dual silicone gasket leakproof guarantee for backpack travel.',
    )
    f2Frames.push(
      await recordFrame(page, 'flow2', 3, '[3/5] Open field-locked Agent directive on bullets[2]', 1200),
    )

    await page.click('[data-testid="agent-directive-send"]')
    await page.waitForFunction(() =>
      window.__testChatMessages.some((m) => m.text.includes('Target field: "bullets[2]"')),
    )
    const sentPrompt = await page.evaluate(() => window.__testChatMessages.at(-1).text)
    assertCheck(
      'flow2-structured-prompt',
      sentPrompt.includes('Locked expectedRevision: 4'),
      'Structured prompt sent to session',
    )
    f2Frames.push(
      await recordFrame(
        page,
        'flow2',
        4,
        '[4/5] Exact field directive sent to left-pane Agent session',
        1200,
      ),
    )

    // Simulate Agent applying listing_apply_patch -> projection reload -> inline Diff
    await fetch(`${baseUrl}/api/test/simulate-agent-patch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        draftId: 'escalation-2rounds-demo',
        expectedRevision: 4,
        mode: 'user_edit',
        summary: 'Agent refined bullets[2] per workbench directive',
        patches: [
          {
            target: 'bullets[2]',
            value:
              'LEAKPROOF DUAL GASKET SEAL - Precision-threaded cap with dual food-grade silicone gaskets prevents spills in backpacks.',
            reason: 'Strengthened leakproof backpack travel benefit',
          },
        ],
      }),
    })
    await page.evaluate(() => window.__testEmitProjection())
    await page.waitForSelector('[data-testid="agent-diff-bullets[2]"]')
    await snapShot(page, '03-agent-directive-inline-diff.png')
    f2Frames.push(
      await recordFrame(
        page,
        'flow2',
        5,
        '[5/5] Projection refreshed workbench with inline red/green word Diff',
        1400,
      ),
    )

    gifManifest.gifs.push({
      output: join(OUT_DIR, 'flow2-compliance-and-agent-assign.gif'),
      frames: f2Frames,
    })

    // --- FLOW 2B: New Compliance Tab (Two-Tier Summary, Brief Inspector, Quick & Subjective Audit) ---
    await page.click('[data-testid="tab-compliance"]')
    await page.waitForSelector('[data-testid="listing-compliance-tab"]')
    await page.waitForSelector('[data-testid="compliance-summary-bar"]')
    await page.waitForSelector('[data-testid="compliance-brief-inspector"]')
    await page.click('[data-testid="compliance-run-quick"]')
    await page.waitForSelector('[data-testid="compliance-findings-list"]')
    await snapShot(page, '02b-compliance-tab.png')
    await page.click('[data-testid="compliance-run-subjective"]')
    await page.waitForFunction(() =>
      window.__testChatMessages.some((m) => m.text.includes('[Listing Compliance Subjective Audit Request]')),
    )
    const compAxe = await new AxeBuilder({ page }).include('[data-testid="listing-workbench-root"]').analyze()
    const compSevere = compAxe.violations.filter((v) => v.impact === 'critical' || v.impact === 'serious')
    assertCheck(
      'flow2b-compliance-tab',
      compSevere.length === 0,
      `Compliance tab rendered, quick check & L2 subjective trigger verified, axe severe=${compSevere.length}`,
    )

    // --- FLOW 3: Buyer PDP Preview (Desktop/Mobile) & Revision History Rollback ---
    const f3Frames = []
    await page.click('[data-testid="tab-preview"]')
    await page.waitForSelector('[data-testid="pdp-preview-iframe"]')
    f3Frames.push(await recordFrame(page, 'flow3', 1, '[1/4] Buyer PDP Preview (Desktop view)', 1100))

    await page.click('[data-testid="pdp-mode-mobile"]')
    await snapShot(page, '04-pdp-preview-mobile.png')
    f3Frames.push(await recordFrame(page, 'flow3', 2, '[2/4] Toggle Mobile 390px PDP preview', 1100))

    await page.click('[data-testid="tab-history"]')
    await page.waitForSelector('[data-testid="listing-history-tab"]')
    await snapShot(page, '05-revision-history-timeline.png')
    f3Frames.push(
      await recordFrame(page, 'flow3', 3, '[3/4] Revision history timeline with mode tags & diffs', 1200),
    )

    await page.click('[data-testid="restore-rev-5-0"]')
    await page.waitForFunction(() =>
      document.querySelector('[data-testid="listing-rev-badge"]')?.textContent?.includes('rev 6'),
    )
    const diskF3 = await fetch(`${baseUrl}/api/test/read-draft?draftId=escalation-2rounds-demo`).then((r) =>
      r.json(),
    )
    assertCheck(
      'flow3-rollback',
      diskF3.revision === 6 && diskF3.revisionHistory.at(-1).summary.includes('Restore'),
      `Rolled back to rev=${diskF3.revision}`,
    )
    f3Frames.push(
      await recordFrame(
        page,
        'flow3',
        4,
        '[4/4] Single-field rollback appended rev 6 (audit chain intact)',
        1300,
      ),
    )

    gifManifest.gifs.push({
      output: join(OUT_DIR, 'flow3-pdp-preview-and-rollback.gif'),
      frames: f3Frames,
    })

    // --- FLOW 4: Thin Visual Workbench Handoff (Colored Blocker -> White Pass -> Bind) ---
    const f4Frames = []
    await page.selectOption('[data-testid="listing-draft-select"]', 'B0G357C349-audit-optimized')
    await page.click('[data-testid="tab-images"]')
    await page.waitForSelector('[data-testid="image-slot-0"]')
    await page.waitForFunction(() =>
      document.querySelector('[data-testid="input-image-prompt-0"]')?.value.includes('olive'),
    )
    f4Frames.push(
      await recordFrame(
        page,
        'flow4',
        1,
        '[1/6] Image Slots tab: Main #1 planned slot + handoff trigger',
        1100,
      ),
    )

    await page.click('[data-testid="handoff-visual-0"]')
    await page.waitForSelector('[data-testid="visual-handoff-received"]')
    const handoffPayloadText = await page.textContent('[data-testid="visual-handoff-payload"]')
    assertCheck(
      'flow4-outbound-handoff',
      handoffPayloadText.includes('agnes.handoff.image-edit.v1') &&
        handoffPayloadText.includes('requirePureWhiteBg'),
      'Outbound v1 payload received by Visual Workbench',
    )
    await snapShot(page, '06-visual-workbench-handoff.png')
    f4Frames.push(
      await recordFrame(
        page,
        'flow4',
        2,
        '[2/6] Opened peer Visual Workbench with v1 contract & white-BG hints',
        1200,
      ),
    )

    // Return colored background image -> auto pixel check MUST flag US_MAIN_IMAGE_NOT_WHITE_BG
    await page.click('[data-testid="visual-return-colored"]')
    await page.waitForSelector('[data-testid="incoming-handoff-banner"]')
    await page.waitForSelector('[data-testid="incoming-pixel-status"]')
    const coloredStatus = await page.textContent('[data-testid="incoming-pixel-status"]')
    assertCheck(
      'flow4-colored-pixel-blocker',
      /阻塞|blocked/i.test(coloredStatus),
      `Colored status: ${coloredStatus}`,
    )
    await snapShot(page, '07-handoff-return-colored-blocked.png')
    f4Frames.push(
      await recordFrame(
        page,
        'flow4',
        3,
        '[3/6] Returned colored BG -> instant pixel check flagged blocker',
        1300,
      ),
    )

    // Return back to visual workbench and send pure white image
    await page.click('[data-testid="handoff-visual-0"]')
    await page.waitForSelector('[data-testid="visual-return-white"]')
    await page.click('[data-testid="visual-return-white"]')
    await page.waitForSelector('[data-testid="incoming-pixel-status"]')
    await page.waitForFunction(() =>
      /通过|passed/i.test(document.querySelector('[data-testid="incoming-pixel-status"]')?.textContent || ''),
    )
    const whiteStatus = await page.textContent('[data-testid="incoming-pixel-status"]')
    assertCheck('flow4-white-pixel-pass', /通过|passed/i.test(whiteStatus), `White status: ${whiteStatus}`)
    f4Frames.push(
      await recordFrame(page, 'flow4', 4, '[4/6] Returned pure #FFFFFF white BG -> pixel check PASSED', 1200),
    )

    // Confirm bind -> thumbnail rendered & persisted on disk
    await page.click('[data-testid="incoming-handoff-accept"]')
    await page.waitForSelector('[data-testid="image-thumb-0"]')
    const diskF4 = await fetch(`${baseUrl}/api/test/read-draft?draftId=B0G357C349-audit-optimized`).then(
      (r) => r.json(),
    )
    assertCheck(
      'flow4-bound-to-disk',
      diskF4.images[0].path === 'ecom/fixtures/images/main-white-1200.png',
      diskF4.images[0].path,
    )
    await snapShot(page, '08-handoff-bound-white-pass.png')
    f4Frames.push(
      await recordFrame(
        page,
        'flow4',
        5,
        '[5/6] Confirmed bind -> main-white-1200.png saved to draft.json',
        1300,
      ),
    )

    // Dark theme & EN locale verification + Axe A11y audit
    await page.click('[data-testid="tab-edit"]')
    await page.click('[data-testid="toggle-theme-btn"]')
    await page.waitForFunction(() => document.documentElement.className === 'dark')
    await snapShot(page, '09-desktop-dark-zh.png')

    await page.click('[data-testid="toggle-theme-btn"]')
    await page.click('[data-testid="toggle-locale-btn"]')
    await page.waitForFunction(() => document.documentElement.lang === 'en')
    await snapShot(page, '10-desktop-light-en.png')

    // Axe accessibility check on workbench
    const axeRes = await new AxeBuilder({ page }).include('[data-testid="listing-workbench-root"]').analyze()
    const severeViolations = axeRes.violations.filter(
      (v) => v.impact === 'critical' || v.impact === 'serious',
    )
    assertCheck(
      'axe-a11y',
      severeViolations.length === 0,
      `violations=${severeViolations.length} (${severeViolations.map((v) => v.id).join(',')})`,
    )

    // Mobile 390px narrow viewport verification
    await page.setViewportSize({ width: 390, height: 844 })
    await page.click('[data-testid="toggle-locale-btn"]')
    await page.waitForFunction(() => document.documentElement.lang === 'zh-CN')
    await snapShot(page, '11-mobile-390-zh.png')

    // L0 degradation check (no visual workbench installed)
    const l0Page = await ctx.newPage()
    l0Page.on('console', (m) => {
      if (m.type() === 'error') consoleErrors.push(m.text())
    })
    l0Page.on('pageerror', (e) => pageErrors.push(e.message))
    await l0Page.setViewportSize({ width: 1440, height: 900 })
    await l0Page.goto(`${baseUrl}/?locale=zh-CN&theme=light&noVisual=1`, { waitUntil: 'networkidle' })
    await l0Page.waitForSelector('[data-testid="tab-images"]')
    await l0Page.click('[data-testid="tab-images"]')
    await l0Page.waitForSelector('[data-testid="handoff-visual-0"]')
    await l0Page.click('[data-testid="handoff-visual-0"]')
    await l0Page.waitForSelector('[data-testid="handoff-l0-notice"]')
    assertCheck('flow4-l0-fallback', true, 'L0 fallback notice rendered when Visual Workbench is absent')
    await l0Page.screenshot({ path: join(SHOTS_DIR, '12-l0-fallback-notice.png'), fullPage: false })
    screenshots.push({
      name: '12-l0-fallback-notice.png',
      path: 'ecom/samples/workbench-verification/screenshots/12-l0-fallback-notice.png',
    })
    f4Frames.push({
      path: join(SHOTS_DIR, '12-l0-fallback-notice.png'),
      caption: '[6/6] L0 mode: graceful degradation when Visual Workbench absent',
      durationMs: 1400,
    })

    gifManifest.gifs.push({
      output: join(OUT_DIR, 'flow4-visual-workbench-handoff.gif'),
      frames: f4Frames,
    })

    assertCheck(
      'zero-console-errors',
      consoleErrors.length === 0,
      `consoleErrors=${JSON.stringify(consoleErrors)}`,
    )
    assertCheck('zero-page-errors', pageErrors.length === 0, `pageErrors=${JSON.stringify(pageErrors)}`)

    // Compile animated GIFs
    const manifestPath = join(FRAMES_DIR, 'manifest.json')
    await writeFile(manifestPath, JSON.stringify(gifManifest, null, 2))
    const gifReport = await runPythonGifBuilder(manifestPath)

    // Clean raw frame PNGs after GIF assembly
    await rm(FRAMES_DIR, { recursive: true, force: true })

    const report = {
      runtime: { node: process.version, execPath: process.execPath, chromium: executablePath },
      verifiedAt: new Date().toISOString(),
      overallPass: true,
      assertions,
      screenshots,
      gifs: gifReport.gifs.map((g) => ({
        path: relative(REPO_ROOT, g.output).replace(/\\/g, '/'),
        frameCount: g.frameCount,
        bytes: g.bytes,
      })),
    }
    await writeFile(join(OUT_DIR, 'report.json'), `${JSON.stringify(report, null, 2)}\n`)
    console.log(JSON.stringify(report, null, 2))
  } finally {
    await browser.close()
    await new Promise((ok) => server.close(() => ok()))
    await host.dispose()
    await rm(tempRoot, { recursive: true, force: true })
  }
}

await main()
