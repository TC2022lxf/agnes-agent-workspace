#!/usr/bin/env node
/**
 * Real end-to-end verification of @local/material-library + @local/canvas-studio + @local/ai-video
 * against a live Agnes server (daemon + web-server + real materials/).
 *
 * Usage:
 *   AGH_ACCEPTANCE_URL=http://127.0.0.1:4190 node .agh/plugins/material-library/scripts/verify-live-e2e.mjs
 */
import { existsSync } from 'node:fs'
import { copyFile, mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(__dirname, '..', '..', '..', '..')
const OUT_DIR = join(REPO_ROOT, '.agnes-tmp', 'material-library-e2e')
const BASE = process.env.AGH_ACCEPTANCE_URL || 'http://127.0.0.1:4190'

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
  return candidates.find((p) => existsSync(p)) || null
}

async function shot(page, name) {
  const file = join(OUT_DIR, `${String(shots.length + 1).padStart(2, '0')}-${name}.png`)
  await page.screenshot({ path: file, animations: 'disabled' })
  shots.push({ name, file })
  return file
}

async function step(page, name, fn) {
  const only = String(process.env.AGH_E2E_ONLY || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  if (only.length > 0 && !only.some((prefix) => name.startsWith(prefix))) {
    return true
  }
  const started = Date.now()
  try {
    const detail = await fn()
    steps.push({ name, ok: true, ms: Date.now() - started, detail: detail ?? null })
    console.log(`PASS [${name}] (${Date.now() - started}ms)`, JSON.stringify(detail ?? {}))
    return true
  } catch (err) {
    steps.push({ name, ok: false, ms: Date.now() - started, error: err?.message || String(err) })
    console.error(`FAIL [${name}]:`, err?.message || String(err))
    try {
      await shot(page, `fail-${name.replace(/[^a-z0-9-]+/gi, '-').slice(0, 36)}`)
    } catch {
      // ignore screenshot error
    }
    return false
  }
}

async function clickSidebarEntry(page, labelRegex, timeout = 30000) {
  const btn = page.locator('aside button, nav button, [role="navigation"] button, .home-entries button, button').filter({ hasText: labelRegex }).first()
  await btn.waitFor({ state: 'visible', timeout })
  await btn.click()
}

async function waitCatalogSettled(page, timeout = 25000) {
  await page.locator('[data-testid="ml-root"][data-loading="false"]').waitFor({ state: 'attached', timeout })
}

async function waitVisibleImagesLoaded(page, minCount = 10, timeout = 30000) {
  await page.waitForFunction(
    (min) => {
      const cards = [...document.querySelectorAll('[data-testid="ml-card"]')]
      if (!cards.length) return false
      const isCardReady = (c) => {
        const img = c.querySelector('img')
        if (img && img.complete && img.naturalWidth > 0) return true
        const vid = c.querySelector('video')
        return Boolean(vid && vid.readyState >= 1)
      }
      const aboveFold = cards.filter((c) => {
        const rect = c.getBoundingClientRect()
        return rect.width > 0 && rect.top < 890
      })
      const target = aboveFold.length ? aboveFold : cards.slice(0, min)
      const allVisibleReady = target.length > 0 && target.every(isCardReady)
      const totalLoaded = cards.filter(isCardReady).length
      return allVisibleReady && totalLoaded >= Math.min(min, cards.length)
    },
    minCount,
    { timeout },
  )
}

async function main() {
  const dropDir = join(REPO_ROOT, 'materials', 'images', 'dropin-smoke-test')
  await rm(dropDir, { recursive: true, force: true }).catch(() => {})
  await mkdir(OUT_DIR, { recursive: true })
  const executablePath = await findChrome()
  if (!executablePath) throw new Error('NO_LOCAL_CHROMIUM_FOUND')

  const browser = await chromium.launch({ executablePath, headless: true })
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    locale: 'zh-CN',
  })
  const page = await context.newPage()
  page.on('pageerror', (err) => pageErrors.push(err.message))
  page.on('console', (msg) => {
    const text = msg.text()
    if (msg.type() === 'error') consoleErrors.push(text.slice(0, 300))
  })

  try {
    const ok1 = await step(page, '01-open-home-and-material-library', async () => {
      await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 30000 })
      const skipBtn = page.getByRole('button', { name: /暂时跳过|Skip/i }).first()
      try {
        await skipBtn.waitFor({ state: 'visible', timeout: 4000 })
        await skipBtn.click()
      } catch {
        // onboarding modal may not appear when already dismissed
      }
      try {
        await clickSidebarEntry(page, /素材库|Material Library/i, 25000)
      } catch {
        await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 })
        const skipAgain = page.getByRole('button', { name: /暂时跳过|Skip/i }).first()
        try {
          await skipAgain.waitFor({ state: 'visible', timeout: 3000 })
          await skipAgain.click()
        } catch {
          // ignore
        }
        await clickSidebarEntry(page, /素材库|Material Library/i, 30000)
      }
      await page.locator('[data-testid="ml-root"]').waitFor({ state: 'visible', timeout: 25000 })
      await waitCatalogSettled(page)
      await page.locator('[data-testid="ml-card"]').first().waitFor({ state: 'visible', timeout: 25000 })
      await waitVisibleImagesLoaded(page, 10, 35000)
      await page.waitForTimeout(300)
      await shot(page, 'material-library-all')
      const cardCount = await page.locator('[data-testid="ml-card"]').count()
      const loadedImgs = await page.locator('[data-testid="ml-card"] img').evaluateAll(
        (imgs) => imgs.filter((i) => i.complete && i.naturalWidth > 0).length,
      )
      return { cardCount, loadedImgs }
    })
    if (!ok1) throw new Error('Aborting remaining steps because step 01 failed')

    await step(page, '02-filter-images-and-sources', async () => {
      await page.locator('[data-testid="ml-kind-tab-image"]').click()
      await waitCatalogSettled(page)
      await page.waitForFunction(
        () =>
          [...document.querySelectorAll('[data-testid="ml-card"]')].length > 0 &&
          [...document.querySelectorAll('[data-testid="ml-card"]')].every(
            (el) => el.getAttribute('data-kind') === 'image',
          ),
        null,
        { timeout: 15000 },
      )
      await waitVisibleImagesLoaded(page, 10, 30000)
      await page.waitForTimeout(300)
      await shot(page, 'material-library-images')
      return {
        imageCards: await page.locator('[data-testid="ml-card"]').count(),
      }
    })

    await step(page, '03-filter-videos-and-hover', async () => {
      await page.locator('[data-testid="ml-kind-tab-video"]').click()
      await waitCatalogSettled(page)
      await page.waitForFunction(
        () =>
          [...document.querySelectorAll('[data-testid="ml-card"]')].length > 0 &&
          [...document.querySelectorAll('[data-testid="ml-card"]')].every(
            (el) => el.getAttribute('data-kind') === 'video',
          ),
        null,
        { timeout: 15000 },
      )
      await waitVisibleImagesLoaded(page, 10, 30000)
      await page.locator('[data-testid="ml-card"]').first().hover()
      await page.waitForTimeout(500)
      await shot(page, 'material-library-videos')
      return {
        videoCards: await page.locator('[data-testid="ml-card"]').count(),
      }
    })

    await step(page, '04-image-lightbox', async () => {
      await page.locator('[data-testid="ml-kind-tab-image"]').click()
      await waitCatalogSettled(page, 25000)

      // Verify Pixso e-commerce image material with input reference(s) and side-by-side compare view
      const pixsoPill = page.locator('[data-testid="ml-source-pill-pixso-ecom"]')
      await pixsoPill.waitFor({ state: 'visible', timeout: 20000 })
      await pixsoPill.click()
      await waitCatalogSettled(page, 20000)
      await page.locator('[data-testid="ml-card"]').first().waitFor({ state: 'visible', timeout: 15000 })
      await page.locator('[data-testid="ml-card"] .ml-card-open').first().click()
      await page.locator('[data-testid="ml-lightbox"]').waitFor({ state: 'visible', timeout: 10000 })
      await page.locator('[data-testid="ml-lightbox-view-tabs"]').waitFor({ state: 'visible', timeout: 25000 })
      await page.locator('[data-testid="ml-lightbox-view-compare"]').click()
      await page.waitForFunction(
        () => {
          const refImg = document.querySelector('[data-testid="ml-lightbox-compare-ref"]')
          const resImg = document.querySelector('[data-testid="ml-lightbox-compare-result"]')
          const refs = [...document.querySelectorAll('[data-testid="ml-lightbox-refs"] img')]
          return Boolean(
            refImg &&
              refImg.complete &&
              refImg.naturalWidth > 0 &&
              resImg &&
              resImg.complete &&
              resImg.naturalWidth > 0 &&
              refs.length >= 1 &&
              refs.every((i) => i.complete && i.naturalWidth > 0),
          )
        },
        null,
        { timeout: 30000 },
      )
      await page.waitForTimeout(300)
      await shot(page, 'material-lightbox-image-refs')
      await page.locator('[data-testid="ml-lightbox-close"]').click()
      await page.locator('[data-testid="ml-lightbox"]').waitFor({ state: 'hidden', timeout: 8000 })

      const gptPill = page.locator('[data-testid="ml-source-pill-gpt-image-2-6"]')
      await gptPill.waitFor({ state: 'visible', timeout: 20000 })
      await gptPill.click()
      await waitCatalogSettled(page, 20000)
      await page.locator('[data-testid="ml-card"]').first().waitFor({ state: 'visible', timeout: 15000 })
      await page.locator('[data-testid="ml-card"] .ml-card-open').first().click()
      await page.locator('[data-testid="ml-lightbox"]').waitFor({ state: 'visible', timeout: 10000 })
      await page.waitForFunction(
        () => {
          const img = document.querySelector('[data-testid="ml-lightbox-image"]')
          return Boolean(img && img.complete && img.naturalWidth > 0)
        },
        null,
        { timeout: 25000 },
      )
      await page.waitForTimeout(300)
      await shot(page, 'material-lightbox-image')
      const prompt = await page.locator('[data-testid="ml-lightbox-prompt"]').inputValue()
      return { promptLength: prompt.length, promptPreview: prompt.slice(0, 80) }
    })

    await step(page, '05-remix-image-to-canvas-studio', async () => {
      await page.locator('[data-testid="ml-lightbox-remix"]').click()
      await page.locator('[data-testid="canvas-studio-page"]').waitFor({ state: 'visible', timeout: 20000 })
      await page.locator('[data-testid^="canvas-node-"]').first().waitFor({ state: 'visible', timeout: 45000 })
      await page.locator('[data-testid="canvas-chat-drawer"]').waitFor({ state: 'visible', timeout: 15000 })
      await page.waitForFunction(
        () => {
          const img = document.querySelector('.cs-artboard--image img')
          const input = document.querySelector('[data-testid="canvas-prompt-input"]')
          return Boolean(img && img.complete && img.naturalWidth > 0 && input && input.value.trim().length > 10)
        },
        null,
        { timeout: 30000 },
      )
      await page.waitForTimeout(500)
      await shot(page, 'image-remix-canvas-studio')
      const canvasTitle = await page.locator('[data-testid="canvas-selector"] option:checked').innerText()
      const prefill = await page.locator('[data-testid="canvas-prompt-input"]').inputValue()
      const bannerVisible = await page.locator('[data-testid="canvas-remix-banner"]').isVisible()
      return { canvasTitle, bannerVisible, prefillLen: prefill.length }
    })

    await step(page, '06-video-lightbox-with-refs', async () => {
      await clickSidebarEntry(page, /素材库|Material Library/i)
      await page.locator('[data-testid="ml-root"]').waitFor({ state: 'visible', timeout: 15000 })
      await waitCatalogSettled(page)
      await page.locator('[data-testid="ml-kind-tab-video"]').click()
      await waitCatalogSettled(page, 20000)
      const lfVidPill = page.locator('[data-testid="ml-source-pill-linkfox-video"]')
      await lfVidPill.waitFor({ state: 'visible', timeout: 20000 })
      await lfVidPill.click()
      await waitCatalogSettled(page, 20000)
      await page.locator('[data-testid="ml-card"]').first().waitFor({ state: 'visible', timeout: 15000 })
      await page.locator('[data-testid="ml-card"] .ml-card-open').first().click()
      await page.locator('[data-testid="ml-lightbox"]').waitFor({ state: 'visible', timeout: 10000 })
      await page.waitForFunction(
        () => {
          const vid = document.querySelector('[data-testid="ml-lightbox-video"]')
          const refImgs = [...document.querySelectorAll('[data-testid="ml-lightbox-refs"] img')]
          return Boolean(
            vid &&
              vid.getAttribute('src')?.startsWith('blob:') &&
              refImgs.length >= 2 &&
              refImgs.every((i) => i.complete && i.naturalWidth > 0),
          )
        },
        null,
        { timeout: 45000 },
      )
      await page.waitForTimeout(400)
      await shot(page, 'material-lightbox-video')
      const refCount = await page.locator('[data-testid="ml-lightbox-refs"] img').count()
      const prompt = await page.locator('[data-testid="ml-lightbox-prompt"]').inputValue()
      return { refCount, promptLen: prompt.length }
    })

    await step(page, '07-remix-video-to-ai-video', async () => {
      await page.locator('[data-testid="ml-lightbox-remix"]').click()
      await page.locator('[data-testid="av-root"]').waitFor({ state: 'visible', timeout: 20000 })
      await page.locator('[data-testid="av-remix-banner"]').waitFor({ state: 'visible', timeout: 15000 })
      await page.waitForFunction(
        () => {
          const ta = document.querySelector('[data-testid="av-prompt"]')
          const refs = [...document.querySelectorAll('[data-testid="av-ref-item"] img')]
          return Boolean(ta && ta.value.trim().length > 10 && refs.length >= 2 && refs.every((i) => i.complete && i.naturalWidth > 0))
        },
        null,
        { timeout: 30000 },
      )
      await page.waitForTimeout(400)
      await shot(page, 'video-remix-ai-video')
      const prompt = await page.locator('[data-testid="av-prompt"]').inputValue()
      const refCount = await page.locator('[data-testid="av-ref-item"]').count()
      return { refCount, promptLen: prompt.length, banner: await page.locator('[data-testid="av-remix-banner"]').innerText() }
    })

    await step(page, '08-add-material-and-dropin-rescan', async () => {
      await clickSidebarEntry(page, /素材库|Material Library/i)
      await page.locator('[data-testid="ml-root"]').waitFor({ state: 'visible', timeout: 15000 })
      await waitCatalogSettled(page)
      await page.locator('[data-testid="ml-kind-tab-all"]').click()
      await waitCatalogSettled(page)
      await page.locator('[data-testid="ml-source-pill-all"]').click()
      await waitCatalogSettled(page)
      await page.locator('[data-testid="ml-add-btn"]').click()
      await page.locator('[data-testid="ml-add-modal"]').waitFor({ state: 'visible', timeout: 8000 })

      const sampleCover = join(REPO_ROOT, 'materials', 'images', 'og-gi-1', 'cover.webp')
      await page.locator('[data-testid="ml-add-title"]').fill('E2E 测试新增电商主图')
      await page.locator('[data-testid="ml-add-prompt"]').fill('高端磨砂玻璃香薰瓶，柔光桌面摄影，极简高级感')
      await page.locator('[data-testid="ml-add-cover"]').setInputFiles(sampleCover)
      await page.locator('[data-testid="ml-add-submit"]').click()

      await page.locator('[data-testid="ml-add-modal"]').waitFor({ state: 'hidden', timeout: 25000 })
      await page.locator('[data-testid="ml-search"]').fill('E2E 测试新增电商主图')
      await waitCatalogSettled(page, 20000)
      await page.waitForFunction(
        () => {
          const cards = [...document.querySelectorAll('[data-testid="ml-card"]')]
          if (cards.length !== 1) return false
          const img = cards[0].querySelector('img')
          return Boolean(cards[0].innerText.includes('E2E 测试新增电商主图') || (cards[0].getAttribute('data-material-id') && img && img.complete && img.naturalWidth > 0))
        },
        null,
        { timeout: 20000 },
      )
      await page.waitForFunction(
        () => {
          const cards = [...document.querySelectorAll('[data-testid="ml-card"]')]
          return cards.length === 1 && Boolean(cards[0].querySelector('img')?.complete && cards[0].querySelector('img')?.naturalWidth > 0)
        },
        null,
        { timeout: 15000 },
      )
      await page.waitForTimeout(300)
      await shot(page, 'add-material-flow')

      // Delete the synthetic created card via Lightbox delete button to keep materials clean
      await page.locator('[data-testid="ml-card"] .ml-card-open').first().click()
      await page.locator('[data-testid="ml-lightbox-delete"]').click()
      await page.locator('[data-testid="ml-lightbox"]').waitFor({ state: 'hidden', timeout: 25000 })
      await page.locator('[data-testid="ml-search"]').fill('')
      await waitCatalogSettled(page)

      // Verify drop-in copy folder paradigm
      await mkdir(dropDir, { recursive: true })
      await copyFile(sampleCover, join(dropDir, 'cover.webp'))
      await writeFile(
        join(dropDir, 'material.json'),
        JSON.stringify(
          {
            schemaVersion: 1,
            id: 'dropin-smoke-test',
            kind: 'image',
            titleZh: '拷贝目录热加载验证素材',
            category: 'custom',
            categoryLabel: '自定义',
            inputs: { prompt: 'drop-in verification prompt' },
          },
          null,
          2,
        ),
      )
      await page.locator('[data-testid="ml-rescan-btn"]').click()
      await page.locator('[data-testid="ml-rescan-btn"]:not([disabled])').waitFor({ state: 'visible', timeout: 25000 })
      await page.locator('[data-testid="ml-search"]').fill('拷贝目录热加载验证素材')
      await waitCatalogSettled(page, 20000)
      await page.locator('[data-testid="ml-card"][data-material-id="dropin-smoke-test"]').waitFor({ state: 'visible', timeout: 20000 })
      await rm(dropDir, { recursive: true, force: true })
      await page.locator('[data-testid="ml-search"]').fill('')
      await page.locator('[data-testid="ml-rescan-btn"]').click()
      await page.locator('[data-testid="ml-rescan-btn"]:not([disabled])').waitFor({ state: 'visible', timeout: 25000 })
      await waitCatalogSettled(page, 20000)
      return { addAndDropinVerified: true }
    })

    await step(page, '09-listing-deferred-and-dark-theme', async () => {
      await page.locator('[data-testid="ml-kind-tab-listing"]').click()
      await page.locator('[data-testid="ml-listing-deferred"]').waitFor({ state: 'visible', timeout: 8000 })
      await page.locator('[data-testid="ml-kind-tab-all"]').click()
      await waitCatalogSettled(page, 20000)
      await page.locator('[data-testid="ml-card"]').first().waitFor({ state: 'visible', timeout: 15000 })
      await waitVisibleImagesLoaded(page, 12, 30000)
      await page.evaluate(() => {
        document.documentElement.classList.add('dark')
        document.documentElement.setAttribute('data-theme', 'dark')
      })
      await page.waitForTimeout(400)
      await shot(page, 'material-library-dark')
      return { listingDeferredVerified: true, darkThemeCaptured: true }
    })
  } finally {
    await rm(dropDir, { recursive: true, force: true }).catch(() => {})
    await browser.close()
    const failed = steps.filter((s) => !s.ok)
    const report = {
      baseUrl: BASE,
      passed: failed.length === 0 && pageErrors.length === 0,
      steps,
      shots,
      consoleErrors,
      pageErrors,
    }
    await writeFile(join(OUT_DIR, 'report.json'), JSON.stringify(report, null, 2))
    console.log('\n=== E2E REPORT ===')
    console.log(JSON.stringify({ passed: report.passed, failedCount: failed.length, consoleErrors: consoleErrors.length, pageErrors: pageErrors.length, shots: shots.map((s) => s.file) }, null, 2))
    if (!report.passed) {
      process.exitCode = 1
    }
  }
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
