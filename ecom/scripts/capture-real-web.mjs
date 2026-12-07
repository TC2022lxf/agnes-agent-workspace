import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import AxeBuilder from '@axe-core/playwright'
import { chromium } from '@playwright/test'

const ROOT = resolve('d:/agnes-agent-workspace')
const AGNES_ENTRY = join(ROOT, 'packages/cli/dist/local/agnes.mjs')
const CHROME_PATH =
  'C:\\Users\\xulin\\AppData\\Local\\Agnes\\browser\\1243-win32-x64\\chrome-win64\\chrome.exe'
const SCREENSHOTS_DIR = join(ROOT, 'ecom/samples/screenshots')
const EXPORTS_DIR = resolve(
  'C:/Users/xulin/.gemini/antigravity/brain/91d02dad-e22d-4277-bb53-305cfc19dab8/scratch/real-runs',
)
const REPORT_PATH = join(ROOT, 'ecom/samples/real-llm-e2e-report.json')
mkdirSync(SCREENSHOTS_DIR, { recursive: true })
mkdirSync(EXPORTS_DIR, { recursive: true })

const SESSIONS = [
  {
    id: 1,
    sessionId: 'agnes:local:local-dev:cli:session:4ca8725b-78d4-4308-b4f3-a7866b19e277',
    title: '[实测1] 竞品参考生成新品 Listing (B085DTZQNZ/B08P5L81W1)',
    draftId: 'real-s1-peakstride',
    scenarioType: 'competitor_reference_generation',
  },
  {
    id: 2,
    sessionId: 'agnes:local:local-dev:cli:session:30e1a5b5-d451-49f6-aa53-c510676b401d',
    title: '[实测2] 抽取B0G357C349事实从0生成空白新品',
    draftId: 'real-s2-campfold',
    scenarioType: 'blank_from_asin_facts',
  },
  {
    id: 3,
    sessionId: 'agnes:local:local-dev:cli:session:4961af8f-5149-4bd3-b521-09d7f25d2b17',
    title: '[实测3] 已有ASIN(B0G357C349)违规体检与确认修复',
    draftId: 'real-s3-audit-b0g357',
    scenarioType: 'existing_asin_audit_and_approved_patch',
  },
  {
    id: 4,
    sessionId: 'agnes:local:local-dev:cli:session:feab902f-9f72-4aa1-9e0c-512483a74211',
    title: '[实测4] 无参考自由发挥与2轮修复上限边界测试',
    draftId: 'real-s4-boundary',
    scenarioType: 'zero_reference_conflicting_boundary_escalation',
  },
]

function summarizeExport(sessionId) {
  const safeName = sessionId.replace(/[^A-Za-z0-9._-]/g, '_')
  const exportPath = join(EXPORTS_DIR, `${safeName}.jsonl`)
  execFileSync(process.execPath, [AGNES_ENTRY, 'export', sessionId, '--format', 'agnes', '-o', exportPath], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, AGNES_POWERSHELL: '5.1' },
  })
  const rows = readFileSync(exportPath, 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line)
      } catch {
        return null
      }
    })
    .filter(Boolean)

  const idToName = new Map()
  const toolsCalled = []
  const toolErrors = []
  let modelUsed = null
  let routeUsed = null
  let totalCreditsEstimated = 0

  for (const row of rows) {
    if (row.type === 'tool/call') {
      const name = row.data?.name ?? row.data?.tool
      if (name) {
        if (row.data?.toolUseId) idToName.set(row.data.toolUseId, name)
        toolsCalled.push(name)
      }
    }
    if (row.type === 'tool/result' && row.data?.isError) {
      const name = row.data?.name ?? row.data?.tool ?? idToName.get(row.data?.toolUseId) ?? 'unknown'
      const text = Array.isArray(row.data?.content)
        ? row.data.content
            .map((c) => c?.text ?? '')
            .join(' ')
            .slice(0, 300)
        : String(row.data?.result ?? '').slice(0, 300)
      toolErrors.push({ tool: name, message: text })
    }
    if (row.type === 'cost/ledger' && row.data?.purpose === 'inference') {
      if (row.data.model) modelUsed = row.data.model
      if (row.data.route) routeUsed = row.data.route
      if (typeof row.data.credits === 'number') totalCreditsEstimated += row.data.credits
    }
  }
  return {
    toolsCalled,
    toolCallCount: toolsCalled.length,
    toolErrors,
    imageGenerateCalled: toolsCalled.some((t) => /image_generate/i.test(t)),
    presentCalled: toolsCalled.includes('present'),
    modelUsed,
    routeUsed,
    totalCreditsEstimated: Number(totalCreditsEstimated.toFixed(6)),
  }
}

function readDraftState(draftId) {
  const dir = join(ROOT, 'ecom/drafts', draftId)
  const draftPath = join(dir, 'draft.json')
  const reportPath = join(dir, 'compliance-report.json')
  const mdPath = join(dir, 'listing-preview.md')
  const htmlPath = join(dir, 'amazon-preview.html')
  const draft = existsSync(draftPath) ? JSON.parse(readFileSync(draftPath, 'utf8')) : null
  const compliance = existsSync(reportPath) ? JSON.parse(readFileSync(reportPath, 'utf8')) : null
  return {
    draftPath: `ecom/drafts/${draftId}/draft.json`,
    mdPath: `ecom/drafts/${draftId}/listing-preview.md`,
    htmlPath: `ecom/drafts/${draftId}/amazon-preview.html`,
    compliancePath: `ecom/drafts/${draftId}/compliance-report.json`,
    mdExists: existsSync(mdPath),
    htmlExists: existsSync(htmlPath),
    origin: draft?.origin ?? null,
    brand: draft?.brand ?? null,
    finalRevision: draft?.revision ?? null,
    autoFixRounds: compliance?.autoFixRound ?? draft?.autoFixRoundsUsed ?? null,
    auditState: compliance?.auditState ?? draft?.auditState ?? null,
    blockingCount: compliance?.blockingCount ?? null,
    warningCount: compliance?.warningCount ?? null,
    nextRequiredAction: compliance?.nextRequiredAction ?? null,
    subCheckModes: compliance?.subCheckModes ?? null,
    title: draft?.title ?? null,
    bulletCount: Array.isArray(draft?.bullets) ? draft.bullets.length : 0,
    imageCount: Array.isArray(draft?.images) ? draft.images.length : 0,
    plannedOnlyImages: Array.isArray(draft?.images)
      ? draft.images.every((img) => img.status === 'planned')
      : false,
  }
}

async function probeWebServer(url) {
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), 3000)
  try {
    const res = await fetch(url, { signal: ac.signal })
    return res.ok
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

const liveUrl = 'http://127.0.0.1:4177'
const webListening = await probeWebServer(liveUrl)
console.log('Live Web UI reachable:', webListening, liveUrl)

const browser = await chromium.launch({
  executablePath: CHROME_PATH,
  headless: true,
})

const pdpAudits = {}
const webScreenshots = {}

try {
  // 1. Playwright + axe-core check on all 4 real-LLM generated Amazon PDP HTML deliverables
  for (const s of SESSIONS) {
    const htmlAbs = join(ROOT, 'ecom/drafts', s.draftId, 'amazon-preview.html')
    if (!existsSync(htmlAbs)) {
      pdpAudits[s.draftId] = { error: 'missing html deliverable' }
      continue
    }
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    const page = await ctx.newPage()
    const consoleErrors = []
    const pageErrors = []
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text())
    })
    page.on('pageerror', (err) => pageErrors.push(err.message))
    await page.goto(pathToFileURL(htmlAbs).href, { waitUntil: 'load' })
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)
    const axe = await new AxeBuilder({ page }).analyze()
    const axeSevere = axe.violations.filter((v) => v.impact === 'critical' || v.impact === 'serious')
    let screenshotPath = null
    if (s.id === 4 || !webListening) {
      const rel = `ecom/samples/screenshots/real-llm-s${s.id}-pdp.png`
      await page.screenshot({ path: join(ROOT, rel), fullPage: false })
      screenshotPath = rel
    }
    await ctx.close()
    pdpAudits[s.draftId] = {
      viewport: '1440x900',
      consoleErrors,
      pageErrors,
      axeTotal: axe.violations.length,
      axeSevereCount: axeSevere.length,
      overflow,
      screenshotPath,
    }
    console.log(
      `PDP check [S${s.id} ${s.draftId}]: consoleErrors=${consoleErrors.length} pageErrors=${pageErrors.length} axeSevere=${axeSevere.length} overflow=${overflow}`,
    )
  }

  // 2. If user's live Web UI (127.0.0.1:4177) is listening, open Scenario 1 & Scenario 3 sessions & capture screenshots
  if (webListening) {
    const webCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    const page = await webCtx.newPage()
    await page.addInitScript(() => {
      if (location.protocol !== 'http:' || window !== window.top) return
      localStorage.setItem('agnes-locale', 'zh-CN')
    })
    await page.goto(liveUrl, { waitUntil: 'domcontentloaded' })
    await page.waitForTimeout(2500)

    const targets = [
      {
        id: 1,
        titleSnippet: '[实测1]',
        deliverableBtn: /amazon-preview\.html/i,
        out: 'ecom/samples/screenshots/real-llm-s1-web.png',
      },
      {
        id: 3,
        titleSnippet: '[实测3]',
        deliverableBtn: /amazon-preview\.html/i,
        out: 'ecom/samples/screenshots/real-llm-s3-web.png',
      },
    ]
    await page.getByText('[实测3]', { exact: false }).first().waitFor({ state: 'visible', timeout: 25_000 })
    for (const t of targets) {
      const showMore = page.getByText('显示更多', { exact: false }).first()
      if (
        !(await page
          .getByText(t.titleSnippet, { exact: false })
          .first()
          .isVisible()
          .catch(() => false))
      ) {
        if (await showMore.isVisible().catch(() => false)) {
          await showMore.click()
          await page.waitForTimeout(600)
        }
      }
      const sessionBtn = page.getByText(t.titleSnippet, { exact: false }).first()
      try {
        await sessionBtn.waitFor({ state: 'visible', timeout: 20_000 })
        await sessionBtn.click()
        const delivGroup = page.getByTestId('turn-deliverables').last()
        await delivGroup.waitFor({ state: 'attached', timeout: 20_000 })
        await delivGroup.scrollIntoViewIfNeeded()
        const delivBtn = delivGroup.getByRole('button', { name: t.deliverableBtn }).first()
        await delivBtn.waitFor({ state: 'visible', timeout: 10_000 })
        await delivBtn.click()
        await page.locator('#workbench-right iframe').first().waitFor({ state: 'visible', timeout: 15_000 })
        await page.waitForTimeout(800)
        await page.screenshot({ path: join(ROOT, t.out), animations: 'disabled' })
        webScreenshots[`scenario${t.id}`] = t.out
        console.log(`Captured live Web UI screenshot for Scenario ${t.id} -> ${t.out}`)
      } catch (err) {
        console.log(`Could not capture live Web UI for Scenario ${t.id}:`, err.message)
      }
    }
    await webCtx.close()
  }
} finally {
  await browser.close()
}

const scenariosReport = SESSIONS.map((s) => {
  const trace = summarizeExport(s.sessionId)
  const draft = readDraftState(s.draftId)
  return {
    id: s.id,
    scenarioType: s.scenarioType,
    sessionId: s.sessionId,
    title: s.title,
    draftId: s.draftId,
    ...trace,
    draft,
    pdpUiAudit: pdpAudits[s.draftId] ?? null,
    liveWebScreenshot: webScreenshots[`scenario${s.id}`] ?? null,
  }
})

const report = {
  generatedAt: new Date().toISOString(),
  nodeVersion: process.version,
  liveWebUrl: liveUrl,
  liveWebReachable: webListening,
  model: scenariosReport.find((s) => s.modelUsed)?.modelUsed ?? null,
  route: scenariosReport.find((s) => s.routeUsed)?.routeUsed ?? null,
  scenarios: scenariosReport,
}

writeFileSync(REPORT_PATH, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
console.log('Wrote consolidated report:', REPORT_PATH)
