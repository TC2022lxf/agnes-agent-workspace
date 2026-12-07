import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { dirname, extname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import AxeBuilder from '@axe-core/playwright'
import { chromium } from '@playwright/test'
import { checkToolchain } from '../tools/toolchain/check.mjs'

checkToolchain()

const ECOM_ROOT = dirname(fileURLToPath(import.meta.url))
const SAMPLES_ROOT = resolve(ECOM_ROOT, 'samples')
const SCREENSHOTS_DIR = resolve(SAMPLES_ROOT, 'screenshots')

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.json': 'application/json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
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
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  ].filter(Boolean)

  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  throw new Error(
    `NO_LOCAL_CHROMIUM_FOUND: checked ${candidates.join(', ')}. Set AGH_CHROMIUM_PATH to a valid Chromium binary.`,
  )
}

function startStaticServer(rootDir) {
  const canonicalRoot = resolve(rootDir)
  const server = createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1')
      const relPath = decodeURIComponent(reqUrl.pathname).replace(/^\/+/, '')
      const target = resolve(canonicalRoot, relPath)
      const rel = relative(canonicalRoot, target)
      if (!relPath || rel.startsWith('..') || isAbsolute(rel)) {
        res.writeHead(403)
        res.end('Forbidden')
        return
      }
      const bytes = await readFile(target)
      const ext = extname(target).toLowerCase()
      res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] ?? 'application/octet-stream' })
      res.end(bytes)
    } catch {
      res.writeHead(404)
      res.end('Not Found')
    }
  })
  return new Promise((done, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      done({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((ok) => server.close(() => ok())),
      })
    })
  })
}

const TARGETS = [
  {
    id: 'B085DTZQNZ-vs-B08P5L81W1-new',
    captureDesktop: 'B085DTZQNZ-vs-B08P5L81W1-new-desktop.png',
    captureMobile: 'B085DTZQNZ-vs-B08P5L81W1-new-mobile.png',
    async assertSample(page) {
      const imgInfo = await page.evaluate(() => {
        const img = document.querySelector('img.main-img')
        return img
          ? { complete: img.complete, naturalWidth: img.naturalWidth, naturalHeight: img.naturalHeight }
          : null
      })
      if (!imgInfo?.complete || imgInfo.naturalWidth < 1000) {
        throw new Error(`Expected loaded main studio image >=1000px, got ${JSON.stringify(imgInfo)}`)
      }
    },
  },
  {
    id: 'B08P5L81W1-blank-from-zero',
    captureDesktop: 'B08P5L81W1-blank-from-zero-desktop.png',
    captureMobile: null,
    async assertSample(page) {
      const plannedCount = await page.locator('.planned-stage').count()
      if (plannedCount !== 1) throw new Error(`Expected .planned-stage card, found ${plannedCount}`)
    },
  },
  {
    id: 'B0G357C349-audit-optimized',
    captureDesktop: 'B0G357C349-audit-optimized-desktop.png',
    captureMobile: null,
    async assertSample(page) {
      const diffRows = await page.locator('.diff-table tbody tr').count()
      if (diffRows !== 4) throw new Error(`Expected 4 revision diff rows, got ${diffRows}`)
      const passBadge = await page.locator('.badge-pass').count()
      if (passBadge !== 1) throw new Error(`Expected .badge-pass pill, found ${passBadge}`)
    },
  },
  {
    id: 'escalation-2rounds-demo',
    captureDesktop: 'escalation-2rounds-demo-desktop.png',
    captureMobile: null,
    async assertSample(page) {
      const blockBadge = await page.locator('.badge-block').count()
      const escalationBox = await page.locator('.escalation-box').count()
      if (blockBadge !== 1 || escalationBox !== 1) {
        throw new Error(
          `Expected blocked badge and escalation box, got badge=${blockBadge} box=${escalationBox}`,
        )
      }
    },
  },
]

const executablePath = await resolveBrowserExecutable()
await mkdir(SCREENSHOTS_DIR, { recursive: true })
const server = await startStaticServer(SAMPLES_ROOT)
const browser = await chromium.launch({ executablePath, headless: true })

const report = {
  runtime: { node: process.version, executablePath },
  startedAt: new Date().toISOString(),
  checks: [],
  screenshots: [],
  overallPass: true,
}

try {
  for (const target of TARGETS) {
    const viewports = [
      { label: 'desktop', width: 1440, height: 900, screenshot: target.captureDesktop },
      { label: 'mobile', width: 390, height: 844, screenshot: target.captureMobile },
    ]
    for (const vp of viewports) {
      const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height } })
      const page = await context.newPage()
      const consoleErrors = []
      const pageErrors = []
      page.on('console', (msg) => {
        if (msg.type() === 'error') consoleErrors.push(msg.text())
      })
      page.on('response', (res) => {
        if (res.status() >= 400) consoleErrors.push(`HTTP ${res.status()} ${res.url()}`)
      })
      page.on('pageerror', (err) => pageErrors.push(String(err)))

      const url = `${server.baseUrl}/${target.id}/amazon-preview.html`
      await page.goto(url, { waitUntil: 'load' })

      // Core Amazon PDP structure assertions
      const coreMetrics = await page.evaluate(() => ({
        hasTopbar: Boolean(document.querySelector('.topbar')),
        hasBreadcrumb: Boolean(document.querySelector('.breadcrumb')),
        hasTitle: Boolean(document.querySelector('.pdp-title')?.textContent?.trim()),
        bulletCount: document.querySelectorAll('.bullets li').length,
        hasBuybox: Boolean(document.querySelector('.buybox')),
        hasSpecs: document.querySelectorAll('.spec-table tr').length > 0,
        hasSearchBox: Boolean(document.querySelector('.search-box')),
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      }))

      if (
        !coreMetrics.hasTopbar ||
        !coreMetrics.hasBreadcrumb ||
        !coreMetrics.hasTitle ||
        coreMetrics.bulletCount !== 5 ||
        !coreMetrics.hasBuybox ||
        !coreMetrics.hasSpecs ||
        !coreMetrics.hasSearchBox
      ) {
        throw new Error(
          `Missing core Amazon PDP sections for ${target.id} (${vp.label}): ${JSON.stringify(coreMetrics)}`,
        )
      }

      if (coreMetrics.scrollWidth > coreMetrics.innerWidth + 2) {
        throw new Error(
          `Horizontal overflow on ${target.id} (${vp.label}): scrollWidth=${coreMetrics.scrollWidth} > innerWidth=${coreMetrics.innerWidth}`,
        )
      }

      await target.assertSample(page)

      const axe = await new AxeBuilder({ page }).analyze()
      const severeViolations = axe.violations.filter((v) => v.impact === 'critical' || v.impact === 'serious')

      let screenshotPath = null
      if (vp.screenshot) {
        const outAbs = join(SCREENSHOTS_DIR, vp.screenshot)
        await page.screenshot({ path: outAbs, fullPage: true })
        screenshotPath = `ecom/samples/screenshots/${vp.screenshot}`
        report.screenshots.push(screenshotPath)
      }

      const passed = consoleErrors.length === 0 && pageErrors.length === 0 && severeViolations.length === 0
      if (!passed) report.overallPass = false

      report.checks.push({
        sample: target.id,
        viewport: `${vp.width}x${vp.height}`,
        passed,
        consoleErrors,
        pageErrors,
        horizontalOverflow: coreMetrics.scrollWidth > coreMetrics.innerWidth + 2,
        axeViolationsTotal: axe.violations.length,
        axeSevereCount: severeViolations.length,
        axeViolations: axe.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.length })),
        screenshotPath,
      })

      await context.close()
    }
  }
} finally {
  await browser.close()
  await server.close()
}

await writeFile(join(SAMPLES_ROOT, 'ui-verify-report.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8')

console.log('\n=== ECOM UI VERIFICATION SUMMARY ===')
console.log(`browser: ${executablePath}`)
for (const c of report.checks) {
  console.log(
    `- [${c.passed ? 'PASS' : 'FAIL'}] ${c.sample} (${c.viewport}): consoleErrors=${c.consoleErrors.length} pageErrors=${c.pageErrors.length} axeSevere=${c.axeSevereCount} (total=${c.axeViolationsTotal}) overflow=${c.horizontalOverflow}${c.screenshotPath ? ` -> ${c.screenshotPath}` : ''}`,
  )
}
console.log('report: ecom/samples/ui-verify-report.json')

if (!report.overallPass) {
  process.exit(1)
}
