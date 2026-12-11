import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'
import { checkToolchain } from '../../tools/toolchain/check.mjs'

checkToolchain()

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
const ECOM_DIR = resolve(SCRIPT_DIR, '..')
const REPO_ROOT = resolve(ECOM_DIR, '..')
const DRAFTS_DIR = join(ECOM_DIR, 'drafts')
const OUT_DIR = join(ECOM_DIR, 'samples/live-workbench-verification')
const SHOTS_DIR = join(OUT_DIR, 'screenshots')
const FRAMES_DIR = join(OUT_DIR, '_frames')
const LIVE_URL = process.env.AGNES_LIVE_URL || 'http://127.0.0.1:4177'
const MAX_TOTAL_MEDIA_BYTES = 20 * 1024 * 1024

const TARGET_DRAFTS = ['real-s1-peakstride', 'real-s3-audit-b0g357', 'real-s4-boundary']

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

function runCommand(cmd, args, cwd) {
  return new Promise((resolvePromise, reject) => {
    execFile(cmd, args, { cwd, encoding: 'utf8' }, (error, stdout, stderr) => {
      if (error) {
        reject(new Error(`${cmd} ${args.join(' ')} failed (${error.code}): ${stderr || stdout}`))
        return
      }
      resolvePromise({ stdout, stderr })
    })
  })
}

async function listMediaFilesRecursive(dir) {
  const results = []
  const entries = await readdir(dir, { withFileTypes: true })
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      results.push(...(await listMediaFilesRecursive(full)))
    } else if (/\.(png|gif)$/i.test(entry.name)) {
      const st = await stat(full)
      results.push({
        path: relative(REPO_ROOT, full).replace(/\\/g, '/'),
        bytes: st.size,
      })
    }
  }
  return results
}

async function createFrameRecorder(page, flowId, outputGifName) {
  const flowDir = join(FRAMES_DIR, flowId)
  await mkdir(flowDir, { recursive: true })
  const frames = []
  let idx = 0

  async function capture(caption, durationMs = 1100) {
    idx += 1
    const filePath = join(flowDir, `frame-${String(idx).padStart(3, '0')}.png`)
    await page.screenshot({ path: filePath, fullPage: false })
    frames.push({ path: filePath, caption, durationMs })
    return filePath
  }

  return {
    flowId,
    output: join(OUT_DIR, outputGifName),
    maxWidth: 1080,
    capture,
    toManifestEntry() {
      return { output: join(OUT_DIR, outputGifName), maxWidth: 1080, frames }
    },
  }
}

async function ensureRightWorkbenchTab(page, tabTestId, tabTimeout = 30000) {
  const toggle = page.locator('[data-testid="workbench-right-toggle"]').first()
  await toggle.waitFor({ state: 'visible', timeout: 30000 })
  for (let i = 0; i < 2; i += 1) {
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') {
      await toggle.click()
      await page.waitForTimeout(350)
    }
  }
  const tab = page.getByTestId(tabTestId).first()
  await tab.waitFor({ state: 'visible', timeout: tabTimeout })
  if ((await tab.getAttribute('aria-selected')) !== 'true') {
    await tab.click()
    await page.waitForTimeout(350)
  }
  return tab
}

async function selectDraftInWorkbench(page, draftId) {
  const diskDraft = await readRealDraft(draftId)
  const select = page.getByTestId('listing-draft-select')
  await select.waitFor({ state: 'visible', timeout: 20000 })
  if ((await select.locator(`option[value="${draftId}"]`).count()) === 0) {
    const refreshBtn = page.getByTestId('listing-refresh-btn')
    if (await refreshBtn.isVisible().catch(() => false)) {
      await refreshBtn.click()
      await page.waitForTimeout(800)
    }
  }
  let synced = false
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const waitRead = page
      .waitForResponse(
        (res) =>
          res.url().includes('/api/client-modules/service') &&
          res.status() === 200 &&
          (res.request().postData() || '').includes(`"draftId":"${draftId}"`),
        { timeout: 10000 },
      )
      .catch(() => null)
    const curVal = await select.inputValue().catch(() => '')
    if (curVal === draftId) {
      const refreshBtn = page.getByTestId('listing-refresh-btn')
      if (await refreshBtn.isVisible().catch(() => false)) {
        await refreshBtn.click()
      }
    } else {
      await select.selectOption(draftId)
    }
    await waitRead
    synced = await page
      .waitForFunction(
        ({ rev, brand }) => {
          const revEl = document.querySelector('[data-testid="listing-rev-badge"]')
          const rootEl = document.querySelector('[data-testid="listing-workbench-root"]')
          const revOk = Boolean(revEl?.textContent?.includes(String(rev)))
          const brandOk = !brand || Boolean(rootEl?.textContent?.includes(brand))
          return revOk && brandOk
        },
        { rev: diskDraft.revision, brand: diskDraft.brand ?? '' },
        { timeout: 10000 },
      )
      .then(() => true)
      .catch(() => false)
    if (synced) {
      await page.waitForTimeout(300)
      return
    }
    const refreshBtn = page.getByTestId('listing-refresh-btn')
    if (await refreshBtn.isVisible().catch(() => false)) {
      await refreshBtn.click()
      await page.waitForTimeout(500)
    }
  }
  assert.ok(synced, `selectDraftInWorkbench(${draftId}) failed to sync rev=${diskDraft.revision}`)
}

async function readRealDraft(draftId) {
  const raw = await readFile(join(DRAFTS_DIR, draftId, 'draft.json'), 'utf8')
  return JSON.parse(raw)
}

async function stopSessionRunIfActive(page) {
  const stopBtn = page
    .locator(
      'button[aria-label*="停止"], button[aria-label*="Stop"], button[title*="停止"], button[title*="Stop"]',
    )
    .first()
  if (await stopBtn.isVisible().catch(() => false)) {
    await stopBtn.click().catch(() => {})
    await page.waitForTimeout(400)
  }
}

async function main() {
  const backupRoot = await mkdtemp(join(tmpdir(), 'agnes-live-draft-bak-'))
  for (const draftId of TARGET_DRAFTS) {
    await cp(join(DRAFTS_DIR, draftId), join(backupRoot, draftId), { recursive: true })
  }

  await rm(OUT_DIR, { recursive: true, force: true })
  await mkdir(SHOTS_DIR, { recursive: true })
  await mkdir(FRAMES_DIR, { recursive: true })

  const browserExecutable = await resolveBrowserExecutable()
  const browser = await chromium.launch({
    executablePath: browserExecutable,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--no-proxy-server'],
  })
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    locale: 'zh-CN',
  })

  const consoleErrors = []
  const pageErrors = []
  const clientServiceCalls = []
  let activeSessionCallStartIndex = 0
  const screenshots = []
  const assertions = []

  const recordAssert = (name, ok, detail = '') => {
    assert.ok(ok, `${name}: ${detail}`)
    assertions.push({ name, status: 'passed', detail })
  }

  let handoffMode = 'L2_design_view_switched'
  let liveSessionUrl = ''

  try {
    await context.addInitScript(() => {
      try {
        window.localStorage.setItem('agnes-locale', 'zh-CN')
      } catch {}
    })

    const page = await context.newPage()
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text())
      }
    })
    page.on('pageerror', (err) => {
      pageErrors.push(err.message || String(err))
    })
    page.on('response', (res) => {
      const url = res.url()
      if (url.includes('/api/client-modules/')) {
        clientServiceCalls.push({
          url: url.replace(LIVE_URL, ''),
          status: res.status(),
        })
      }
    })

    await page.goto(LIVE_URL, { waitUntil: 'domcontentloaded', timeout: 30000 })
    const initialBootOk = await page
      .waitForSelector('[data-testid="workbench-right-toggle"]', {
        state: 'visible',
        timeout: 45000,
      })
      .then(() => true)
      .catch(() => false)
    if (!initialBootOk) {
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 })
      await page.waitForSelector('[data-testid="workbench-right-toggle"]', {
        state: 'visible',
        timeout: 60000,
      })
    }
    await page.waitForTimeout(3500)

    const hasListingPanel = () =>
      page
        .evaluate(async () => {
          const wc = await import('@agnes/web-client')
          return (wc.workbenchPanels?.entries?.()?.map?.((x) => x.id) ?? []).includes(
            'ecom.listing-workbench',
          )
        })
        .catch(() => false)

    if (!(await hasListingPanel())) {
      await page
        .waitForFunction(() => /[?&]session=[^&]+/.test(window.location.search), null, { timeout: 3000 })
        .catch(() => {})
      await page.evaluate(() => {
        const cur = window.location.href
        window.history.pushState(null, '', '/?new=1')
        window.dispatchEvent(new PopStateEvent('popstate'))
        setTimeout(() => {
          window.history.pushState(null, '', cur)
          window.dispatchEvent(new PopStateEvent('popstate'))
        }, 300)
      })
      for (let pollIdx = 0; pollIdx < 10; pollIdx += 1) {
        await page.waitForTimeout(2000)
        if (await hasListingPanel()) break
      }
    }

    activeSessionCallStartIndex = clientServiceCalls.length
    await ensureRightWorkbenchTab(page, 'workbench-tab-ecom.listing-workbench', 15000)

    // Wait up to 15s for the active session to load real drafts; if the landing
    // session is pinned to pre-0.2.0 (503 CAPABILITY_DENIED), create a fresh 0.2.0 session.
    const defaultLoaded = await page
      .getByTestId('listing-draft-select')
      .waitFor({ state: 'visible', timeout: 15000 })
      .then(() => true)
      .catch(() => false)

    const initialShot = join(SHOTS_DIR, '00-live-home-boot.png')
    await page.screenshot({ path: initialShot })
    screenshots.push(relative(REPO_ROOT, initialShot).replace(/\\/g, '/'))

    if (!defaultLoaded) {
      await page.getByText('新对话').first().click()
      await page.waitForFunction(() => window.location.search.includes('new=1'), null, { timeout: 10000 })
      await page.waitForTimeout(400)
      const composer = page.locator('textarea:visible').first()
      await composer.waitFor({ state: 'visible', timeout: 10000 })
      await composer.click()
      await composer.fill('请简短回复「商品工作台实测会话已就绪」，不要修改任何工作区文件。')
      await composer.press('Enter')
      await page.waitForTimeout(400)
      if (page.url().includes('new=1')) {
        const sendBtn = page
          .locator('button[aria-label*="发送"], button[aria-label*="Send"], button[type="submit"]:visible')
          .last()
        if (await sendBtn.isVisible().catch(() => false)) {
          await sendBtn.click()
        }
      }
      await page.waitForFunction(
        () => /[?&]session=[^&]+/.test(window.location.search) && !window.location.search.includes('new=1'),
        null,
        { timeout: 25000 },
      )
      activeSessionCallStartIndex = clientServiceCalls.length
      await page.waitForTimeout(1500)
      await stopSessionRunIfActive(page)
    await page.waitForTimeout(800)
    }

    liveSessionUrl = page.url()
    await ensureRightWorkbenchTab(page, 'workbench-tab-ecom.listing-workbench')
    await page.getByTestId('listing-workbench-root').waitFor({ state: 'visible', timeout: 25000 })
    await page.getByTestId('listing-draft-select').waitFor({ state: 'visible', timeout: 25000 })

    const loadedDraftOptions = await page
      .getByTestId('listing-draft-select')
      .locator('option')
      .evaluateAll((opts) => opts.map((o) => o.getAttribute('value')))
    recordAssert(
      'Session.realWorkspaceDraftsLoaded',
      TARGET_DRAFTS.every((id) => loadedDraftOptions.includes(id)),
      `options=${loadedDraftOptions.join(', ')}`,
    )

    // =========================================================================
    // FLOW 1: Real draft real-s3-audit-b0g357 inline Title edit + save to disk
    // =========================================================================
    const flow1 = await createFrameRecorder(page, 'flow1', 'live-flow1-real-data-edit.gif')
    await selectDraftInWorkbench(page, 'real-s3-audit-b0g357')

    const originalS3 = await readRealDraft('real-s3-audit-b0g357')
    const titleInput = page.getByTestId('input-title')
    await titleInput.waitFor({ state: 'visible', timeout: 15000 })
    await page.waitForFunction(
      (expectedRev) => {
        const el = document.querySelector('[data-testid="listing-rev-badge"]')
        return el && el.textContent && el.textContent.includes(String(expectedRev))
      },
      originalS3.revision,
      { timeout: 10000 },
    )
    const revBeforeText = await page.getByTestId('listing-rev-badge').innerText()
    const liveTitle = await titleInput.inputValue()
    recordAssert(
      'Flow1.realDraftLoaded',
      liveTitle === originalS3.title && revBeforeText.includes(String(originalS3.revision)),
      `rev=${revBeforeText}, titleLen=${liveTitle.length}`,
    )

    const s1 = join(SHOTS_DIR, '01-live-real-session-and-workbench.png')
    await page.screenshot({ path: s1 })
    screenshots.push(relative(REPO_ROOT, s1).replace(/\\/g, '/'))
    await flow1.capture('Flow 1.1: Live session + real-s3-audit-b0g357 loaded', 1300)

    const editedTitle = `${originalS3.title.replace(/ Adventure$/, '')} Compact`
    await titleInput.fill(editedTitle)
    await page.waitForTimeout(250)
    await flow1.capture('Flow 1.2: Inline Title edit + live char counter & Save bar', 1100)

    const saveBtn = page.getByTestId('listing-save-btn')
    await saveBtn.waitFor({ state: 'visible', timeout: 5000 })
    await saveBtn.click()
    await page.waitForFunction(
      (expectedRev) => {
        const el = document.querySelector('[data-testid="listing-rev-badge"]')
        return el && el.textContent && el.textContent.includes(String(expectedRev))
      },
      originalS3.revision + 1,
      { timeout: 12000 },
    )
    await page.waitForTimeout(300)

    const afterS3 = await readRealDraft('real-s3-audit-b0g357')
    const lastRevEntry = afterS3.revisionHistory[afterS3.revisionHistory.length - 1]
    recordAssert(
      'Flow1.diskPersistence',
      afterS3.revision === originalS3.revision + 1 &&
        afterS3.title === editedTitle &&
        lastRevEntry?.mode === 'user_edit',
      `disk revision=${afterS3.revision}, mode=${lastRevEntry?.mode}`,
    )

    const s2 = join(SHOTS_DIR, '02-live-inline-edit-saved.png')
    await page.screenshot({ path: s2 })
    screenshots.push(relative(REPO_ROOT, s2).replace(/\\/g, '/'))
    await flow1.capture('Flow 1.3: Saved rev 3 (user_edit) to real draft.json', 1300)

    // =========================================================================
    // FLOW 2: Real draft real-s4-boundary compliance blockers + locked Agent directive
    // =========================================================================
    const flow2 = await createFrameRecorder(page, 'flow2', 'live-flow2-compliance-and-directive.gif')
    await selectDraftInWorkbench(page, 'real-s4-boundary')

    const statusPillText = await page.getByTestId('listing-status-pill').innerText()
    const realS4 = await readRealDraft('real-s4-boundary')
    recordAssert(
      'Flow2.realBoundaryBlockers',
      statusPillText.includes(String(realS4.blockingCount)) || /阻塞|block/i.test(statusPillText),
      `statusPill=${statusPillText}, diskBlocking=${realS4.blockingCount}`,
    )

    const s3 = join(SHOTS_DIR, '03-live-compliance-blockers.png')
    await page.screenshot({ path: s3 })
    screenshots.push(relative(REPO_ROOT, s3).replace(/\\/g, '/'))
    await flow2.capture('Flow 2.1: real-s4-boundary real compliance blockers', 1300)

    const askTitleBtn = page.getByTestId('ask-agent-title')
    await askTitleBtn.scrollIntoViewIfNeeded()
    await askTitleBtn.click()
    await page.getByTestId('agent-directive-popover').waitFor({ state: 'visible', timeout: 5000 })
    const anchorText = await page.getByTestId('agent-locked-anchor').innerText()
    recordAssert(
      'Flow2.lockedAnchor',
      anchorText.includes('real-s4-boundary') && anchorText.includes('title'),
      `anchor=${anchorText}`,
    )

    const directiveInput = page.getByTestId('agent-directive-input')
    const directiveNote =
      '仅针对当前标题去除 Best #1 / Free Shipping / 100% Guaranteed!! 并控制在180字符内，请先给出一句建议方案，暂不写文件'
    await directiveInput.fill(directiveNote)
    await page.waitForTimeout(250)
    await flow2.capture('Flow 2.2: Field-locked Ask Agent popover + instruction', 1200)

    await page.getByTestId('agent-directive-send').click()
    await page.getByTestId('listing-agent-toast').waitFor({ state: 'visible', timeout: 10000 })
    await page
      .getByText('[Listing Workbench Edit Directive]', { exact: false })
      .first()
      .waitFor({ state: 'visible', timeout: 10000 })
      .catch(() => {})
    await page.waitForTimeout(800)

    const leftStreamHasDirective = await page
      .locator('body')
      .innerText()
      .then((t) => t.includes('[Listing Workbench Edit Directive]') || t.includes('Target field: "title"'))
    recordAssert(
      'Flow2.directiveSentToLiveChat',
      leftStreamHasDirective,
      'Directive anchored with Target field: "title" delivered to live Agnes session',
    )

    const s4 = join(SHOTS_DIR, '04-live-agent-directive-sent.png')
    await page.screenshot({ path: s4 })
    screenshots.push(relative(REPO_ROOT, s4).replace(/\\/g, '/'))
    await flow2.capture('Flow 2.3: Real directive rendered in live session stream', 1400)
    await stopSessionRunIfActive(page)
    await page.waitForTimeout(800)

    // =========================================================================
    // FLOW 3: Real Buyer PDP Preview (Desktop + Mobile 390px) + Revision Diff & Rollback
    // =========================================================================
    const flow3 = await createFrameRecorder(page, 'flow3', 'live-flow3-pdp-preview-and-rollback.gif')
    await ensureRightWorkbenchTab(page, 'workbench-tab-ecom.listing-workbench')
    await selectDraftInWorkbench(page, 'real-s3-audit-b0g357')

    await page.getByTestId('tab-preview').click()
    await page.getByTestId('pdp-preview-iframe').waitFor({ state: 'visible', timeout: 8000 })
    await page.waitForTimeout(300)
    await flow3.capture('Flow 3.1: Real PDP Buyer Preview (Desktop)', 1100)

    await page.getByTestId('pdp-mode-mobile').click()
    await page.waitForTimeout(300)
    const s5 = join(SHOTS_DIR, '05-live-pdp-preview-mobile.png')
    await page.screenshot({ path: s5 })
    screenshots.push(relative(REPO_ROOT, s5).replace(/\\/g, '/'))
    await flow3.capture('Flow 3.2: Real PDP Buyer Preview (Mobile 390px)', 1200)

    await page.getByTestId('tab-history').click()
    await page.getByTestId('listing-history-tab').waitFor({ state: 'visible', timeout: 5000 })
    await page.waitForTimeout(300)
    const s6 = join(SHOTS_DIR, '06-live-revision-diff.png')
    await page.screenshot({ path: s6 })
    screenshots.push(relative(REPO_ROOT, s6).replace(/\\/g, '/'))
    await flow3.capture('Flow 3.3: Real Revision Diff history (rev 3 vs rev 2)', 1200)

    const rollbackBtn = page.getByTestId(`restore-rev-${originalS3.revision + 1}-0`)
    await rollbackBtn.waitFor({ state: 'visible', timeout: 5000 })
    await rollbackBtn.scrollIntoViewIfNeeded()
    const waitRollbackEffect = page
      .waitForResponse(
        (res) => res.url().includes('/api/client-modules/effect') && res.status() === 200,
        { timeout: 20000 },
      )
      .catch(() => null)
    await rollbackBtn.click()
    await waitRollbackEffect
    await page.waitForFunction(
      (expectedRev) => {
        const el = document.querySelector('[data-testid="listing-rev-badge"]')
        return el && el.textContent && el.textContent.includes(String(expectedRev))
      },
      originalS3.revision + 2,
      { timeout: 25000 },
    )
    await page.waitForTimeout(300)

    const rolledBackS3 = await readRealDraft('real-s3-audit-b0g357')
    recordAssert(
      'Flow3.rollbackRestoredTitle',
      rolledBackS3.revision === originalS3.revision + 2 && rolledBackS3.title === originalS3.title,
      `rev=${rolledBackS3.revision}, titleRestored=${rolledBackS3.title === originalS3.title}`,
    )
    await flow3.capture('Flow 3.4: Single-field rollback restored rev 4 on disk', 1300)

    // =========================================================================
    // FLOW 4: Image Slot -> Handoff (L2 Design View or L0 Fallback) -> L1 Bind + Pixel Check
    // =========================================================================
    const flow4 = await createFrameRecorder(page, 'flow4', 'live-flow4-design-view-handoff.gif')
    await selectDraftInWorkbench(page, 'real-s1-peakstride')

    await page.getByTestId('tab-images').click()
    await page.getByTestId('image-slot-0').waitFor({ state: 'visible', timeout: 5000 })
    await page.waitForTimeout(300)
    await flow4.capture('Flow 4.1: Real S1 main image slot #1 (planned 2000x2000)', 1200)

    await page.getByTestId('handoff-visual-0').click()
    const switchedToDesignView = await page
      .waitForFunction(
        () => {
          const tab = document.getElementById('workbench-tab-design-view')
          return tab && tab.getAttribute('aria-selected') === 'true'
        },
        null,
        { timeout: 2500 },
      )
      .then(() => true)
      .catch(() => false)

    if (switchedToDesignView) {
      handoffMode = 'L2_design_view_switched'
      await page.waitForTimeout(600)
      recordAssert(
        'Flow4.designViewHandoffSwitched',
        true,
        'Live dock switched active tab to @agnes/design-view (L2)',
      )
      const s7 = join(SHOTS_DIR, '07-live-handoff-design-view.png')
      await page.screenshot({ path: s7 })
      screenshots.push(relative(REPO_ROOT, s7).replace(/\\/g, '/'))
      await flow4.capture('Flow 4.2: Thin handoff opened @agnes/design-view panel', 1400)
      await ensureRightWorkbenchTab(page, 'workbench-tab-ecom.listing-workbench')
      const curSelected = await page
        .getByTestId('listing-draft-select')
        .inputValue()
        .catch(() => '')
      if (curSelected !== 'real-s1-peakstride') {
        await selectDraftInWorkbench(page, 'real-s1-peakstride')
      }
      await page.getByTestId('tab-images').click()
    } else {
      handoffMode = 'L0_graceful_fallback'
      await page.waitForTimeout(400)
      const fallbackText = await page.getByTestId('listing-workbench-root').innerText()
      const hasFallbackBanner = /视觉工作台|设计视图|Visual Workbench|visual|L0/i.test(fallbackText)
      recordAssert(
        'Flow4.l0GracefulFallback',
        hasFallbackBanner,
        'Design View unavailable in host roster; rendered non-blocking L0 fallback guide cleanly',
      )
      const s7 = join(SHOTS_DIR, '07-live-handoff-l0-fallback.png')
      await page.screenshot({ path: s7 })
      screenshots.push(relative(REPO_ROOT, s7).replace(/\\/g, '/'))
      await flow4.capture('Flow 4.2: Handoff graceful L0 fallback when Design View absent', 1400)
    }

    await page.getByTestId('manual-bind-input-0').waitFor({ state: 'visible', timeout: 5000 })
    await page.getByTestId('manual-bind-input-0').fill('ecom/fixtures/images/main-white-1200.png')
    await page.getByTestId('manual-bind-btn-0').click()

    await page.getByTestId('image-thumb-0').waitFor({ state: 'visible', timeout: 15000 })
    await page.waitForFunction(
      () => {
        const img = document.querySelector('[data-testid="image-thumb-0"]')
        return Boolean(img && img.complete && img.naturalWidth > 0)
      },
      null,
      { timeout: 8000 },
    )
    await page.waitForTimeout(400)

    const boundImgOk = await page
      .getByTestId('image-thumb-0')
      .evaluate((img) => img.complete && img.naturalWidth > 0)
    const boundS1 = await readRealDraft('real-s1-peakstride')
    recordAssert(
      'Flow4.manualBindAndPixelCheck',
      boundImgOk && boundS1.images[0]?.path === 'ecom/fixtures/images/main-white-1200.png',
      `imgLoaded=${boundImgOk}, diskPath=${boundS1.images[0]?.path}`,
    )

    const s8 = join(SHOTS_DIR, '08-live-image-bound-pixel-check.png')
    await page.screenshot({ path: s8 })
    screenshots.push(relative(REPO_ROOT, s8).replace(/\\/g, '/'))
    await flow4.capture('Flow 4.3: L1 workspace bind + instant PNG pixel check passed', 1400)

    // =========================================================================
    // Build all 4 GIFs via Pillow & verify total media budget < 20 MB
    // =========================================================================
    const manifestPath = join(FRAMES_DIR, 'manifest.json')
    await writeFile(
      manifestPath,
      JSON.stringify(
        {
          gifs: [
            flow1.toManifestEntry(),
            flow2.toManifestEntry(),
            flow3.toManifestEntry(),
            flow4.toManifestEntry(),
          ],
        },
        null,
        2,
      ),
      'utf8',
    )

    await runCommand('python', ['ecom/scripts/build-gifs.py', manifestPath], REPO_ROOT)
    await rm(FRAMES_DIR, { recursive: true, force: true })

    const mediaFiles = await listMediaFilesRecursive(OUT_DIR)
    const totalBytes = mediaFiles.reduce((acc, f) => acc + f.bytes, 0)
    recordAssert(
      'MediaBudget.under20MB',
      totalBytes > 0 && totalBytes < MAX_TOTAL_MEDIA_BYTES,
      `totalBytes=${totalBytes} (${(totalBytes / 1024 / 1024).toFixed(2)} MB) < 20.00 MB`,
    )

    const activeSessionCalls = clientServiceCalls.slice(activeSessionCallStartIndex)
    const listingServiceCalls = activeSessionCalls.filter((c) => !c.url.includes('/profile'))
    const serviceFailures = listingServiceCalls.filter((c) => c.status >= 400)
    recordAssert(
      'LiveApi.clientModuleServiceHealthy',
      serviceFailures.length === 0 && listingServiceCalls.length > 0,
      `activeSessionCalls=${listingServiceCalls.length}, failures=${serviceFailures.length}`,
    )

    recordAssert('LiveUi.noPageErrors', pageErrors.length === 0, `pageErrors=${pageErrors.length}`)

    const report = {
      executedAt: new Date().toISOString(),
      liveUrl: LIVE_URL,
      liveSessionUrl,
      handoffMode,
      nodeVersion: process.version,
      browserExecutable,
      draftsVerified: TARGET_DRAFTS,
      noteOnHistoricalSessions:
        'Pre-existing sessions ([实测1]..[实测4]) are version-pinned by Agnes daemon to @local-ecom/amazon-listing@0.1.0; live interactive verification opened a fresh 0.2.0 session in agnes-agent-workspace while reading/patching real ecom/drafts/real-s* files on disk.',
      assertions,
      clientServiceCalls,
      consoleErrors,
      pageErrors,
      mediaFiles,
      totalMediaBytes: totalBytes,
      totalMediaMB: Number((totalBytes / 1024 / 1024).toFixed(3)),
      budgetLimitMB: 20,
      screenshots,
    }
    await writeFile(join(OUT_DIR, 'report.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8')
    console.log(
      JSON.stringify(
        {
          ok: true,
          nodeVersion: process.version,
          handoffMode,
          assertionsPassed: assertions.length,
          totalMediaBytes: totalBytes,
          totalMediaMB: report.totalMediaMB,
          mediaCount: mediaFiles.length,
        },
        null,
        2,
      ),
    )
  } finally {
    await context.close().catch(() => {})
    await browser.close().catch(() => {})
    for (const draftId of TARGET_DRAFTS) {
      await rm(join(DRAFTS_DIR, draftId), { recursive: true, force: true })
      await cp(join(backupRoot, draftId), join(DRAFTS_DIR, draftId), { recursive: true })
    }
    await rm(backupRoot, { recursive: true, force: true })
  }
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
