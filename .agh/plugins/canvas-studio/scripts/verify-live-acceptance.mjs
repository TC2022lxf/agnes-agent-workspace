#!/usr/bin/env node
/**
 * Live browser acceptance against the already-running local workbench.
 * Uses the real home (existing canvases, drafts, generated images). Does not
 * send a new model request.
 *
 *   AGH_ACCEPTANCE_URL=http://127.0.0.1:4177 node .agh/plugins/canvas-studio/scripts/verify-live-acceptance.mjs
 */
import { existsSync } from 'node:fs'
import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'

const __dirname = dirname(fileURLToPath(import.meta.url))
const OUT_DIR = join(__dirname, '..', '..', '..', '..', '.agnes-tmp', 'acceptance-live')
const BASE = process.env.AGH_ACCEPTANCE_URL || 'http://127.0.0.1:4177'

const steps = []
const shots = []
const consoleErrors = []
const pageErrors = []

async function findChrome() {
  const candidates = [
    process.env.AGH_CHROMIUM_PATH,
    chromium.executablePath(),
    process.env.LOCALAPPDATA
      ? join(process.env.LOCALAPPDATA, 'Agnes/browser/1243-win32-x64/chrome-win64/chrome.exe')
      : null,
    join('C:', 'Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    join('C:', 'Program Files (x86)', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    join('C:', 'Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  ].filter(Boolean)
  const local = process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'ms-playwright') : null
  if (local && existsSync(local)) {
    for (const name of await readdir(local)) {
      if (!name.startsWith('chromium')) continue
      for (const rel of ['chrome-win64/chrome.exe', 'chrome-win/chrome.exe']) {
        candidates.push(join(local, name, rel))
      }
    }
  }
  return candidates.find((path) => existsSync(path)) || null
}

async function shot(page, name) {
  const file = join(OUT_DIR, `${String(shots.length + 1).padStart(2, '0')}-${name}.png`)
  await page.screenshot({ path: file, animations: 'disabled' })
  shots.push({ name, file })
  return file
}

async function step(page, name, fn) {
  const started = Date.now()
  try {
    const detail = await fn()
    steps.push({ name, ok: true, ms: Date.now() - started, detail: detail ?? null })
  } catch (err) {
    steps.push({
      name,
      ok: false,
      ms: Date.now() - started,
      error: err?.message || String(err),
    })
    try {
      await shot(page, `fail-${name.replace(/[^a-z0-9-]+/gi, '-').slice(0, 40)}`)
    } catch {
      // screenshot itself can fail if the page closed
    }
  }
}

async function visible(page, selector, timeout = 8000) {
  await page.locator(selector).first().waitFor({ state: 'visible', timeout })
}

async function clickIf(page, selector, timeout = 4000) {
  const loc = page.locator(selector).first()
  await loc.waitFor({ state: 'visible', timeout })
  await loc.click()
}

async function resourceSummary(page) {
  return page.evaluate(() =>
    performance
      .getEntriesByType('resource')
      .filter((entry) => /client|canvas|listing|module/i.test(entry.name))
      .slice(0, 40)
      .map((entry) => ({
        name: entry.name.split('?')[0].slice(-140),
        type: entry.initiatorType,
        ms: Math.round(entry.duration),
        bytes: entry.transferSize || entry.encodedBodySize || 0,
      })),
  )
}

async function openCanvas(page, canvasId) {
  const card = page.locator(`[data-testid="canvas-recent-card-${canvasId}"]`)
  if (await card.count()) {
    await card.first().click()
    return 'recent-card'
  }
  const select = page.locator('[data-testid="canvas-selector"]')
  if (await select.count()) {
    await select.first().selectOption(canvasId)
    return 'selector'
  }
  const toggle = page.locator('[data-testid="canvas-recent-toggle"]')
  if (await toggle.count()) {
    await toggle.first().click()
    await page.locator(`[data-testid="canvas-recent-card-${canvasId}"]`).first().click()
    return 'recent-toggle'
  }
  throw new Error(`canvas ${canvasId} is not on screen`)
}

async function main() {
  await mkdir(OUT_DIR, { recursive: true })
  const executablePath = await findChrome()
  if (!executablePath) throw new Error('NO_LOCAL_CHROMIUM_FOUND')

  const browser = await chromium.launch({ executablePath, headless: true })
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })
  const page = await context.newPage()
  page.on('pageerror', (err) => pageErrors.push(err.message))
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text().slice(0, 300))
  })

  try {
    await step(page, 'home', async () => {
      const started = Date.now()
      await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 30000 })
      await page.waitForTimeout(1200)
      await shot(page, 'home')
      const labels = await page.locator('a,button').evaluateAll((els) =>
        els
          .map((el) => (el.innerText || el.getAttribute('aria-label') || '').trim())
          .filter(Boolean)
          .slice(0, 40),
      )
      return { msToPaint: Date.now() - started, labels }
    })

    await step(page, 'canvas-landing', async () => {
      const started = Date.now()
      await page.goto(`${BASE}/?page=canvas-studio`, { waitUntil: 'domcontentloaded', timeout: 30000 })
      await visible(page, '[data-testid="canvas-studio-page"], [data-testid="canvas-empty-state"], [data-testid="canvas-recent"]', 25000)
      await page.waitForTimeout(800)
      await shot(page, 'canvas-landing')
      const recent = await page.locator('[data-testid^="canvas-recent-card-"]').count()
      return { ms: Date.now() - started, recentCards: recent }
    })

    await step(page, 'canvas-recent-expanded', async () => {
      const toggle = page.locator('[data-testid="canvas-recent-toggle"]')
      if (await toggle.count()) await toggle.first().click()
      await page.waitForTimeout(300)
      await shot(page, 'canvas-recent-expanded')
      return { cards: await page.locator('[data-testid^="canvas-recent-card-"]').count() }
    })

    await step(page, 'canvas-mt2-images', async () => {
      const started = Date.now()
      const how = await openCanvas(page, 'canvas-real-mt2')
      await visible(page, '[data-testid^="canvas-node-"]', 20000)
      await page.waitForFunction(
        () =>
          [...document.querySelectorAll('.cs-artboard--image img')].filter(
            (img) => img.complete && img.naturalWidth > 0,
          ).length >= 4,
        { timeout: 45000 },
      )
      const decodedMs = Date.now() - started
      await shot(page, 'canvas-mt2-four-images')
      const nodes = await page.locator('[data-testid^="canvas-node-"]').count()
      return { how, decodedMs, nodes }
    })

    await step(page, 'canvas-select-and-inspector', async () => {
      await page.locator('[data-testid="canvas-node-coffee-v1"]').click({ position: { x: 40, y: 40 } })
      await visible(page, '[data-testid="canvas-inspector"]', 8000)
      await shot(page, 'canvas-inspector')
      return { inspector: true }
    })

    await step(page, 'canvas-chat-drawer', async () => {
      await clickIf(page, '[data-testid="canvas-chat-toggle"]')
      await visible(page, '[data-testid="canvas-chat-drawer"]')
      await page.waitForTimeout(400)
      await shot(page, 'canvas-chat-drawer')
      const users = await page.locator('.cs-msg--user').count()
      const assistants = await page.locator('.cs-msg--assistant').count()
      return { users, assistants }
    })

    await step(page, 'canvas-lineage-minimap', async () => {
      await clickIf(page, '[data-testid="canvas-more-btn"]')
      await visible(page, '[data-testid="canvas-more-popover"]')
      await shot(page, 'canvas-more-menu')
      await clickIf(page, '[data-testid="canvas-lineage-toggle"]')
      await page.waitForTimeout(250)
      await shot(page, 'canvas-lineage')
      await clickIf(page, '[data-testid="canvas-more-btn"]')
      await clickIf(page, '[data-testid="canvas-minimap-toggle"]')
      await page.waitForTimeout(250)
      await shot(page, 'canvas-minimap')
    })

    await step(page, 'canvas-lightbox', async () => {
      await clickIf(page, '[data-testid="canvas-expand-coffee-v1"]')
      await visible(page, '[data-testid="canvas-lightbox"]', 20000)
      await page.waitForTimeout(600)
      await shot(page, 'canvas-lightbox-original')
      await page.keyboard.press('Escape')
    })

    await step(page, 'canvas-import-modal', async () => {
      await clickIf(page, '[data-testid="canvas-import-btn"]')
      await visible(page, '[data-testid="canvas-import-modal"]')
      await shot(page, 'canvas-import-modal')
      await page.keyboard.press('Escape')
    })

    await step(page, 'canvas-listing-board', async () => {
      const how = await openCanvas(page, 'canvas-real-listing')
      await page.waitForFunction(
        () => document.querySelectorAll('[data-testid^="canvas-node-"]').length >= 10,
        { timeout: 20000 },
      )
      await page.waitForTimeout(700)
      await shot(page, 'canvas-listing-board')
      await clickIf(page, '[data-testid="canvas-fit-btn"]').catch(() => {})
      await page.waitForTimeout(400)
      await shot(page, 'canvas-listing-fit')
      return { how, nodes: await page.locator('[data-testid^="canvas-node-"]').count() }
    })

    await step(page, 'canvas-dark', async () => {
      await page.evaluate(() => document.documentElement.classList.add('dark'))
      await page.waitForTimeout(200)
      await shot(page, 'canvas-dark')
      await page.evaluate(() => document.documentElement.classList.remove('dark'))
    })

    await step(page, 'canvas-immersive', async () => {
      await clickIf(page, '[data-testid="canvas-immersive-toggle"]')
      await page.waitForTimeout(300)
      await shot(page, 'canvas-immersive')
      await page.keyboard.press('Escape')
    })

    await step(page, 'listing-workbench', async () => {
      const started = Date.now()
      await page.goto(`${BASE}/?page=listing-workbench`, { waitUntil: 'domcontentloaded', timeout: 30000 })
      await visible(page, '[data-testid="listing-workbench-root"]', 25000)
      await page.waitForTimeout(600)
      const readyMs = Date.now() - started
      await shot(page, 'listing-edit')
      return { readyMs }
    })

    for (const tab of ['compliance', 'preview', 'images', 'history', 'edit']) {
      await step(page, `listing-tab-${tab}`, async () => {
        await clickIf(page, `[data-testid="tab-${tab}"]`)
        await page.waitForTimeout(500)
        await shot(page, `listing-tab-${tab}`)
      })
    }

    await step(page, 'listing-scroll-bullets', async () => {
      const card = page.locator('[data-testid="card-bullets"]')
      if (await card.count()) await card.first().scrollIntoViewIfNeeded()
      await page.waitForTimeout(200)
      await shot(page, 'listing-bullets')
    })

    await step(page, 'mobile-canvas', async () => {
      await page.setViewportSize({ width: 390, height: 844 })
      await page.goto(`${BASE}/?page=canvas-studio`, { waitUntil: 'domcontentloaded', timeout: 30000 })
      await visible(page, '[data-testid="canvas-studio-page"]', 25000)
      await page.waitForTimeout(900)
      await shot(page, 'mobile-canvas')
    })

    await step(page, 'mobile-listing', async () => {
      await page.goto(`${BASE}/?page=listing-workbench`, { waitUntil: 'domcontentloaded', timeout: 30000 })
      await visible(page, '[data-testid="listing-workbench-root"], [data-testid="listing-workbench-empty"]', 25000)
      await page.waitForTimeout(700)
      await shot(page, 'mobile-listing')
    })

    await page.setViewportSize({ width: 1440, height: 900 })
    await step(page, 'resource-timing', async () => {
      await page.goto(`${BASE}/?page=listing-workbench`, { waitUntil: 'domcontentloaded', timeout: 30000 })
      await visible(page, '[data-testid="listing-workbench-root"]', 25000)
      await page.waitForTimeout(800)
      return { resources: await resourceSummary(page) }
    })
  } finally {
    const report = {
      at: new Date().toISOString(),
      base: BASE,
      node: process.version,
      shots: shots.map((item) => item.file),
      steps,
      pageErrors: pageErrors.slice(0, 30),
      consoleErrors: consoleErrors.slice(0, 30),
      passed: steps.filter((item) => item.ok).length,
      failed: steps.filter((item) => !item.ok).length,
    }
    await writeFile(join(OUT_DIR, 'report.json'), JSON.stringify(report, null, 2))
    await browser.close()
    console.log(`ACCEPTANCE passed=${report.passed} failed=${report.failed} shots=${shots.length}`)
    for (const item of steps) {
      console.log(`${item.ok ? 'PASS' : 'FAIL'} ${item.ms}ms ${item.name}${item.error ? ` :: ${item.error}` : ''}`)
    }
  }
}

await main()
