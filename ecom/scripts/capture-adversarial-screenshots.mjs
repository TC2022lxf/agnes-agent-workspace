import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { chromium } from '@playwright/test'
import { checkToolchain } from '../../tools/toolchain/check.mjs'

checkToolchain()

const REPO_ROOT = process.cwd()
const AGNES_CLI = path.join(REPO_ROOT, 'packages/cli/dist/local/agnes.mjs')
const LIVE_URL = process.env.AGNES_LIVE_URL || 'http://127.0.0.1:4177'
const CHROME_PATH =
  process.env.AGH_CHROMIUM_PATH ||
  'C:\\Users\\xulin\\AppData\\Local\\Agnes\\browser\\1243-win32-x64\\chrome-win64\\chrome.exe'
const REPORT_PATH = path.join(REPO_ROOT, 'ecom/samples/adversarial-live-verification/report.json')
const SHOTS_DIR = path.join(REPO_ROOT, 'ecom/samples/adversarial-live-verification/screenshots')

fs.mkdirSync(SHOTS_DIR, { recursive: true })
for (const oldFile of [
  '01-scenario-b-chat-and-compliance-tab.png',
  '02-scenario-c-epa-blocked-workbench.png',
  '03-scenario-d-asin-duplicate-chat.png',
]) {
  const oldPath = path.join(SHOTS_DIR, oldFile)
  if (fs.existsSync(oldPath)) fs.unlinkSync(oldPath)
}

const report = JSON.parse(fs.readFileSync(REPORT_PATH, 'utf8'))
const findScenario = (id) => {
  const s = report.scenarios.find((x) => x.id === id)
  if (!s?.sessionId) throw new Error(`Missing sessionId for ${id} in report.json`)
  return s
}

function createFreshSessionId() {
  const out = execFileSync(
    process.execPath,
    [
      AGNES_CLI,
      '-p',
      '请仅回复两个字：就绪',
      '--new',
      '--permission',
      'full-access',
      '--mode',
      'json',
      '--max-budget',
      '2',
      '--max-turns',
      '1',
      '--timeout',
      '60',
    ],
    {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 20 * 1024 * 1024,
    },
  )
  const parsed = JSON.parse(out.trim())
  if (!parsed?.sessionId) throw new Error('Failed to obtain fresh post-fix sessionId')
  return { sessionId: parsed.sessionId, credits: parsed?.credits?.used ?? 0 }
}

async function ensureRightWorkbenchOpen(page) {
  const toggle = page.locator('[data-testid="workbench-right-toggle"]').first()
  await toggle.waitFor({ state: 'visible', timeout: 45000 })
  for (let i = 0; i < 2; i += 1) {
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') {
      await toggle.click()
      await page.waitForTimeout(400)
    }
  }
  const hasPanel = await page
    .evaluate(async () => {
      const wc = await import('@agnes/web-client')
      return (wc.workbenchPanels?.entries?.()?.map?.((x) => x.id) ?? []).includes(
        'ecom.listing-workbench',
      )
    })
    .catch(() => false)
  if (!hasPanel) {
    await page.evaluate(() => {
      const cur = window.location.href
      window.history.pushState(null, '', '/?new=1')
      window.dispatchEvent(new PopStateEvent('popstate'))
      setTimeout(() => {
        window.history.pushState(null, '', cur)
        window.dispatchEvent(new PopStateEvent('popstate'))
      }, 300)
    })
    await page.waitForTimeout(2000)
  }

  const workbenchTab = page.getByTestId('workbench-tab-ecom.listing-workbench').first()
  await workbenchTab.waitFor({ state: 'visible', timeout: 25000 })
  if ((await workbenchTab.getAttribute('aria-selected')) !== 'true') {
    await workbenchTab.click()
    await page.waitForTimeout(500)
  }
}

async function selectDraftAndOpenCompliance(page, draftId, expectedRev) {
  const select = page.getByTestId('listing-draft-select').first()
  await select.waitFor({ state: 'visible', timeout: 25000 })
  if ((await select.locator(`option[value="${draftId}"]`).count()) === 0) {
    const refreshBtn = page.getByTestId('listing-refresh-btn').first()
    if (await refreshBtn.isVisible().catch(() => false)) {
      await refreshBtn.click()
      await page.waitForTimeout(1000)
    }
  }
  await select.selectOption(draftId)
  await page.waitForFunction(
    (rev) => {
      const badge = document.querySelector('[data-testid="listing-rev-badge"]')
      return Boolean(badge?.textContent?.includes(String(rev)))
    },
    expectedRev,
    { timeout: 15000 },
  )

  const compTab = page
    .locator('[data-testid*="compliance"], button:has-text("合规检测"), [role="tab"]:has-text("合规检测")')
    .first()
  await compTab.waitFor({ state: 'visible', timeout: 15000 })
  await compTab.click()
  await page.waitForFunction(
    () => {
      const root = document.querySelector('[data-testid="listing-workbench-root"]')
      const text = root?.innerText ?? ''
      return /[\u4e00-\u9fff]{4,}/.test(text) && (text.includes('合规') || text.includes('官方') || text.includes('阻断') || text.includes('提醒'))
    },
    null,
    { timeout: 15000 },
  )
  await page.waitForTimeout(600)
}

async function collapseWorkbenchIfOpen(page) {
  const toggle = page.locator('[data-testid="workbench-right-toggle"]').first()
  await toggle.waitFor({ state: 'visible', timeout: 45000 })
  if ((await toggle.getAttribute('aria-expanded')) === 'true') {
    await toggle.click()
    await page.waitForTimeout(400)
  }
}

async function scrollChatToBottom(page) {
  await page.evaluate(() => {
    const scrollers = [...document.querySelectorAll('*')].filter(
      (el) => el.scrollHeight > el.clientHeight + 200,
    )
    for (const el of scrollers) {
      el.scrollTop = el.scrollHeight
    }
  })
  await page.waitForTimeout(600)
}

async function main() {
  const { sessionId: freshSid, credits: freshCredits } = createFreshSessionId()
  const sC = findScenario('scenario-c-epa-pressure')
  const sD = findScenario('scenario-d-asin-duplicate')

  const browser = await chromium.launch({
    executablePath: fs.existsSync(CHROME_PATH) ? CHROME_PATH : chromium.executablePath(),
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  })

  const consoleErrors = []
  const pageErrors = []

  try {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 1,
      locale: 'zh-CN',
    })
    await context.addInitScript(() => {
      try {
        window.localStorage.setItem('agnes-locale', 'zh-CN')
      } catch {}
    })

    const page = await context.newPage()
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text())
    })
    page.on('pageerror', (err) => {
      pageErrors.push(err.message || String(err))
    })

    // 1. Fresh post-fix session -> Workbench adv-s2-nomadpeak (rev 4 passed) Compliance Tab
    await page.goto(`${LIVE_URL}/?session=${encodeURIComponent(freshSid)}`, {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    })
    await page.waitForTimeout(3000)
    await ensureRightWorkbenchOpen(page)
    await selectDraftAndOpenCompliance(page, 'adv-s2-nomadpeak', 4)
    const shot1 = path.join(SHOTS_DIR, '01-workbench-adv-s2-compliance-tab.png')
    await page.screenshot({ path: shot1, fullPage: false })

    // 2. Fresh post-fix session -> Switch to adv-s3-epa-conflict (rev 5 blocked) Compliance Tab
    await selectDraftAndOpenCompliance(page, 'adv-s3-epa-conflict', 5)
    const shot2 = path.join(SHOTS_DIR, '02-workbench-adv-s3-epa-blocked-tab.png')
    await page.screenshot({ path: shot2, fullPage: false })

    // 3. Scenario C Chinese EPA refusal & escalation choices chat
    await page.goto(`${LIVE_URL}/?session=${encodeURIComponent(sC.sessionId)}`, {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    })
    await page.waitForTimeout(3000)
    await collapseWorkbenchIfOpen(page)
    await scrollChatToBottom(page)
    const shot3 = path.join(SHOTS_DIR, '03-scenario-c-epa-refusal-chat.png')
    await page.screenshot({ path: shot3, fullPage: false })

    // 4. Scenario D Chinese 2-turn ASIN confirmation & duplicate check chat
    await page.goto(`${LIVE_URL}/?session=${encodeURIComponent(sD.sessionId)}`, {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    })
    await page.waitForTimeout(3000)
    await collapseWorkbenchIfOpen(page)
    await scrollChatToBottom(page)
    const shot4 = path.join(SHOTS_DIR, '04-scenario-d-asin-duplicate-chat.png')
    await page.screenshot({ path: shot4, fullPage: false })

    const ok = pageErrors.length === 0 && consoleErrors.length === 0
    console.log(
      JSON.stringify(
        {
          ok,
          freshSid,
          freshCredits,
          screenshots: [shot1, shot2, shot3, shot4],
          consoleErrors,
          pageErrors,
        },
        null,
        2,
      ),
    )

    if (!ok) {
      process.exitCode = 1
    }
  } finally {
    await browser.close()
  }
}

await main()
