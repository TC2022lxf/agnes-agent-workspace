import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'
import { checkToolchain } from '../../../../tools/toolchain/check.mjs'
import { createContainedWorkspaceFs } from '../lib/canvas-store.mjs'

checkToolchain()

const __dirname = dirname(fileURLToPath(import.meta.url))
const PLUGIN_DIR = resolve(__dirname, '..')
const REPO_ROOT = resolve(PLUGIN_DIR, '..', '..', '..')
const OUT_DIR = join(PLUGIN_DIR, 'verification')

const webRequire = createRequire(join(REPO_ROOT, 'packages', 'web', 'package.json'))
const esbuild = webRequire('esbuild')
const hostExtRequire = createRequire(join(REPO_ROOT, 'packages', 'host-extensions', 'package.json'))
const hostRequire = createRequire(join(REPO_ROOT, 'packages', 'host', 'package.json'))

const { createJiti } = hostExtRequire('jiti')
const bootstrapJiti = createJiti(join(REPO_ROOT, 'packages', 'host', 'package.json'), {
  moduleCache: false,
  tryNative: false,
})
const pluginRuntimeNs = await bootstrapJiti.import(
  hostRequire.resolve('@agnes/plugin-runtime'),
)
const typeboxNs = hostRequire('@sinclair/typebox')
const jiti = createJiti(join(REPO_ROOT, 'packages', 'host', 'package.json'), {
  moduleCache: false,
  tryNative: false,
  virtualModules: {
    '@agnes/plugin-runtime': pluginRuntimeNs,
    '@sinclair/typebox': typeboxNs,
  },
})

const { createPluginTestHost, createPluginTestRegistration } = await jiti.import(
  join(REPO_ROOT, 'packages', 'host', 'testkit', 'author', 'index.ts'),
)
const { discoverLocalPlugins, localPluginRoots, stageLocalPlugin } = await jiti.import(
  join(REPO_ROOT, 'packages', 'package-manager', 'src', 'index.ts'),
)
const { inspectStaged } = await jiti.import(
  join(REPO_ROOT, 'packages', 'package-manager', 'src', 'inspect.ts'),
)
const { main: canvasMain } = await jiti.import(join(PLUGIN_DIR, 'index.mjs'))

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
  throw new Error('NO_LOCAL_CHROMIUM_FOUND')
}

async function bundlePlatformShim(entryCode, external = []) {
  const result = await esbuild.build({
    stdin: {
      contents: entryCode,
      resolveDir: join(REPO_ROOT, 'packages', 'web'),
      loader: 'js',
    },
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'browser',
    target: ['es2022'],
    external,
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  return result.outputFiles[0].text
}

async function verifyInspectStaged() {
  const isolatedHome = await mkdtemp(join(tmpdir(), 'agnes-canvas-v2-home-'))
  const isolatedStage = await mkdtemp(join(tmpdir(), 'agnes-canvas-v2-stage-'))
  try {
    await mkdir(join(isolatedHome, 'plugins'), { recursive: true })
    const candidates = discoverLocalPlugins(localPluginRoots(isolatedHome, REPO_ROOT))
    const canvasCand = candidates.find((c) => c.name === 'canvas-studio')
    assert.ok(canvasCand, 'canvas-studio candidate not discovered')

    const stageDir = join(isolatedStage, 'canvas-studio')
    const staged = stageLocalPlugin(canvasCand, stageDir)

    const inspected = await inspectStaged({
      dir: stageDir,
      source: canvasCand.source,
      fetched: {
        dir: stageDir,
        version: staged.pkg.version,
        license: staged.pkg.license,
        dependencies: staged.pkg.dependencies ?? {},
        integrity: staged.integrity,
      },
    })

    assert.deepEqual(inspected.preview.blockers, [], `Inspect blockers: ${JSON.stringify(inspected.preview.blockers)}`)
    const clientContrib = inspected.preview.contributions.find((c) => c.kind === 'client')
    assert.ok(clientContrib, 'Missing client contribution in inspected preview')
    assert.equal(clientContrib.client.slotCatalogVersion, 'dsh-client-slots/v1')
    assert.deepEqual(clientContrib.client.slots, ['conversation.session.header.actions'])
    assert.deepEqual(clientContrib.client.services, [
      'canvas.asset',
      'canvas.create',
      'canvas.delete',
      'canvas.import',
      'canvas.list',
      'canvas.read',
      'canvas.save',
    ])
    console.log('[1/3] inspectStaged PASSED (0 blockers, 7 services, 1 slot)')
  } finally {
    await rm(isolatedHome, { recursive: true, force: true }).catch(() => {})
    await rm(isolatedStage, { recursive: true, force: true }).catch(() => {})
  }
}

async function main() {
  await verifyInspectStaged()

  await mkdir(OUT_DIR, { recursive: true })
  const wsDir = await mkdtemp(join(tmpdir(), 'agnes-canvas-v2-ws-'))
  let host = null
  let server = null
  let browser = null

  try {
    await mkdir(join(wsDir, 'ecom', 'drafts', 'real-s1-peakstride'), { recursive: true })
    await cp(
      join(REPO_ROOT, 'ecom', 'drafts', 'real-s1-peakstride'),
      join(wsDir, 'ecom', 'drafts', 'real-s1-peakstride'),
      { recursive: true },
    )
    await mkdir(join(wsDir, 'generated-images'), { recursive: true })
    const sampleImgSrc = join(REPO_ROOT, 'generated-images', 'latte-minimal-wood-cookie.png')
    assert.ok(existsSync(sampleImgSrc), 'Expected sample generated image latte-minimal-wood-cookie.png')
    const sampleImgDiskBytes = await readFile(sampleImgSrc)
    await cp(sampleImgSrc, join(wsDir, 'generated-images', 'latte-minimal-wood-cookie.png'))

    const wsFs = createContainedWorkspaceFs(wsDir)
    const pkgJson = JSON.parse(await readFile(join(PLUGIN_DIR, 'package.json'), 'utf8'))
    const bridge = createPluginTestRegistration({
      describePackage: () => ({
        version: pkgJson.version,
        integrity: 'sha256-canvas-v2-verify',
        declaredCapabilities: pkgJson.agnes.plugins[0].capabilities,
      }),
    })
    host = await createPluginTestHost(canvasMain, {
      packageDir: PLUGIN_DIR,
      registration: bridge,
      services: { skills: { register: () => () => {} } },
      context: { fs: wsFs, cwd: wsDir },
    })

    // [2/3] Verify chunked canvas.asset lossless reassembly on 595 KiB real PNG
    {
      const binding = bridge.serviceRegistry.binding(['canvas.asset'])
      const entry = bridge.serviceRegistry.resolve(binding.extension, 'canvas.asset')
      const sctx = { signal: new AbortController().signal, cwd: wsDir, session: { workspaceRoot: wsDir }, fs: wsFs }
      const chunks = []
      let offset = 0
      let parsedWidth
      let parsedHeight
      while (true) {
        const res = await entry.handler({ path: 'generated-images/latte-minimal-wood-cookie.png', offset }, sctx)
        if (offset === 0) {
          parsedWidth = res.width
          parsedHeight = res.height
        }
        const buf = Buffer.from(res.base64, 'base64')
        chunks.push(buf)
        offset += res.length
        if (res.done) break
      }
      const reassembled = Buffer.concat(chunks)
      assert.equal(reassembled.byteLength, sampleImgDiskBytes.byteLength, 'Reassembled byte length mismatch')
      assert.ok(reassembled.equals(sampleImgDiskBytes), 'Reassembled bytes differ from disk PNG')
      assert.ok(parsedWidth > 0 && parsedHeight > 0, `Expected PNG dimensions, got ${parsedWidth}x${parsedHeight}`)
      console.log(`[2/3] canvas.asset chunked streaming PASSED (${chunks.length} chunks, ${parsedWidth}x${parsedHeight}, ${reassembled.byteLength} bytes)`)
    }

    // Bundle ONE shared React 18 + ReactDOM vendor ESM so every importmap entry shares the exact same instance
    const vendorEsm = await bundlePlatformShim(`
      import React from 'react';
      import ReactDOM from 'react-dom';
      import * as ReactDOMClient from 'react-dom/client';
      export { React, ReactDOM, ReactDOMClient };
    `)
    const reactHooks = [
      'Children', 'Component', 'Fragment', 'Profiler', 'PureComponent', 'StrictMode', 'Suspense',
      'cloneElement', 'createContext', 'createElement', 'createFactory', 'createRef', 'forwardRef',
      'isValidElement', 'lazy', 'memo', 'startTransition', 'useCallback', 'useContext', 'useDebugValue',
      'useDeferredValue', 'useEffect', 'useId', 'useImperativeHandle', 'useInsertionEffect',
      'useLayoutEffect', 'useMemo', 'useReducer', 'useRef', 'useState', 'useSyncExternalStore',
      'useTransition', 'version',
    ]
    const reactEsm = `import { React } from '/vendor/bundle.js'; export default React; export const { ${reactHooks.join(', ')} } = React;`
    const reactJsxEsm = `
      import { React } from '/vendor/bundle.js';
      export const Fragment = React.Fragment;
      export function jsx(type, props, key) {
        const next = key !== undefined ? { ...props, key } : props;
        return React.createElement(type, next);
      }
      export const jsxs = jsx;
      export default { Fragment, jsx, jsxs };
    `
    const reactDomEsm = `import { ReactDOM } from '/vendor/bundle.js'; export default ReactDOM; export const { createPortal, flushSync, findDOMNode, hydrate, render, unmountComponentAtNode, unstable_batchedUpdates, version } = ReactDOM;`
    const reactDomClientEsm = `import { ReactDOMClient } from '/vendor/bundle.js'; const c = ReactDOMClient.createRoot ? ReactDOMClient : ReactDOMClient.default; export default c; export const { createRoot, hydrateRoot } = c;`
    const webClientShim = `
      export const homeNavigation = {
        open(id, selection) {
          window.__canvasNavOpened = { id, selection };
          window.__setMockView?.('canvas', undefined, selection);
        },
        close() {
          window.__canvasNavClosed = true;
          window.__setMockView?.('conversation');
        }
      };
      export const workbenchNavigation = {
        open() { return true; }
      };
    `
    const tokensCss = await readFile(join(REPO_ROOT, 'packages', 'web', 'public', 'styles', '01-tokens.css'), 'utf8')
    const clientJs = await readFile(join(PLUGIN_DIR, 'client', 'client.js'), 'utf8')
    const clientCss = await readFile(join(PLUGIN_DIR, 'client', 'styles.css'), 'utf8')

    const timelinesBySession = new Map()
    const ensureTimeline = (sid) => {
      if (!timelinesBySession.has(sid)) {
        timelinesBySession.set(sid, {
          sessionId: sid,
          upto: 0,
          generation: 1,
          opState: { running: false },
          nodes: [],
          turns: [],
        })
      }
      return timelinesBySession.get(sid)
    }
    const dispatchedPrompts = []

    const htmlShell = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>Agnes Canvas Studio V2 — Live Verification</title>
  <link rel="icon" href="/favicon.ico" />
  <link rel="stylesheet" href="/tokens.css" />
  <link rel="stylesheet" href="/plugin/styles.css" />
  <style>
    * { box-sizing: border-box; }
    html, body, #app { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; font-family: var(--font-sans, system-ui, sans-serif); background: var(--agnes-bg-page); color: var(--agnes-text-primary); }
    .shell { display: flex; width: 100%; height: 100%; }
    .sidebar { width: 224px; flex-shrink: 0; background: var(--agnes-bg-app-sidebar); border-right: 1px solid var(--agnes-line-primary); padding: 14px 10px; display: flex; flex-direction: column; gap: 6px; }
    .brand { font-weight: 700; font-size: 14px; padding: 6px 10px 12px; color: var(--agnes-brand-mark); }
    .nav-item { display: flex; align-items: center; gap: 8px; padding: 7px 10px; border-radius: 8px; font-size: 13px; color: var(--agnes-text-secondary); cursor: pointer; border: none; background: transparent; text-align: left; width: 100%; }
    .nav-item.is-active { background: var(--agnes-bg-surface); color: var(--agnes-text-primary); font-weight: 600; border: 1px solid var(--agnes-line-primary); }
    .main { flex: 1; min-width: 0; height: 100%; display: flex; flex-direction: column; }
  </style>
  <script type="importmap">
  {
    "imports": {
      "react": "/vendor/react.js",
      "react/jsx-runtime": "/vendor/react-jsx-runtime.js",
      "react-dom": "/vendor/react-dom.js",
      "react-dom/client": "/vendor/react-dom-client.js",
      "@agnes/web-client": "/vendor/web-client.js"
    }
  }
  </script>
</head>
<body>
  <div id="app"></div>
  <script type="module">
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { apply } from '/plugin/client.js';

    const localeMap = {};
    const homeMap = new Map();
    const slotMap = new Map();
    const projListeners = new Set();
    const readinessListeners = new Set();
    const sessionListeners = new Set();
    let sessionSeq = 0;
    let readinessState = { status: 'no-session', epoch: 0 };
    window.__openSessionEvents = [];
    window.__currentSessionId = '';

    function emitReadiness(next) {
      readinessState = { ...next, epoch: readinessState.epoch + 1 };
      window.__currentSessionId = readinessState.sessionId || '';
      for (const fn of [...readinessListeners]) fn();
      for (const fn of [...sessionListeners]) fn();
    }

    window.addEventListener('agnes:open-session', (e) => {
      const detail = e.detail || {};
      window.__openSessionEvents.push(detail);
      const targetId = detail.sessionId;
      if (!targetId) return;
      // Simulate real host transition: connecting -> ready (catches any premature effect bug)
      emitReadiness({ status: 'connecting', sessionId: targetId });
      setTimeout(() => {
        emitReadiness({ status: 'ready', sessionId: targetId });
      }, 60);
    });

    const ctx = {
      locale: {
        register(_ns, catalog) {
          Object.assign(localeMap, catalog['zh-CN'] || catalog.en || {});
          return () => {};
        },
        t(key) { return localeMap[key] ?? key; }
      },
      agnes: {
        workspace: {
          async list() {
            return { items: [{ path: '/verify/workspace', available: true, kind: 'local' }] };
          }
        },
        session: {
          async new() {
            sessionSeq += 1;
            return { id: 'verify-session-' + sessionSeq };
          }
        },
        services: {
          async call(name, payload) {
            if (!readinessState.sessionId) {
              throw new Error('client service requires an active session');
            }
            const res = await fetch('/api/service/' + encodeURIComponent(name), {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'X-Session-Id': readinessState.sessionId },
              body: JSON.stringify(payload ?? {})
            });
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || 'Service error');
            return json.output;
          },
          async effect(name, payload) {
            if (!readinessState.sessionId || readinessState.status !== 'ready') {
              throw new Error('client effect requires a ready session');
            }
            return this.call(name, payload);
          }
        }
      },
      session: {
        get sessionId() { return readinessState.sessionId; },
        subscribe(fn) {
          sessionListeners.add(fn);
          return () => sessionListeners.delete(fn);
        },
        readiness: {
          getSnapshot: () => readinessState,
          subscribe(fn) {
            readinessListeners.add(fn);
            return () => readinessListeners.delete(fn);
          }
        },
        projection: {
          async read(name = 'session.ui') {
            const sid = readinessState.sessionId || 'verify-session-1';
            const res = await fetch('/api/timeline?sessionId=' + encodeURIComponent(sid));
            const value = await res.json();
            return { status: 'available', name, asOfSeq: value.upto || 0, stateVersion: 1, value };
          },
          subscribe(fn) {
            projListeners.add(fn);
            return () => projListeners.delete(fn);
          }
        },
        commands: {
          async prompt(blocks) {
            const sid = readinessState.sessionId || 'verify-session-1';
            const res = await fetch('/api/prompt', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ sessionId: sid, blocks })
            });
            if (!res.ok) throw new Error('Prompt failed');
            for (const fn of projListeners) fn();
          }
        }
      },
      homeEntries: {
        register(entry) {
          homeMap.set(entry.id, entry);
          return () => homeMap.delete(entry.id);
        }
      },
      slots: {
        register(reg, comp) {
          slotMap.set(reg.name, comp);
          return () => slotMap.delete(reg.name);
        }
      },
      effect() {}
    };

    apply(ctx, { publicConfig: {} });
    const canvasEntry = homeMap.get('canvas-studio');

    function Shell() {
      const [viewState, setViewState] = React.useState({ view: 'canvas', overrideSessionId: undefined, selection: undefined });
      React.useEffect(() => {
        window.__setMockView = (view, overrideSessionId, selection) => {
          setViewState({ view: view || 'canvas', overrideSessionId, selection });
        };
      }, []);

      const PageComp = canvasEntry?.component;
      const HeaderActionComp = slotMap.get('conversation.session.header.actions');
      const convSessionId = viewState.overrideSessionId ?? readinessState.sessionId ?? '';

      return React.createElement('div', { className: 'shell' },
        React.createElement('aside', { className: 'sidebar', 'data-testid': 'host-sidebar' },
          React.createElement('div', { className: 'brand' }, 'Agnes 创意工作台'),
          React.createElement('button', { type: 'button', className: 'nav-item' }, '插件'),
          React.createElement('button', { type: 'button', className: 'nav-item' }, '智能体'),
          React.createElement('button', { type: 'button', className: 'nav-item' }, '✦ Superagent'),
          React.createElement('button', {
            type: 'button',
            className: 'nav-item' + (viewState.view === 'canvas' ? ' is-active' : ''),
            'data-testid': 'home-entry-canvas-studio',
            onClick: () => setViewState({ view: 'canvas', overrideSessionId: undefined, selection: undefined })
          }, '❖ ' + ctx.locale.t(canvasEntry.titleKey))
        ),
        React.createElement('main', { className: 'main', style: { position: 'relative' } },
          viewState.view === 'canvas'
            ? (PageComp ? React.createElement(PageComp, { context: { selection: viewState.selection } }) : null)
            : React.createElement('div', { 'data-testid': 'mock-conversation-view', style: { position: 'relative', width: '100%', height: '100%', padding: 24 } },
                HeaderActionComp
                  ? React.createElement(HeaderActionComp, { owner: { sessionId: convSessionId } })
                  : null,
                React.createElement('div', { style: { marginTop: 48 } }, 'Conversation Session: ' + convSessionId)
              )
        )
      );
    }

    createRoot(document.getElementById('app')).render(React.createElement(Shell));
  </script>
</body>
</html>`

    server = createServer(async (req, res) => {
      try {
        const url = new URL(req.url, 'http://127.0.0.1')
        if (url.pathname === '/') {
          res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Content-Security-Policy': "img-src 'self' blob:; connect-src 'self'",
          })
          res.end(htmlShell)
          return
        }
        if (url.pathname === '/favicon.ico') {
          res.writeHead(204)
          res.end()
          return
        }
        if (url.pathname === '/tokens.css') {
          res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8' })
          res.end(tokensCss)
          return
        }
        if (url.pathname === '/plugin/styles.css') {
          res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8' })
          res.end(clientCss)
          return
        }
        if (url.pathname === '/plugin/client.js') {
          res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' })
          res.end(clientJs)
          return
        }
        if (url.pathname === '/vendor/bundle.js') {
          res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' })
          res.end(vendorEsm)
          return
        }
        if (url.pathname === '/vendor/react.js') {
          res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' })
          res.end(reactEsm)
          return
        }
        if (url.pathname === '/vendor/react-jsx-runtime.js') {
          res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' })
          res.end(reactJsxEsm)
          return
        }
        if (url.pathname === '/vendor/react-dom.js') {
          res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' })
          res.end(reactDomEsm)
          return
        }
        if (url.pathname === '/vendor/react-dom-client.js') {
          res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' })
          res.end(reactDomClientEsm)
          return
        }
        if (url.pathname === '/vendor/web-client.js') {
          res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' })
          res.end(webClientShim)
          return
        }
        if (url.pathname === '/api/timeline') {
          const sid = url.searchParams.get('sessionId') || 'verify-session-1'
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify(ensureTimeline(sid)))
          return
        }
        if (url.pathname.startsWith('/api/service/') && req.method === 'POST') {
          const svcName = decodeURIComponent(url.pathname.slice('/api/service/'.length))
          const chunks = []
          for await (const c of req) chunks.push(c)
          const input = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
          const reqSessionId = req.headers['x-session-id'] ? String(req.headers['x-session-id']) : 'verify-session-1'
          const binding = bridge.serviceRegistry.binding([svcName])
          if (!binding) {
            res.writeHead(404, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ error: `Unknown service: ${svcName}` }))
            return
          }
          const entry = bridge.serviceRegistry.resolve(binding.extension, svcName)
          const output = await entry.handler(input, {
            signal: new AbortController().signal,
            cwd: wsDir,
            session: { id: reqSessionId, sessionId: reqSessionId, workspaceRoot: wsDir },
            fs: wsFs,
          })
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ output }))
          return
        }
        if (url.pathname === '/api/prompt' && req.method === 'POST') {
          const chunks = []
          for await (const c of req) chunks.push(c)
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
          const sid = body.sessionId || 'verify-session-1'
          dispatchedPrompts.push(body.blocks)
          const userText = body.blocks?.[0]?.text || ''
          const shortInstruction = userText.split('User instruction: ')[1]?.split('\n\n')[0] || userText
          const curTl = ensureTimeline(sid)
          const nextTl = {
            ...curTl,
            upto: curTl.upto + 3,
            nodes: [
              ...curTl.nodes,
              { kind: 'user', id: `u-${Date.now()}`, seq: curTl.upto + 1, content: [{ type: 'text', text: shortInstruction }] },
              { kind: 'tool', id: `t-${Date.now()}`, seq: curTl.upto + 2, toolUseId: 'tu-1', name: 'image_generate', presentation: { title: 'image_generate · 生成主图变体' } },
              {
                kind: 'assistant',
                id: `a-${Date.now()}`,
                seq: curTl.upto + 3,
                text: '已收到画布选中上下文，正在基于参考图生成高清变体并自动同步回画布。',
              },
            ],
          }
          timelinesBySession.set(sid, nextTl)
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ ok: true }))
          return
        }
        res.writeHead(404)
        res.end('Not Found')
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: err?.message || String(err) }))
      }
    })

    await new Promise((r) => server.listen(0, '127.0.0.1', r))
    const baseUrl = `http://127.0.0.1:${server.address().port}`

    const executablePath = await resolveBrowserExecutable()
    browser = await chromium.launch({ executablePath, headless: true })
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    const page = await context.newPage()

    const pageErrors = []
    const consoleErrors = []
    page.on('pageerror', (err) => {
      console.error('[pageerror]', err.message)
      pageErrors.push(err.message)
    })
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        console.error('[console.error]', msg.text())
        consoleErrors.push(msg.text())
      }
    })

    await page.goto(baseUrl, { waitUntil: 'networkidle' })

    // 1. Welcome screen: exactly 3 buttons (Import from Assets / Import from Local / New Canvas)
    await page.locator('[data-testid="canvas-empty-state"]').waitFor({ state: 'visible', timeout: 10000 })
    await page.locator('[data-testid="canvas-welcome-import-assets"]').waitFor({ state: 'visible' })
    await page.locator('[data-testid="canvas-welcome-import-local"]').waitFor({ state: 'visible' })
    await page.locator('[data-testid="canvas-welcome-new"]').waitFor({ state: 'visible' })
    await page.screenshot({ path: join(OUT_DIR, '01-welcome.png') })

    // 2. Import Listing Draft via unified Asset Modal, then import 595 KiB real PNG and verify thumbnail <img> renders!
    await page.locator('[data-testid="canvas-welcome-import-assets"]').click()
    await page.locator('[data-testid="canvas-import-modal"]').waitFor({ state: 'visible' })
    await page.locator('[data-testid^="canvas-import-draft-"]').first().click()
    await page.locator('[data-node-kind="html"]').first().waitFor({ state: 'visible', timeout: 10000 })

    await page.locator('[data-testid="canvas-import-btn"]').click()
    await page.locator('[data-testid="canvas-import-tab-images"]').click()
    await page.locator('[data-testid="canvas-import-img-latte-minimal-wood-cookie.png"]').click()
    const imgNode = page.locator('[data-node-kind="image"]').first()
    await imgNode.waitFor({ state: 'visible', timeout: 10000 })
    await page.waitForFunction(() => {
      const image = document.querySelector('[data-node-kind="image"] img.cs-artboard__img')
      return image?.complete && image.naturalWidth > 0
    }, undefined, { timeout: 5000 })
    const thumb = await imgNode.locator('img.cs-artboard__img').evaluate((img) => ({
      src: img.src,
      longestEdge: Math.max(img.naturalWidth, img.naturalHeight),
    }))
    assert.ok(thumb.src.startsWith('blob:'), 'Thumbnail must use a host-compatible blob URL')
    assert.equal(thumb.longestEdge, 720)
    // Verify old bottom-left Controls is gone and new top floating Zoom + Fit All + Layers pill is mounted
    assert.equal(await page.locator('.react-flow__controls').count(), 0, 'Bottom-left ReactFlow Controls must be removed')
    await page.getByTestId('canvas-viewport-pill').waitFor({ state: 'visible' })
    await page.getByTestId('canvas-zoom-in').waitFor({ state: 'visible' })
    await page.getByTestId('canvas-zoom-pct').waitFor({ state: 'visible' })
    await page.getByTestId('canvas-zoom-out').waitFor({ state: 'visible' })
    await page.getByTestId('canvas-fit-all-btn').waitFor({ state: 'visible' })
    await page.getByTestId('canvas-layers-btn').waitFor({ state: 'visible' })
    await page.getByTestId('canvas-fit-all-btn').click()
    await page.waitForTimeout(450)
    await page.screenshot({ path: join(OUT_DIR, '02-stitch-floating-islands.png') })

    // Verify Layers panel: list layers, toggle visibility, and click layer to select
    await page.getByTestId('canvas-layers-btn').click()
    await page.getByTestId('canvas-layers-panel').waitFor({ state: 'visible' })
    const imageLayerItem = page.locator('[data-testid^="canvas-layer-item-"]').first()
    await imageLayerItem.waitFor({ state: 'visible' })
    const firstImgNodeId = await page.locator('.react-flow__node-image').first().getAttribute('data-id')
    assert.ok(firstImgNodeId, 'Expected first image node ID')
    await page.getByTestId(`canvas-layer-visibility-${firstImgNodeId}`).click()
    await imgNode.waitFor({ state: 'hidden', timeout: 3000 })
    await page.getByTestId(`canvas-layer-visibility-${firstImgNodeId}`).click()
    await imgNode.waitFor({ state: 'visible', timeout: 3000 })
    await page.getByTestId('canvas-layers-btn').click()
    await page.getByTestId('canvas-layers-panel').waitFor({ state: 'hidden' })

    // Verify LinkFox-style left chat collapse & expand
    await page.getByTestId('canvas-chat-minimize').click()
    const collapsedChat = page.getByTestId('canvas-chat-collapsed')
    await collapsedChat.waitFor({ state: 'visible' })
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-testid="canvas-chat-collapsed"]')
      return el && el.getBoundingClientRect().height <= 56
    }, undefined, { timeout: 3000 })
    const collapsedBox = await collapsedChat.boundingBox()
    assert.ok(collapsedBox && collapsedBox.height <= 56, `Collapsed chat should be a compact capsule, got height=${collapsedBox?.height}`)
    await page.getByTestId('canvas-chat-expand').click()
    await page.getByTestId('canvas-chat-drawer').waitFor({ state: 'visible' })

    // 3. Select the image artboard -> verify Right Frosted Inspector + Left Chat Drawer live prompt & timeline!
    await imgNode.click({ position: { x: 80, y: 16 } })
    await page.locator('[data-testid="canvas-inspector"]').waitFor({ state: 'visible', timeout: 5000 })
    const selectedImage = page.locator('.react-flow__node-image.selected')
    const viewOriginal = page.getByTestId('canvas-inspector-view-original')
    await viewOriginal.waitFor({ state: 'visible' })
    const selectedImageId = await selectedImage.getAttribute('data-id')
    assert.ok(selectedImageId, 'Selected image must have a node ID')
    await page.getByTestId('canvas-prompt-input').fill('基于这张拿铁图生成 4 组亚马逊主图变体')
    const refreshApplied = page.waitForResponse((response) => response.url().endsWith('/api/service/canvas.read'))
    await page.getByTestId('canvas-prompt-send').click()
    await page.locator('.cs-msg--assistant').first().waitFor({ state: 'visible', timeout: 5000 })
    assert.equal(dispatchedPrompts.length, 1)
    assert.ok(dispatchedPrompts[0][0].text.includes(`"id": "${selectedImageId}"`), 'Prompt must include the selected image ID')
    const refreshResponse = await refreshApplied
    assert.ok(refreshResponse.ok(), 'Canvas refresh after image_generate must succeed')
    const refreshed = await refreshResponse.json()
    assert.ok(refreshed.output.canvas.items.some((item) => item.id === selectedImageId), 'The selected image must still exist in the refreshed canvas')
    await page.waitForFunction(() => document.querySelector('[data-testid="canvas-save-state"]')?.textContent === '已保存')
    assert.equal(await selectedImage.getAttribute('data-id', { timeout: 2000 }), selectedImageId)
    await viewOriginal.waitFor({ state: 'visible', timeout: 2000 })
    await page.screenshot({ path: join(OUT_DIR, '03-inspector-and-chat.png') })

    // 4. Immersive Mode -> full 1440x900 viewport covering host sidebar
    await page.locator('[data-testid="canvas-immersive-toggle"]').click()
    await page.waitForTimeout(300)
    const rootBox = await page.locator('[data-testid="canvas-studio-page"]').boundingBox()
    assert.equal(Math.round(rootBox.width), 1440, `Expected immersive width 1440, got ${rootBox.width}`)
    assert.equal(Math.round(rootBox.height), 900, `Expected immersive height 900, got ${rootBox.height}`)
    await page.screenshot({ path: join(OUT_DIR, '04-immersive-mode.png') })

    // 5. Open Lossless Original Image Lightbox from Inspector
    await viewOriginal.click()
    const lightbox = page.getByTestId('canvas-lightbox')
    await lightbox.waitFor({ state: 'visible', timeout: 5000 })
    await page.waitForFunction(() => {
      const img = document.querySelector('.cs-lightbox-img')
      return img?.src.startsWith('blob:') && img.complete && img.naturalWidth === 1200 && img.naturalHeight === 896
    })
    await page.screenshot({ path: join(OUT_DIR, '05-original-lightbox.png') })
    const downloadReady = page.waitForEvent('download')
    await page.getByTestId('canvas-lightbox-download').click()
    const download = await downloadReady
    assert.deepEqual(await readFile(await download.path()), sampleImgDiskBytes, 'Download must contain the original bytes')

    await page.keyboard.press('Escape')
    await lightbox.waitFor({ state: 'hidden' })
    const immersivePage = page.locator('[data-testid="canvas-studio-page"].is-immersive')
    await immersivePage.waitFor({ state: 'visible' })
    await page.keyboard.press('Escape')
    await immersivePage.waitFor({ state: 'hidden' })
    await viewOriginal.waitFor({ state: 'visible' })

    // 6. Dark Theme
    await page.evaluate(() => document.documentElement.classList.add('dark'))
    await page.waitForTimeout(300)
    await page.screenshot({ path: join(OUT_DIR, '06-dark-theme.png') })

    const blankPoint = await page.locator('.react-flow__pane').evaluate((pane) => {
      const rect = pane.getBoundingClientRect()
      const x = Math.round(rect.left + rect.width / 2)
      for (let y = Math.floor(rect.bottom) - 20; y > rect.top; y -= 20) {
        if (document.elementFromPoint(x, y) === pane) return { x, y }
      }
      return null
    })
    assert.ok(blankPoint, 'The center of the canvas must have a reachable blank point')
    await page.mouse.click(blankPoint.x, blankPoint.y)
    await page.getByTestId('canvas-inspector').waitFor({ state: 'hidden', timeout: 2000 })
    assert.equal(await selectedImage.count(), 0)

    // Verify 1-to-1 Canvas <-> Session binding + Conversation "Return to Canvas" button
    const canvasAId = await page.getByTestId('canvas-selector').inputValue()
    const sessionAId = await page.evaluate(() => window.__currentSessionId)
    assert.ok(canvasAId && sessionAId, 'Canvas A must have a bound ready session')

    // Create Canvas B -> must create a brand-new session B while preserving Canvas Studio open
    const createBRes = page.waitForResponse((r) => r.url().endsWith('/api/service/canvas.create'))
    await page.getByTestId('canvas-new-btn').click()
    const createBJson = await (await createBRes).json()
    const canvasBId = createBJson.output.canvas.canvasId
    const sessionBId = createBJson.output.canvas.sessionId
    assert.ok(canvasBId !== canvasAId, 'Canvas B must have a distinct canvasId')
    assert.ok(sessionBId && sessionBId !== sessionAId, 'Canvas B must create and bind a distinct session')
    assert.equal(await page.evaluate(() => window.__currentSessionId), sessionBId)
    assert.ok(
      await page.evaluate(() => window.__openSessionEvents.every((ev) => ev.preserveHome === true)),
      'Canvas session switches must keep preserveHome: true',
    )

    // Switch back to Canvas A -> active session must switch back to sessionAId
    await page.getByTestId('canvas-selector').selectOption(canvasAId)
    await page.waitForFunction((expectedSid) => window.__currentSessionId === expectedSid, sessionAId, { timeout: 5000 })

    // Open Conversation view for sessionAId -> "Return to Canvas" button must render and navigate back to Canvas A
    await page.evaluate(() => window.__setMockView('conversation'))
    const returnBtn = page.getByTestId('conversation-open-canvas-btn')
    await returnBtn.waitFor({ state: 'visible', timeout: 5000 })
    assert.ok((await returnBtn.textContent())?.includes('返回画布'), 'Conversation header must show 返回画布 button')

    // Unbound session must NOT render the Return to Canvas button
    await page.evaluate(() => window.__setMockView('conversation', 'unbound-session-999'))
    await returnBtn.waitFor({ state: 'hidden', timeout: 3000 })
    assert.equal(await returnBtn.count(), 0, 'Unbound session must not show 返回画布 button')

    // Clicking Return to Canvas on bound sessionAId must open canvas-studio on canvasAId
    await page.evaluate(() => window.__setMockView('conversation'))
    await returnBtn.waitFor({ state: 'visible', timeout: 5000 })
    await returnBtn.click()
    await page.getByTestId('canvas-top-islands').waitFor({ state: 'visible', timeout: 5000 })
    assert.equal(await page.getByTestId('canvas-selector').inputValue(), canvasAId)

    // Delete Canvas B so clean-up loop returns cleanly to welcome state
    await page.request.post(`${baseUrl}/api/service/canvas.delete`, { data: { canvasId: canvasBId } })

    // Exercise the other two welcome actions with an empty canvas list in the isolated workspace.
    page.on('response', async (response) => {
      if (response.ok() || !response.url().includes('/api/service/')) return
      const body = await response.json().catch(() => null)
      console.error('[service failure]', response.url(), response.status(), body?.error || '')
    })
    const returnToWelcome = async () => {
      const canvasId = await page.getByTestId('canvas-selector').inputValue()
      assert.ok(canvasId, 'Expected a persisted canvas ID before resetting the workspace')
      // A debounced canvas.save can still be in flight; deleting straight away lets it
      // recreate the board. Let pending writes settle, then delete until it stays gone.
      for (let attempt = 0; attempt < 4; attempt += 1) {
        await page.waitForTimeout(600)
        const result = await page.request.post(`${baseUrl}/api/service/canvas.delete`, { data: { canvasId } })
        assert.ok(result.ok(), 'Deleting the isolated test canvas must succeed')
        assert.equal((await result.json()).output.deleted, true)
        const probe = await page.request.post(`${baseUrl}/api/service/canvas.list`, { data: {} })
        const remaining = (await probe.json()).output.canvases.map((c) => c.canvasId)
        if (!remaining.includes(canvasId)) break
        assert.ok(attempt < 3, `Canvas ${canvasId} was recreated by a pending save and never stayed deleted`)
      }
      await page.reload()
      await page.getByTestId('canvas-empty-state').waitFor({ state: 'visible' })
    }

    await returnToWelcome()
    const chooserReady = page.waitForEvent('filechooser')
    await page.getByTestId('canvas-welcome-import-local').click()
    const chooser = await chooserReady
    assert.equal(chooser.isMultiple(), true)
    await chooser.setFiles([
      { name: 'latte-minimal-wood-cookie.png', mimeType: 'image/png', buffer: sampleImgDiskBytes },
      { name: 'canvas-verification.md', mimeType: 'text/markdown', buffer: Buffer.from('Local import verification note') },
    ])
    await page.locator('[data-node-kind="note"]').getByText('Local import verification note').waitFor({ state: 'visible' })
    await page.waitForFunction(() => {
      const image = document.querySelector('[data-node-kind="image"] img.cs-artboard__img')
      return image?.complete && image.naturalWidth > 0
    })

    await returnToWelcome()
    const creationReady = page.waitForResponse((response) => response.url().endsWith('/api/service/canvas.create'))
    await page.getByTestId('canvas-welcome-new').click()
    const creationResponse = await creationReady
    assert.ok(creationResponse.ok(), 'Creating a blank canvas must succeed')
    const createdCanvas = (await creationResponse.json()).output.canvas
    assert.deepEqual(createdCanvas.items, [])
    await page.getByTestId('canvas-top-islands').waitFor({ state: 'visible' })
    await page.locator('.react-flow__pane').waitFor({ state: 'visible' })
    assert.equal(await page.locator('.react-flow__node').count(), 0)

    assert.deepEqual(pageErrors, [], `Page errors: ${pageErrors.join('; ')}`)
    assert.deepEqual(consoleErrors, [], `Console errors: ${consoleErrors.join('; ')}`)
    console.log('[3/3] Six V2 UI scenarios, local multi-file import and blank canvas creation PASSED. Screenshots:', OUT_DIR)
  } finally {
    if (browser) await browser.close().catch(() => {})
    if (server) server.close()
    if (host) await host.dispose().catch(() => {})
    await rm(wsDir, { recursive: true, force: true }).catch(() => {})
  }
}

await main()
