#!/usr/bin/env node
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { cp, mkdir, readdir, readFile, symlink, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'
import { checkToolchain } from '../../../../tools/toolchain/check.mjs'

checkToolchain()

const __dirname = dirname(fileURLToPath(import.meta.url))
const PLUGIN_DIR = resolve(__dirname, '..')
const REPO_ROOT = resolve(PLUGIN_DIR, '..', '..', '..')
const OUT_DIR = join(PLUGIN_DIR, 'verification', 'real-web')
const PLUGINS_ROOT = process.env.AGH_REAL_WEB_PLUGINS_ROOT || join(REPO_ROOT, '.agh', 'plugins')

const hostExtRequire = createRequire(join(REPO_ROOT, 'packages', 'host-extensions', 'package.json'))
const { createJiti } = hostExtRequire('jiti')
const jiti = createJiti(join(REPO_ROOT, 'tools', 'e2e-web', 'package.json'), {
  moduleCache: false,
  tryNative: false,
})
const { isolatedRuntime } = await jiti.import(join(REPO_ROOT, 'tools', 'e2e-web', 'runtime.ts'))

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

async function completeOp(client, receipt, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const result = await client.packages.operation.get({
      profile: 'local-dev',
      operationId: receipt.operationId,
    })
    if (result.state === 'failed' || result.state === 'cancelled' || result.state === 'rolled-back') {
      throw new Error(`Package operation ${result.state}: ${JSON.stringify(result.error)}`)
    }
    if (result.state === 'completed') return result
    await new Promise((r) => setTimeout(r, 150))
  }
  throw new Error(`Package operation timed out: ${receipt.operationId}`)
}

async function installAndEnablePlugin(client, dir) {
  const cmd = async () => ({
    profile: 'local-dev',
    clientId: await client.clientId(),
    commandId: randomUUID(),
  })
  const source = {
    type: 'file',
    ref: `file:${resolve(dir).split(sep).join('/')}`,
  }
  const { preview } = await completeOp(
    client,
    await client.packages.inspect({ ...(await cmd()), source }),
  )
  assert.ok(preview?.capabilityHash, `Missing capabilityHash for ${dir}`)
  assert.deepEqual(preview.blockers, [], `Unexpected blockers for ${dir}: ${JSON.stringify(preview.blockers)}`)
  await completeOp(
    client,
    await client.packages.install({
      ...(await cmd()),
      source,
      expectedIntegrity: preview.integrity,
    }),
  )
  await completeOp(
    client,
    await client.packages.trust({
      ...(await cmd()),
      id: preview.id,
      expectedIntegrity: preview.integrity,
      capabilityHash: preview.capabilityHash,
    }),
  )
  await completeOp(
    client,
    await client.packages.enable({ ...(await cmd()), id: preview.id }),
  )
  return preview
}

async function main() {
  await mkdir(OUT_DIR, { recursive: true })
  const customEntry = join(REPO_ROOT, '.agnes-tmp', 'local-verify', 'agnes.mjs')
  const startEntry = process.env.AGH_WEB_TEST_ENTRY || (existsSync(customEntry) ? customEntry : undefined)
  const runtime = await isolatedRuntime('root', {
    ...(startEntry ? { startEntry } : {}),
    extraEnv: { AGNES_POWERSHELL: '5.1' },
  })
  let browser = null

  const pageErrors = []
  const consoleErrors = []
  const shots = []

  const takeShot = async (page, name) => {
    const filePath = join(OUT_DIR, name)
    await page.screenshot({ path: filePath, animations: 'disabled' })
    shots.push(filePath)
    return filePath
  }

  try {
    // Seed real workspace assets into isolated workspace
    await mkdir(join(runtime.workspace, 'ecom', 'drafts', 'real-s1-peakstride'), { recursive: true })
    await cp(
      join(REPO_ROOT, 'ecom', 'drafts', 'real-s1-peakstride'),
      join(runtime.workspace, 'ecom', 'drafts', 'real-s1-peakstride'),
      { recursive: true },
    )
    await mkdir(join(runtime.workspace, 'generated-images'), { recursive: true })
    for (const imgName of ['latte-minimal-wood-cookie.png', 'coffee-v1.png']) {
      await cp(
        join(REPO_ROOT, 'generated-images', imgName),
        join(runtime.workspace, 'generated-images', imgName),
      )
    }

    console.log('[real-web] Starting isolated agh serve...')
    await runtime.start()

    // Link sharp after runtime.start() initializes AGH_HOME (so E_HOME_VERSION does not trigger on pre-existing h/)
    const pnpmStore = join(REPO_ROOT, 'node_modules', '.pnpm')
    if (existsSync(pnpmStore)) {
      const sharpDirName = (await readdir(pnpmStore)).find((n) => n.startsWith('sharp@'))
      if (sharpDirName) {
        const sharpModules = join(pnpmStore, sharpDirName, 'node_modules')
        const targetNodeModules = join(dirname(runtime.workspace), 'h', 'node_modules')
        if (existsSync(sharpModules) && !existsSync(targetNodeModules)) {
          await symlink(sharpModules, targetNodeModules, 'junction')
        }
      }
    }
    const client = await runtime.connect('local', true)

    console.log('[real-web] Installing amazon-listing and canvas-studio into isolated AGH_HOME...')
    await installAndEnablePlugin(client, join(PLUGINS_ROOT, 'amazon-listing'))
    await installAndEnablePlugin(client, join(PLUGINS_ROOT, 'canvas-studio'))
    const appPreview = await client.request('_agnes/v1/applications.preview', {
      profile: 'local-dev',
      packageId: '@local/canvas-studio',
    })
    const appState = await client.request('_agnes/v1/applications.get', { profile: 'local-dev' })
    await client.request('_agnes/v1/applications.adopt', {
      profile: 'local-dev',
      clientId: await client.clientId(),
      commandId: randomUUID(),
      packageId: '@local/canvas-studio',
      expectedRevision: appState.revision,
      consentDigest: appPreview.consentDigest,
    })
    const pkgList = await client.packages.list({ profile: 'local-dev' })
    console.log(
      '[real-web] Packages:',
      pkgList.packages.map((p) => `${p.id}:${p.desired}/${p.actual}`).join(', '),
    )

    const executablePath = await resolveBrowserExecutable()
    browser = await chromium.launch({ executablePath, headless: true })
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })
    await context.addInitScript(() => {
      if (!localStorage.getItem('agnes-locale')) localStorage.setItem('agnes-locale', 'zh-CN')
      if (!localStorage.getItem('agnes-theme')) localStorage.setItem('agnes-theme', 'light')
    })

    const page = await context.newPage()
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
    page.on('response', (res) => {
      if (res.status() >= 400) {
        console.error('[http-error]', res.status(), res.url())
      }
    })

    console.log('[real-web] Navigating to real Agnes Web UI Canvas Studio...')
    await page.goto(`${runtime.url}/?page=canvas-studio`, { waitUntil: 'domcontentloaded', timeout: 30_000 })

    // 1. Cold start from no-session -> auto-bootstrap ready session with zero "requires a ready session" error
    try {
      await page.getByTestId('canvas-empty-state').waitFor({ state: 'visible', timeout: 45_000 })
    } catch (err) {
      await takeShot(page, '00-debug-timeout.png').catch(() => {})
      const info = await page
        .evaluate(() => ({
          url: location.href,
          homePage: document.querySelector('main')?.getAttribute('data-home-page'),
          bodyText: document.body.innerText.slice(0, 1200),
          navButtons: [...document.querySelectorAll('nav button, aside button, .sidebar button')].map((b) =>
            (b.textContent || '').trim(),
          ),
        }))
        .catch(() => null)
      console.error('[real-web] Debug timeout state:', JSON.stringify(info, null, 2))
      throw err
    }
    await page.waitForFunction(
      () => new URL(location.href).searchParams.get('session') && !document.querySelector('[data-testid="canvas-error"]'),
      undefined,
      { timeout: 30_000 },
    )

    // 2. Import real Listing draft + real product image
    await page.getByTestId('canvas-welcome-import-assets').click()
    await page.getByTestId('canvas-import-modal').waitFor({ state: 'visible', timeout: 10_000 })
    await page.getByTestId('canvas-import-draft-real-s1-peakstride').click()
    await page.locator('[data-node-kind="html"]').first().waitFor({ state: 'visible', timeout: 15_000 })

    await page.getByTestId('canvas-import-btn').click()
    await page.getByTestId('canvas-import-tab-images').click()
    await page.getByTestId('canvas-import-img-latte-minimal-wood-cookie.png').click()

    const imgNode = page.locator('[data-node-kind="image"]').first()
    await imgNode.waitFor({ state: 'visible', timeout: 15_000 })
    await page.waitForFunction(() => {
      const img = document.querySelector('[data-node-kind="image"] img.cs-artboard__img')
      return img?.complete && img.naturalWidth > 0
    }, undefined, { timeout: 25_000 })

    assert.equal(await page.locator('.react-flow__controls').count(), 0, 'Bottom-left Controls must be removed')
    await page.getByTestId('canvas-viewport-pill').waitFor({ state: 'visible' })
    await page.getByTestId('canvas-fit-all-btn').click()
    await page.waitForTimeout(450)

    const layoutCheck = await page.evaluate(() => {
      const pills = [...document.querySelectorAll('[data-testid="canvas-top-islands"] .cs-pill-island')].map((el) => {
        const r = el.getBoundingClientRect()
        return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: r.height }
      })
      const drawer = document.querySelector('[data-testid="canvas-chat-drawer"]')?.getBoundingClientRect() ?? null
      return { pills, drawer, vw: window.innerWidth }
    })
    assert.ok(layoutCheck.pills.length >= 4, `Expected >=4 top pills, got ${layoutCheck.pills.length}`)
    const firstTop = layoutCheck.pills[0].top
    for (const pill of layoutCheck.pills) {
      assert.ok(Math.abs(pill.top - firstTop) <= 6, `Top pill wrapped onto another row: ${JSON.stringify(layoutCheck)}`)
      assert.ok(pill.right <= layoutCheck.vw + 1, `Top pill overflows viewport: ${JSON.stringify(pill)}`)
    }
    if (layoutCheck.drawer) {
      const maxPillBottom = Math.max(...layoutCheck.pills.map((p) => p.bottom))
      assert.ok(
        layoutCheck.drawer.top >= maxPillBottom - 1,
        `Chat drawer overlaps top pills: drawer.top=${layoutCheck.drawer.top}, maxPillBottom=${maxPillBottom}`,
      )
    }

    await takeShot(page, '01-real-ui-canvas-light.png')

    // 3. Layers panel + toggle visibility
    await page.getByTestId('canvas-layers-btn').click()
    await page.getByTestId('canvas-layers-panel').waitFor({ state: 'visible' })
    await takeShot(page, '02-real-ui-layers-panel.png')
    const firstImgNodeId = await page.locator('.react-flow__node-image').first().getAttribute('data-id')
    assert.ok(firstImgNodeId, 'Expected first image node ID')
    await page.getByTestId(`canvas-layer-visibility-${firstImgNodeId}`).click()
    await imgNode.waitFor({ state: 'hidden', timeout: 5_000 })
    await page.getByTestId(`canvas-layer-visibility-${firstImgNodeId}`).click()
    await imgNode.waitFor({ state: 'visible', timeout: 5_000 })
    await page.getByTestId('canvas-layers-btn').click()
    await page.getByTestId('canvas-layers-panel').waitFor({ state: 'hidden' })

    // 4. LinkFox-style left chat minimize -> compact capsule, then expand
    await page.getByTestId('canvas-chat-minimize').click()
    const collapsedChat = page.getByTestId('canvas-chat-collapsed')
    await collapsedChat.waitFor({ state: 'visible', timeout: 5_000 })
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-testid="canvas-chat-collapsed"]')
      return el && el.getBoundingClientRect().height <= 56
    }, undefined, { timeout: 5_000 })
    await takeShot(page, '03-real-ui-chat-collapsed.png')
    await page.getByTestId('canvas-chat-expand').click()
    await page.getByTestId('canvas-chat-drawer').waitFor({ state: 'visible', timeout: 5_000 })

    // 5. Select image node -> Inspector
    await imgNode.click({ position: { x: 80, y: 16 } })
    await page.getByTestId('canvas-inspector').waitFor({ state: 'visible', timeout: 8_000 })
    await takeShot(page, '04-real-ui-inspector-light.png')

    // 6. 1-to-1 Canvas <-> Session binding: New Canvas creates distinct session & stays on Canvas Studio
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-testid="canvas-save-state"]')
      const txt = (el?.textContent || '').trim()
      return txt === '已保存' || txt === 'Saved'
    }, undefined, { timeout: 15_000 })
    const canvasAId = await page.getByTestId('canvas-selector').inputValue()
    const sessionAId = new URL(page.url()).searchParams.get('session')
    let canvasASavedSessionIdBeforeSwitch = null
    let canvasARawDebug = null
    try {
      const rawA = await readFile(join(runtime.workspace, '.agh', 'canvases', `${canvasAId}.json`), 'utf8')
      const parsedA = JSON.parse(rawA)
      canvasASavedSessionIdBeforeSwitch = parsedA.sessionId ?? null
      canvasARawDebug = { keys: Object.keys(parsedA), revision: parsedA.revision, title: parsedA.title, sessionId: parsedA.sessionId ?? null }
    } catch (err) {
      canvasARawDebug = { error: err?.message || String(err) }
    }
    console.log('[real-web] Canvas A initialized:', { canvasAId, sessionAId, canvasASavedSessionIdBeforeSwitch, canvasARawDebug })
    assert.ok(canvasAId && sessionAId, `Expected canvasA and sessionA, got ${canvasAId}, ${sessionAId}`)
    assert.equal(canvasASavedSessionIdBeforeSwitch, sessionAId, 'Canvas A JSON must persist sessionAId')

    await page.getByTestId('canvas-new-btn').click()
    await page.waitForFunction(
      ({ prevCanvas, prevSession }) => {
        const sel = document.querySelector('[data-testid="canvas-selector"]')
        const url = new URL(location.href)
        const curSession = url.searchParams.get('session')
        return (
          url.searchParams.get('page') === 'canvas-studio' &&
          sel &&
          sel.value &&
          sel.value !== prevCanvas &&
          curSession &&
          curSession !== prevSession
        )
      },
      { prevCanvas: canvasAId, prevSession: sessionAId },
      { timeout: 45_000 },
    )
    assert.equal(await page.getByTestId('canvas-error').count(), 0, 'New canvas must not show error')
    const canvasBId = await page.getByTestId('canvas-selector').inputValue()
    const sessionBId = new URL(page.url()).searchParams.get('session')
    console.log('[real-web] Canvas B created:', { canvasBId, sessionBId })

    // Switch back to Canvas A -> wait for board & settled session URL, then record whether original sessionAId restored
    await page.getByTestId('canvas-selector').selectOption(canvasAId)
    await page.waitForFunction(
      ({ expectedCanvas, prevSession }) => {
        const u = new URL(location.href)
        const sel = document.querySelector('[data-testid="canvas-selector"]')
        const curSession = u.searchParams.get('session')
        const hasHtml = Boolean(document.querySelector('[data-node-kind="html"]'))
        return (
          u.searchParams.get('page') === 'canvas-studio' &&
          sel?.value === expectedCanvas &&
          hasHtml &&
          Boolean(curSession) &&
          curSession !== prevSession
        )
      },
      { expectedCanvas: canvasAId, prevSession: sessionBId },
      { timeout: 45_000 },
    )
    await page.locator('[data-node-kind="html"]').first().waitFor({ state: 'visible', timeout: 15_000 })
    const sessionAfterSwitchBack = new URL(page.url()).searchParams.get('session')
    let canvasASavedSessionIdAfterSwitch = null
    try {
      const rawAAfter = await readFile(join(runtime.workspace, '.agh', 'canvases', `${canvasAId}.json`), 'utf8')
      canvasASavedSessionIdAfterSwitch = JSON.parse(rawAAfter).sessionId ?? null
    } catch {
      canvasASavedSessionIdAfterSwitch = null
    }
    const storedBindings = await page.evaluate(() => localStorage.getItem('canvas-studio:session-bindings:v1'))
    const switchBackRestoredOriginal = sessionAfterSwitchBack === sessionAId
    assert.equal(sessionAfterSwitchBack, sessionAId, 'Switching back to Canvas A must restore original sessionAId')
    assert.equal(canvasASavedSessionIdAfterSwitch, sessionAId, 'Canvas A JSON after switch must retain sessionAId')

    // 7. Jump to Full Chat -> real Conversation page must show "返回画布" button -> click returns to Canvas A
    await page.getByTestId('canvas-chat-full').click()
    const returnBtn = page.getByTestId('conversation-open-canvas-btn')
    await returnBtn.waitFor({ state: 'visible', timeout: 15_000 })
    assert.ok((await returnBtn.textContent())?.includes('返回画布'), 'Conversation header must render 返回画布')
    await takeShot(page, '05-real-ui-conversation-return-btn.png')

    await returnBtn.click()
    await page.getByTestId('canvas-top-islands').waitFor({ state: 'visible', timeout: 15_000 })
    await page.waitForFunction(
      ({ expectedCanvas, expectedSession }) => {
        const u = new URL(location.href)
        const sel = document.querySelector('[data-testid="canvas-selector"]')
        return (
          u.searchParams.get('page') === 'canvas-studio' &&
          u.searchParams.get('session') === expectedSession &&
          sel?.value === expectedCanvas
        )
      },
      { expectedCanvas: canvasAId, expectedSession: sessionAfterSwitchBack },
      { timeout: 15_000 },
    )

    // 8. Dark theme on real Agnes Web UI
    await page.evaluate(() => {
      localStorage.setItem('agnes-theme', 'dark')
      document.documentElement.classList.add('dark')
      document.documentElement.dataset.theme = 'dark'
    })
    await page.waitForFunction(() => document.documentElement.classList.contains('dark'), undefined, { timeout: 5_000 })
    await page.getByTestId('canvas-fit-all-btn').click()
    await page.waitForTimeout(450)
    await takeShot(page, '06-real-ui-canvas-dark.png')

    assert.deepEqual(pageErrors, [], `Page errors: ${pageErrors.join('; ')}`)
    const unexpectedConsoleErrors = consoleErrors.filter(
      (msg) =>
        !/favicon/i.test(msg) &&
        !/Applying inline style violates the following Content Security Policy/i.test(msg),
    )
    assert.deepEqual(unexpectedConsoleErrors, [], `Console errors: ${unexpectedConsoleErrors.join('; ')}`)

    const report = {
      at: new Date().toISOString(),
      node: process.version,
      url: runtime.url,
      canvasAId,
      sessionAId,
      canvasASavedSessionIdBeforeSwitch,
      canvasBId,
      sessionBId,
      sessionAfterSwitchBack,
      canvasASavedSessionIdAfterSwitch,
      switchBackRestoredOriginal,
      storedBindings: storedBindings ? JSON.parse(storedBindings) : null,
      shots,
      pageErrors,
      consoleErrors,
    }
    await writeFile(join(OUT_DIR, 'report.json'), JSON.stringify(report, null, 2))
    console.log('[real-web] ALL REAL-UI CHECKS PASSED:', JSON.stringify({ canvasAId, sessionAId, canvasBId, sessionBId, shots: shots.length }))
  } finally {
    if (browser) await browser.close().catch(() => {})
    await runtime.dispose().catch((err) => {
      console.error('[real-web] runtime.dispose warning:', err?.message || err)
    })
  }
}

await main()
