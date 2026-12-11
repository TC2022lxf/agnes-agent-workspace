#!/usr/bin/env node
/**
 * Canvas Studio 真实数据验收 (real-data acceptance).
 *
 * Inputs are the REAL workspace assets already in this repository:
 *   - ecom/drafts/real-s1-peakstride, real-s2-campfold, real-s3-audit-b0g357,
 *     real-s4-boundary, adv-s2-nomadpeak, adv-s3-epa-conflict
 *   - generated-images/*.png (6 real product images, 492 KiB - 1.41 MiB)
 *
 * They are copied into a throw-away workspace so the repository is never written,
 * then exercised through the plugin's own service handlers and, in the browser,
 * through the real built client bundle.
 *
 * Stage 1 — service level, real data, every draft and every image
 * Stage 2 — browser level, real data, screenshots + lossless original download
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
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
const OUT_DIR = join(PLUGIN_DIR, 'verification', 'real-data')

const REAL_DRAFTS = [
  'real-s1-peakstride',
  'real-s2-campfold',
  'real-s3-audit-b0g357',
  'real-s4-boundary',
  'adv-s2-nomadpeak',
  'adv-s3-epa-conflict',
]

async function listRealImages() {
  const entries = await readdir(join(REPO_ROOT, 'generated-images'))
  const images = []
  for (const name of entries) {
    if (!/\.(png|jpe?g|webp|gif)$/i.test(name)) continue
    const st = await stat(join(REPO_ROOT, 'generated-images', name))
    images.push({ name, bytes: st.size, path: `generated-images/${name}` })
  }
  images.sort((a, b) => b.bytes - a.bytes)
  return images
}

async function findPlaywrightCacheChrome() {
  const msRoot = process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'ms-playwright') : null
  if (!msRoot || !existsSync(msRoot)) return null
  try {
    for (const name of await readdir(msRoot)) {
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
  for (const c of candidates) if (existsSync(c)) return c
  throw new Error('NO_LOCAL_CHROMIUM_FOUND')
}

const webRequire = createRequire(join(REPO_ROOT, 'packages', 'web', 'package.json'))
const esbuild = webRequire('esbuild')
const hostExtRequire = createRequire(join(REPO_ROOT, 'packages', 'host-extensions', 'package.json'))
const hostRequire = createRequire(join(REPO_ROOT, 'packages', 'host', 'package.json'))

const { createJiti } = hostExtRequire('jiti')
const bootstrapJiti = createJiti(join(REPO_ROOT, 'packages', 'host', 'package.json'), {
  moduleCache: false,
  tryNative: false,
})
const pluginRuntimeNs = await bootstrapJiti.import(hostRequire.resolve('@agnes/plugin-runtime'))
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
const { main: canvasMain } = await jiti.import(join(PLUGIN_DIR, 'index.mjs'))

async function bundlePlatformShim(entryCode, external = []) {
  const result = await esbuild.build({
    stdin: { contents: entryCode, resolveDir: join(REPO_ROOT, 'packages', 'web'), loader: 'js' },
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

async function main() {
  await mkdir(OUT_DIR, { recursive: true })
  const report = {
    node: process.version,
    execPath: process.execPath,
    startedAt: new Date().toISOString(),
    drafts: [],
    images: [],
    checks: [],
  }
  const wsDir = await mkdtemp(join(tmpdir(), 'agnes-canvas-real-'))
  const hosts = []
  let server = null
  let browser = null

  try {
    // ---- Prepare a throw-away workspace holding COPIES of the real assets ----
    const realImages = await listRealImages()
    assert.ok(realImages.length >= 4, `Expected real generated images, found ${realImages.length}`)
    for (const draftId of REAL_DRAFTS) {
      const src = join(REPO_ROOT, 'ecom', 'drafts', draftId)
      assert.ok(existsSync(join(src, 'draft.json')), `Missing real draft ${draftId}`)
      await cp(src, join(wsDir, 'ecom', 'drafts', draftId), { recursive: true })
    }
    await cp(join(REPO_ROOT, 'generated-images'), join(wsDir, 'generated-images'), { recursive: true })
    report.drafts = REAL_DRAFTS
    report.images = realImages.map((i) => ({ name: i.name, bytes: i.bytes }))
    console.log(`real data prepared: ${REAL_DRAFTS.length} drafts, ${realImages.length} images`)

    const wsFs = createContainedWorkspaceFs(wsDir)
    const pkgJson = JSON.parse(await readFile(join(PLUGIN_DIR, 'package.json'), 'utf8'))
    const bridge = createPluginTestRegistration({
      describePackage: () => ({
        version: pkgJson.version,
        integrity: 'sha256-canvas-real-data',
        declaredCapabilities: pkgJson.agnes.plugins[0].capabilities,
      }),
    })
    const host = await createPluginTestHost(canvasMain, {
      packageDir: PLUGIN_DIR,
      registration: bridge,
      services: { skills: { register: () => () => {} } },
      context: { fs: wsFs, cwd: wsDir },
    })
    hosts.push(host)
    const sctx = {
      signal: new AbortController().signal,
      cwd: wsDir,
      session: { workspaceRoot: wsDir },
      fs: wsFs,
    }
    const call = async (name, input) => {
      const binding = bridge.serviceRegistry.binding([name])
      assert.ok(binding, `service ${name} must be registered`)
      return bridge.serviceRegistry.resolve(binding.extension, name).handler(input, sctx)
    }

    // ---- Stage 1a: canvas.list discovers every real draft + image ----
    const listed = await call('canvas.list', {})
    assert.equal(listed.assets.drafts.length, REAL_DRAFTS.length, 'canvas.list must discover every real draft')
    assert.equal(listed.assets.generatedImages.length, realImages.length, 'canvas.list must discover every real image')
    for (const draftId of REAL_DRAFTS) {
      assert.ok(listed.assets.drafts.some((d) => d.draftId === draftId), `draft ${draftId} missing`)
    }
    for (const img of realImages) {
      const found = listed.assets.generatedImages.find((g) => g.name === img.name)
      assert.ok(found, `image ${img.name} missing`)
      assert.equal(found.bytes, img.bytes, `image ${img.name} byte size must match disk`)
    }
    console.log(`[1/6] canvas.list real assets PASSED (${listed.assets.drafts.length} drafts, ${listed.assets.generatedImages.length} images)`)
    report.checks.push({ name: 'list-real-assets', status: 'passed', detail: {
      drafts: listed.assets.drafts.map((d) => `${d.draftId}(rev${d.revision},${d.imageCount}img,html=${d.hasPreviewHtml})`),
      images: listed.assets.generatedImages.map((g) => `${g.name}:${g.bytes}`),
    } })

    // ---- Stage 1b: import every real draft, verify structure per draft ----
    const draftFindings = []
    for (const draftId of REAL_DRAFTS) {
      const draftRaw = JSON.parse(await readFile(join(wsDir, 'ecom', 'drafts', draftId, 'draft.json'), 'utf8'))
      const res = await call('canvas.create', {
        canvasId: `canvas-real-${draftId}`,
        title: `Real · ${draftId}`,
        importDraftId: draftId,
      })
      const items = res.canvas.items
      const group = items.find((i) => i.kind === 'group')
      const html = items.find((i) => i.kind === 'html')
      const copy = items.find((i) => i.id === `note-copy-${draftId}`)
      const imageNodes = items.filter((i) => i.kind === 'image')
      const planned = items.filter((i) => i.id.startsWith('planned-'))
      const draftImages = Array.isArray(draftRaw.images) ? draftRaw.images : []

      assert.ok(group, `${draftId}: must create a Listing group`)
      assert.equal(group.badge, `rev ${draftRaw.revision ?? 1}`, `${draftId}: group badge must carry the real revision`)
      assert.ok(html, `${draftId}: real PDP HTML must be imported`)
      assert.ok(html.path.endsWith('amazon-preview.html'), `${draftId}: html node must point at the real preview`)
      assert.ok(res.htmlPreviews[html.path]?.includes('<'), `${draftId}: PDP HTML must hydrate inline`)
      assert.ok(copy, `${draftId}: copy note must exist`)
      assert.equal(copy.parentId, group.id, `${draftId}: copy note must live inside the group`)
      assert.equal(imageNodes.length + planned.length, Math.min(9, draftImages.length), `${draftId}: every real image slot must appear once`)
      for (const node of imageNodes) {
        assert.ok(node.path.startsWith('generated-images/') || node.path.startsWith('ecom/'), `${draftId}: unexpected image path ${node.path}`)
        const meta = res.imageMeta[node.path]
        assert.ok(meta, `${draftId}: image ${node.path} must hydrate metadata`)
        assert.ok(meta.bytes > 0 && meta.width > 0 && meta.height > 0,
          `${draftId}: image ${node.path} must report real bytes/dimensions, got ${JSON.stringify(meta)}`)
      }
      draftFindings.push({
        draftId,
        revision: draftRaw.revision ?? 1,
        items: items.length,
        html: Boolean(html),
        copy: Boolean(copy),
        withFile: imageNodes.length,
        planned: planned.length,
        imageMeta: imageNodes.map((n) => {
          const m = res.imageMeta[n.path]
          return `${n.path.split('/').pop()} ${m.width}x${m.height} ${m.bytes}B inline=${m.inline}`
        }),
      })
      console.log(
        `  ${draftId}: ${items.length} nodes (html=${Boolean(html)}, copy=${Boolean(copy)}, files=${imageNodes.length}, planned=${planned.length})`,
      )
    }
    console.log(`[2/6] canvas.create real drafts PASSED (${REAL_DRAFTS.length}/${REAL_DRAFTS.length})`)
    report.checks.push({ name: 'create-real-drafts', status: 'passed', detail: draftFindings })

    // ---- Stage 1c: import every real image as a path, assert real dims/bytes ----
    const imageFindings = []
    const canvasId = 'canvas-real-images'
    await call('canvas.create', { canvasId, title: 'Real Images' })
    const allPaths = realImages.map((i) => i.path)
    const imported = await call('canvas.import', { canvasId, paths: allPaths })
    assert.equal(imported.canvas.items.length, realImages.length, 'every real image must land as a node')
    for (const img of realImages) {
      const node = imported.canvas.items.find((i) => i.path === img.path)
      assert.ok(node, `image node missing for ${img.path}`)
      const meta = imported.imageMeta[img.path]
      assert.ok(meta, `image meta missing for ${img.path}`)
      assert.equal(meta.bytes, img.bytes, `${img.name}: bytes must match disk exactly`)
      assert.ok(meta.width > 0 && meta.height > 0, `${img.name}: dimensions must parse from real bytes`)
      const expectedInline = img.bytes <= 320 * 1024
      assert.equal(meta.inline, expectedInline, `${img.name}: inline must follow the 320 KiB inline budget`)
      imageFindings.push({
        name: img.name,
        bytes: img.bytes,
        width: meta.width,
        height: meta.height,
        inline: meta.inline,
        mime: meta.mimeType,
      })
      console.log(`  ${img.name}: ${meta.width}x${meta.height} ${img.bytes}B inline=${meta.inline} ${meta.mimeType}`)
    }
    console.log(`[3/6] canvas.import real images PASSED (${realImages.length}/${realImages.length})`)
    report.checks.push({ name: 'import-real-images', status: 'passed', detail: imageFindings })

    // ---- Stage 1d: canvas.asset chunked read of the LARGEST real image ----
    const largest = realImages[0]
    const diskBytes = await readFile(join(wsDir, largest.path))
    const chunks = []
    let offset = 0
    let firstDims = null
    let maxChunk = 0
    while (true) {
      const res = await call('canvas.asset', { path: largest.path, offset })
      if (offset === 0) firstDims = { width: res.width, height: res.height }
      const buf = Buffer.from(res.base64, 'base64')
      maxChunk = Math.max(maxChunk, buf.byteLength)
      chunks.push(buf)
      offset += res.length
      if (res.done) break
      assert.ok(chunks.length < 64, 'chunk loop must terminate')
    }
    const reassembled = Buffer.concat(chunks)
    assert.equal(reassembled.byteLength, diskBytes.byteLength, 'reassembled length must equal the real file')
    assert.ok(reassembled.equals(diskBytes), 'reassembled bytes must be identical to the real file')
    assert.ok(maxChunk <= 552960, `each chunk must stay within the capability ceiling, got ${maxChunk}`)
    const imageMeta = imageFindings.find((i) => i.name === largest.name)
    assert.deepEqual(firstDims, { width: imageMeta.width, height: imageMeta.height }, 'asset dims must match import dims')
    console.log(
      `[4/6] canvas.asset real original PASSED (${largest.name} ${imageMeta.width}x${imageMeta.height}, ${chunks.length} chunks, max ${maxChunk}B, ${reassembled.byteLength}B byte-identical)`,
    )
    report.checks.push({ name: 'asset-real-original', status: 'passed', detail: {
      file: largest.name,
      bytes: reassembled.byteLength,
      chunks: chunks.length,
      maxChunkBytes: maxChunk,
      dims: firstDims,
      byteIdentical: true,
    } })

    // ---- Stage 1e: revision conflict + delete on real canvas ----
    const current = await call('canvas.read', { canvasId })
    let conflict = null
    try {
      await call('canvas.save', { canvasId, expectedRevision: current.canvas.revision - 1 > 0 ? current.canvas.revision - 1 : 1, items: [] })
    } catch (err) {
      conflict = String(err?.message || err)
    }
    if (current.canvas.revision > 1) {
      assert.ok(conflict?.includes('REVISION_CONFLICT'), `expected REVISION_CONFLICT, got ${conflict}`)
    }
    const saved = await call('canvas.save', {
      canvasId,
      expectedRevision: current.canvas.revision,
      title: 'Real Images (edited)',
      items: current.canvas.items,
    })
    assert.equal(saved.canvas.revision, current.canvas.revision + 1, 'matching revision must be accepted')
    const deleted = await call('canvas.delete', { canvasId })
    assert.equal(deleted.deleted, true)
    await assert.rejects(() => call('canvas.read', { canvasId }), /ENOENT|no such file|PATH_OUTSIDE/, 'deleted canvas must be gone')
    console.log(`[5/6] revision guard + delete PASSED (${conflict ? conflict.split('\n')[0] : 'rev1 baseline'})`)
    report.checks.push({ name: 'revision-and-delete', status: 'passed', detail: { conflict, deleted: true } })

    // ---- Stage 2: browser pass with the real draft and real images ----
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
    const webClientShim = `export const homeNavigation = { close() { window.__canvasNavClosed = true; } };`

    const tokensCss = await readFile(join(REPO_ROOT, 'packages', 'web', 'public', 'styles', '01-tokens.css'), 'utf8')
    const clientJs = await readFile(join(PLUGIN_DIR, 'client', 'client.js'), 'utf8')
    const clientCss = await readFile(join(PLUGIN_DIR, 'client', 'styles.css'), 'utf8')

    let timelineState = { sessionId: 'real-data-session', upto: 0, generation: 1, opState: { running: false }, nodes: [], turns: [] }
    const dispatchedPrompts = []

    const htmlShell = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>Canvas Studio — Real Data Acceptance</title>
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
    const projListeners = new Set();

    const ctx = {
      locale: {
        register(_ns, catalog) {
          Object.assign(localeMap, catalog['zh-CN'] || catalog.en || {});
          return () => {};
        },
        t(key) { return localeMap[key] ?? key; }
      },
      agnes: {
        services: {
          async call(name, payload) {
            const res = await fetch('/api/service/' + encodeURIComponent(name), {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(payload ?? {})
            });
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || 'Service error');
            return json.output;
          },
          async effect(name, payload) { return this.call(name, payload); }
        }
      },
      session: {
        readiness: { getSnapshot: () => ({ status: 'ready', epoch: 1, sessionId: 'real-data-session' }), subscribe: () => () => {} },
        projection: {
          async read(name = 'session.ui') {
            const value = await (await fetch('/api/timeline')).json();
            return { status: 'available', name, asOfSeq: value.upto || 0, stateVersion: 1, value };
          },
          subscribe(fn) { projListeners.add(fn); return () => projListeners.delete(fn); }
        },
        commands: {
          async prompt(blocks) {
            const res = await fetch('/api/prompt', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ blocks })
            });
            if (!res.ok) throw new Error('Prompt failed');
            for (const fn of projListeners) fn();
          }
        }
      },
      homeEntries: { register(entry) { homeMap.set(entry.id, entry); return () => homeMap.delete(entry.id); } },
      effect() {}
    };

    apply(ctx, { publicConfig: {} });
    const canvasEntry = homeMap.get('canvas-studio');

    function Shell() {
      const PageComp = canvasEntry?.component;
      return React.createElement('div', { className: 'shell' },
        React.createElement('aside', { className: 'sidebar', 'data-testid': 'host-sidebar' },
          React.createElement('div', { className: 'brand' }, 'Agnes 创意工作台'),
          React.createElement('button', { type: 'button', className: 'nav-item' }, '插件'),
          React.createElement('button', { type: 'button', className: 'nav-item' }, '智能体'),
          React.createElement('button', { type: 'button', className: 'nav-item' }, '✦ Superagent'),
          React.createElement('button', {
            type: 'button',
            className: 'nav-item is-active',
            'data-testid': 'home-entry-canvas-studio'
          }, '❖ ' + ctx.locale.t(canvasEntry.titleKey))
        ),
        React.createElement('main', { className: 'main' },
          PageComp ? React.createElement(PageComp) : null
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
        const send = (status, type, body) => {
          res.writeHead(status, { 'Content-Type': type })
          res.end(body)
        }
        if (url.pathname === '/') {
          res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Content-Security-Policy': "img-src 'self' blob: data:; connect-src 'self'; frame-src 'self' data:",
          })
          res.end(htmlShell)
          return
        }
        if (url.pathname === '/favicon.ico') {
          res.writeHead(204)
          res.end()
          return
        }
        if (url.pathname === '/tokens.css') return send(200, 'text/css; charset=utf-8', tokensCss)
        if (url.pathname === '/plugin/styles.css') return send(200, 'text/css; charset=utf-8', clientCss)
        if (url.pathname === '/plugin/client.js') return send(200, 'application/javascript; charset=utf-8', clientJs)
        if (url.pathname === '/vendor/bundle.js') return send(200, 'application/javascript; charset=utf-8', vendorEsm)
        if (url.pathname === '/vendor/react.js') return send(200, 'application/javascript; charset=utf-8', reactEsm)
        if (url.pathname === '/vendor/react-jsx-runtime.js') return send(200, 'application/javascript; charset=utf-8', reactJsxEsm)
        if (url.pathname === '/vendor/react-dom.js') return send(200, 'application/javascript; charset=utf-8', reactDomEsm)
        if (url.pathname === '/vendor/react-dom-client.js') return send(200, 'application/javascript; charset=utf-8', reactDomClientEsm)
        if (url.pathname === '/vendor/web-client.js') return send(200, 'application/javascript; charset=utf-8', webClientShim)
        if (url.pathname === '/api/timeline') return send(200, 'application/json', JSON.stringify(timelineState))
        if (url.pathname.startsWith('/api/service/') && req.method === 'POST') {
          const svcName = decodeURIComponent(url.pathname.slice('/api/service/'.length))
          const chunksIn = []
          for await (const c of req) chunksIn.push(c)
          const input = JSON.parse(Buffer.concat(chunksIn).toString('utf8') || '{}')
          const binding = bridge.serviceRegistry.binding([svcName])
          if (!binding) return send(404, 'application/json', JSON.stringify({ error: `Unknown service: ${svcName}` }))
          const output = await bridge.serviceRegistry
            .resolve(binding.extension, svcName)
            .handler(input, sctx)
          return send(200, 'application/json', JSON.stringify({ output }))
        }
        if (url.pathname === '/api/prompt' && req.method === 'POST') {
          const chunksIn = []
          for await (const c of req) chunksIn.push(c)
          const body = JSON.parse(Buffer.concat(chunksIn).toString('utf8') || '{}')
          dispatchedPrompts.push(body.blocks)
          const userText = body.blocks?.[0]?.text || ''
          const shortInstruction = userText.split('User instruction: ')[1]?.split('\n\n')[0] || userText
          timelineState = {
            ...timelineState,
            upto: timelineState.upto + 3,
            nodes: [
              ...timelineState.nodes,
              { kind: 'user', id: `u-${Date.now()}`, seq: timelineState.upto + 1, content: [{ type: 'text', text: shortInstruction }] },
              { kind: 'tool', id: `t-${Date.now()}`, seq: timelineState.upto + 2, toolUseId: 'tu-real', name: 'canvas_import_workspace', presentation: { title: 'canvas_import_workspace · 真实资产' } },
              { kind: 'assistant', id: `a-${Date.now()}`, seq: timelineState.upto + 3, text: '已读取画布选区与真实 PeakStride 资产。' },
            ],
          }
          return send(200, 'application/json', JSON.stringify({ ok: true }))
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

    // fresh canvas list for the browser stage: the service stage left six real
    // draft boards behind, so clear them to start the UI from the welcome screen.
    await rm(join(wsDir, '.agh', 'canvases'), { recursive: true, force: true })
    const remainingCanvases = await call('canvas.list', {})
    assert.deepEqual(remainingCanvases.canvases, [], 'workspace must be empty before the browser stage')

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
    await page.locator('[data-testid="canvas-empty-state"]').waitFor({ state: 'visible' })

    // Real draft import from the Assets modal
    await page.locator('[data-testid="canvas-welcome-import-assets"]').click()
    await page.locator('[data-testid="canvas-import-modal"]').waitFor({ state: 'visible' })
    const draftOptions = await page.locator('[data-testid^="canvas-import-draft-"]').evaluateAll((els) =>
      els.map((e) => e.dataset.testid.replace('canvas-import-draft-', '')),
    )
    for (const draftId of REAL_DRAFTS) {
      assert.ok(draftOptions.includes(draftId), `asset modal must offer real draft ${draftId}`)
    }
    await page.locator('[data-testid="canvas-import-draft-real-s1-peakstride"]').click()
    await page.locator('[data-node-kind="html"]').first().waitFor({ state: 'visible', timeout: 15000 })
    const pdpFrame = page.locator('[data-node-kind="html"] iframe').first()
    assert.equal(await pdpFrame.getAttribute('sandbox'), 'allow-same-origin')
    await page.waitForFunction(() => document.querySelectorAll('[data-node-kind="group"]').length > 0)
    await page.locator('[data-testid="canvas-more-btn"]').click()
    await page.locator('[data-testid="canvas-fit-btn"]').click()
    await page.waitForTimeout(600)
    await page.screenshot({ path: join(OUT_DIR, '01-real-listing-draft.png') })
    report.checks.push({ name: 'browser-real-draft-import', status: 'passed', detail: { draftOptions } })

    // Real images: import the two largest real PNGs through the Images tab
    const browserImages = realImages.slice(0, 3)
    for (const img of browserImages) {
      await page.locator('[data-testid="canvas-import-btn"]').click()
      await page.locator('[data-testid="canvas-import-tab-images"]').click()
      const option = page.locator(`[data-testid="canvas-import-img-${img.name}"]`)
      await option.waitFor({ state: 'visible', timeout: 10000 })
      await option.click()
      await page.waitForFunction(
        (name) => {
          const nodes = [...document.querySelectorAll('[data-node-kind="image"] img.cs-artboard__img')]
          const hit = nodes.find((i) => (i.alt || '').includes(name) || (i.closest('[data-node-kind="image"]')?.textContent || '').includes(name))
          return hit ? hit.complete && hit.naturalWidth > 0 : false
        },
        img.name,
        { timeout: 60000 },
      )
    }
    const thumbs = await page.locator('[data-node-kind="image"] img.cs-artboard__img').evaluateAll((imgs) =>
      imgs.map((i) => ({ w: i.naturalWidth, h: i.naturalHeight, blob: i.src.startsWith('blob:') })),
    )
    assert.ok(thumbs.length >= browserImages.length, `expected >= ${browserImages.length} image nodes, got ${thumbs.length}`)
    for (const t of thumbs) {
      assert.ok(t.blob, 'thumbnails must render from a host-compatible blob URL')
      assert.ok(Math.max(t.w, t.h) <= 720, `thumbnail must be <= 720px, got ${t.w}x${t.h}`)
    }
    await page.locator('[data-testid="canvas-more-btn"]').click()
    await page.locator('[data-testid="canvas-fit-btn"]').click()
    await page.waitForTimeout(600)
    await page.screenshot({ path: join(OUT_DIR, '02-real-images-on-canvas.png') })
    report.checks.push({ name: 'browser-real-image-thumbnails', status: 'passed', detail: { thumbs } })

    // Inspector + live chat on a real image
    const firstImage = page.locator('[data-node-kind="image"]').first()
    await firstImage.click({ position: { x: 80, y: 16 } })
    await page.locator('[data-testid="canvas-inspector"]').waitFor({ state: 'visible', timeout: 8000 })
    const viewOriginal = page.getByTestId('canvas-inspector-view-original')
    await viewOriginal.waitFor({ state: 'visible', timeout: 8000 })
    await page.waitForTimeout(500)
    // Immersive
    await page.locator('[data-testid="canvas-immersive-toggle"]').click()
    await page.waitForTimeout(400)
    const box = await page.locator('[data-testid="canvas-studio-page"]').boundingBox()
    assert.equal(Math.round(box.width), 1440, `immersive width ${box.width}`)
    assert.equal(Math.round(box.height), 900, `immersive height ${box.height}`)
    await page.screenshot({ path: join(OUT_DIR, '03-real-immersive-inspector.png') })

    // Lossless original + byte-identical download
    const targetThumb = await page.locator('[data-node-kind="image"] img.cs-artboard__img').first().evaluate((i) => ({
      w: i.naturalWidth,
      h: i.naturalHeight,
    }))
    await viewOriginal.click()
    await page.locator('[data-testid="canvas-lightbox"]').waitFor({ state: 'visible', timeout: 15000 })
    await page.waitForFunction(
      (thumbMax) => {
        const img = document.querySelector('.cs-lightbox-img')
        return Boolean(img && img.src.startsWith('blob:') && img.complete && Math.max(img.naturalWidth, img.naturalHeight) > thumbMax)
      },
      Math.max(targetThumb.w, targetThumb.h),
      { timeout: 90000 },
    )
    const originalDims = await page.locator('.cs-lightbox-img').evaluate((i) => ({ w: i.naturalWidth, h: i.naturalHeight }))
    await page.screenshot({ path: join(OUT_DIR, '04-real-original-lightbox.png') })
    const downloadReady = page.waitForEvent('download', { timeout: 90000 })
    await page.getByTestId('canvas-lightbox-download').click()
    const download = await downloadReady
    const downloadedName = download.suggestedFilename()
    const downloadedBytes = await readFile(await download.path())
    const onDisk = await readFile(join(wsDir, 'generated-images', downloadedName))
    assert.ok(downloadedBytes.equals(onDisk), `${downloadedName}: downloaded bytes must equal the real file on disk`)
    await page.keyboard.press('Escape')
    await page.locator('[data-testid="canvas-lightbox"]').waitFor({ state: 'hidden' })
    await page.keyboard.press('Escape')
    await page.locator('[data-testid="canvas-studio-page"].is-immersive').waitFor({ state: 'hidden' })
    report.checks.push({
      name: 'browser-real-original-lossless',
      status: 'passed',
      detail: {
        thumbnail: `${targetThumb.w}x${targetThumb.h}`,
        original: `${originalDims.w}x${originalDims.h}`,
        downloaded: downloadedName,
        bytes: downloadedBytes.byteLength,
        byteIdentical: true,
      },
    })
    console.log(
      `  original ${originalDims.w}x${originalDims.h} vs thumbnail ${targetThumb.w}x${targetThumb.h}; download ${downloadedName} ${downloadedBytes.byteLength}B byte-identical`,
    )

    // Live chat prompt carries the real selected node context
    await page.getByTestId('canvas-prompt-input').fill('基于这张真实主图生成 2 组亚马逊变体')
    await page.getByTestId('canvas-prompt-send').click()
    await page.locator('.cs-msg--assistant').first().waitFor({ state: 'visible', timeout: 15000 })
    assert.equal(dispatchedPrompts.length, 1, 'exactly one prompt must reach the session')
    assert.ok(dispatchedPrompts[0][0].text.includes('User instruction'), 'prompt must carry the canvas context block')
    await page.waitForTimeout(400)
    await page.screenshot({ path: join(OUT_DIR, '05-real-chat-and-inspector.png') })
    report.checks.push({ name: 'browser-real-live-chat', status: 'passed', detail: { prompts: dispatchedPrompts.length } })

    // Dark theme on real data
    await page.evaluate(() => document.documentElement.classList.add('dark'))
    await page.waitForTimeout(400)
    await page.screenshot({ path: join(OUT_DIR, '06-real-dark-theme.png') })

    assert.deepEqual(pageErrors, [], `Page errors: ${pageErrors.join('; ')}`)
    assert.deepEqual(consoleErrors, [], `Console errors: ${consoleErrors.join('; ')}`)
    console.log('[6/6] real-data browser acceptance PASSED (0 pageerror, 0 console.error)')
    report.checks.push({ name: 'browser-clean-console', status: 'passed', detail: { pageErrors: 0, consoleErrors: 0 } })

    report.finishedAt = new Date().toISOString()
    await writeFile(join(OUT_DIR, 'real-data-report.json'), `${JSON.stringify(report, null, 2)}\n`)
    console.log(`\nAll 6 real-data acceptance stages passed. Node ${process.version}`)
    console.log(`Screenshots: ${OUT_DIR}`)
  } catch (err) {
    report.error = String(err?.stack || err)
    await writeFile(join(OUT_DIR, 'real-data-report.json'), `${JSON.stringify(report, null, 2)}\n`).catch(() => {})
    throw err
  } finally {
    if (browser) await browser.close().catch(() => {})
    if (server) server.close()
    for (const h of hosts) await h.dispose().catch(() => {})
    await rm(wsDir, { recursive: true, force: true }).catch(() => {})
  }
}

await main()
