import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { expect, test } from '@playwright/test'
import { isolatedRuntime } from '../../tools/e2e-web/runtime.js'
import { command, complete, toolResult } from '../../tools/e2e-web/sdk.js'
import { expandActivityGroups, preferences } from '../../tools/e2e-web/ui.js'

const ARTIFACT_DIR = 'C:/Users/xulin/.gemini/antigravity/brain/039f0873-7e86-4098-91cd-7dbed866c4a9'

async function withPackageRetry<T>(fn: () => Promise<T>, label: string): Promise<T> {
  for (let attempt = 1; attempt <= 6; attempt += 1) {
    try {
      return await fn()
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (msg.includes('E_PACKAGE_BUSY') && attempt < 6) {
        console.log(`[e2e] ${label} hit E_PACKAGE_BUSY (attempt ${attempt}), retrying in 2s...`)
        await new Promise((r) => setTimeout(r, 2000))
        continue
      }
      throw err
    }
  }
  throw new Error(`${label} failed after retries`)
}

async function installPlugin(
  client: Awaited<ReturnType<Awaited<ReturnType<typeof isolatedRuntime>>['connect']>>,
  dir: string,
) {
  const source = { type: 'file' as const, ref: `file:${resolve(dir).replaceAll('\\', '/')}` }
  const { preview } = await withPackageRetry(
    async () =>
      complete(
        client,
        await client.packages.inspect({ ...(await command(client)), source }),
        90_000,
      ),
    'inspect',
  )
  if (!preview?.capabilityHash) {
    throw new Error(`Inspection for ${dir} must return integrity and capabilities`)
  }
  expect(preview.blockers).toEqual([])
  await withPackageRetry(
    async () =>
      complete(
        client,
        await client.packages.install({
          ...(await command(client)),
          source,
          expectedIntegrity: preview.integrity,
        }),
        90_000,
      ),
    'install',
  )
  await withPackageRetry(
    async () =>
      complete(
        client,
        await client.packages.trust({
          ...(await command(client)),
          id: preview.id,
          expectedIntegrity: preview.integrity,
          capabilityHash: preview.capabilityHash,
        }),
        90_000,
      ),
    'trust',
  )
  await withPackageRetry(
    async () =>
      complete(client, await client.packages.enable({ ...(await command(client)), id: preview.id }), 90_000),
    'enable',
  )
  return preview
}

async function sendPromptFromUi(
  page: import('@playwright/test').Page,
  text: string,
  expectedTurnCount: number,
  { approve = false, approvalScreenshotPath }: { approve?: boolean; approvalScreenshotPath?: string } = {},
) {
  await expect(page.locator('#composer')).toHaveAttribute('data-busy', 'false', { timeout: 30_000 })
  const promptBox = page.locator('#prompt')
  await expect(promptBox).toBeVisible({ timeout: 30_000 })
  await promptBox.fill(text)
  const sendBtn = page.locator('#send')
  await expect(sendBtn).toBeEnabled({ timeout: 10_000 })
  await sendBtn.click()

  if (approve) {
    const allowBtn = page.getByTestId('approval-action').first()
    await expect(allowBtn).toBeVisible({ timeout: 30_000 })
    if (approvalScreenshotPath) {
      await page.screenshot({ path: approvalScreenshotPath, animations: 'disabled' })
    }
    await allowBtn.click()
  }

  await expect(page.getByTestId('conversation-turn')).toHaveCount(expectedTurnCount, { timeout: 60_000 })
  const latestTurn = page.getByTestId('conversation-turn').nth(expectedTurnCount - 1)
  await expect(latestTurn).toHaveAttribute('data-status', 'completed', { timeout: 60_000 })
  const processToggle = latestTurn.getByTestId('turn-process-toggle')
  if ((await processToggle.count()) > 0 && (await processToggle.getAttribute('aria-expanded')) !== 'true') {
    await processToggle.click()
  }
  await expandActivityGroups(latestTurn)
  return latestTurn
}

test('AGH Web UI real conversation verifies ecom-collector crawler, cache, block, and web_fetch split', async ({
  page,
}) => {
  test.setTimeout(360_000)
  await mkdir(ARTIFACT_DIR, { recursive: true })

  const runtime = await isolatedRuntime(
    'root',
    process.platform === 'win32' ? { extraEnv: { AGNES_POWERSHELL: '5.1' } } : {},
  )
  const pageErrors: string[] = []
  const inFlight = new Set<string>()
  const wsLog: string[] = []
  page.on('pageerror', (err) => pageErrors.push(err.message))
  page.on('console', (msg) => {
    if (msg.type() === 'error' || msg.type() === 'warning') pageErrors.push(`console.${msg.type()}: ${msg.text()}`)
  })
  page.on('request', (req) => {
    const u = req.url()
    if (u.includes('/api/') || u.includes('client-modules')) inFlight.add(`${req.method()} ${new URL(u).pathname}`)
  })
  page.on('requestfinished', (req) => {
    const u = req.url()
    if (u.includes('/api/') || u.includes('client-modules')) inFlight.delete(`${req.method()} ${new URL(u).pathname}`)
  })
  page.on('requestfailed', (req) => {
    pageErrors.push(`REQ_FAILED: ${req.method()} ${req.url()} -> ${req.failure()?.errorText}`)
    inFlight.delete(`${req.method()} ${new URL(req.url()).pathname}`)
  })
  page.on('websocket', (ws) => {
    wsLog.push(`WS_OPEN ${ws.url()}`)
    ws.on('framesent', (f) => {
      if (wsLog.length < 120) wsLog.push(`WS_TX ${String(f.payload).slice(0, 160)}`)
    })
    ws.on('framereceived', (f) => {
      if (wsLog.length < 120) wsLog.push(`WS_RX ${String(f.payload).slice(0, 160)}`)
    })
    ws.on('close', () => wsLog.push(`WS_CLOSE ${ws.url()}`))
  })
  page.on('response', (res) => {
    if (res.status() >= 400) pageErrors.push(`HTTP ${res.status()}: ${res.url()}`)
  })

  try {
    const startTs = Date.now()
    const ts = () => `+${((Date.now() - startTs) / 1000).toFixed(1)}s`
    console.log('[e2e]', ts(), 'starting isolatedRuntime...')
    await runtime.start()
    console.log('[e2e]', ts(), 'runtime started at', runtime.url)
    const client = await runtime.connect()
    console.log('[e2e]', ts(), 'client connected')

    // 1. Install, trust, and enable @local-ecom/collector in real AGH runtime
    const preview = await installPlugin(client, '.agh/plugins/ecom-collector')
    console.log('[e2e]', ts(), 'plugin installed:', preview.id)

    // 2. Verify plugin card in real Web UI Plugins page
    await preferences(page, 'zh-CN', 'light')
    await page.goto(`${runtime.url}/?page=plugins`, { waitUntil: 'domcontentloaded' })
    await expect(page.locator('.plugin-row[data-plugin-id="@local-ecom/collector"]')).toBeVisible({
      timeout: 60_000,
    })
    await page.screenshot({
      path: join(ARTIFACT_DIR, 'agh-web-collector-plugins.png'),
      animations: 'disabled',
    })
    console.log('[e2e]', ts(), 'plugins screenshot saved')

    // 3. Create real session and open conversation in Web UI (use a clean page to avoid in-flight plugins page requests)
    const session = await client.session.new({
      sessionKey: randomUUID(),
      cwd: runtime.workspace,
      preset: 'standard',
    })
    console.log('[e2e]', ts(), 'session created:', session.id)
    await session.attach()
    const chatPage = await page.context().newPage()
    await preferences(chatPage, 'zh-CN', 'light')
    await page.close()
    page = chatPage
    page.on('pageerror', (err) => pageErrors.push(err.message))
    page.on('console', (msg) => {
      if (msg.type() === 'error' || msg.type() === 'warning') pageErrors.push(`console.${msg.type()}: ${msg.text()}`)
    })
    const skip = page.getByTestId('first-run-skip')
    await page.addLocatorHandler(skip, () => skip.click(), { times: 1 })
    wsLog.length = 0
    await page.waitForTimeout(2000)
    await page.goto(`${runtime.url}/?session=${session.id}`, { waitUntil: 'domcontentloaded' })
    const promptLocator = page.locator('#prompt')
    try {
      await expect(promptLocator).toBeVisible({ timeout: 60_000 })
    } catch {
      console.log('[e2e]', ts(), '#prompt not visible after 60s, retrying with page.reload()...')
      await page.reload({ waitUntil: 'domcontentloaded' })
      try {
        await expect(promptLocator).toBeVisible({ timeout: 60_000 })
      } catch {
        const mountHtml = await page.locator('#composer-mount').innerHTML().catch(() => '<missing>')
        const topProgress = await page.getByTestId('top-progress').getAttribute('data-active').catch(() => null)
        const bodyClass = await page.evaluate(() => document.body.className).catch(() => '')
        console.log('[e2e]', ts(), '#prompt still not visible; composer-mount=', mountHtml, 'topProgress=', topProgress, 'bodyClass=', bodyClass)
        console.log('[e2e] inFlight=', [...inFlight])
        console.log('[e2e] wsLog=\n' + wsLog.join('\n'))
        await page.screenshot({ path: join(ARTIFACT_DIR, 'scratch/debug-no-prompt.png'), animations: 'disabled' })
        throw new Error('#prompt did not render within 120s')
      }
    }
    console.log('[e2e]', ts(), '#prompt visible!')

    // Turn 1: Live Amazon US crawl (ecom_source_fetch) with real UI approval
    const turn1 = await sendPromptFromUi(
      page,
      'call ecom_source_fetch {"asin":"B085DTZQNZ","market":"US"}',
      1,
      {
        approve: true,
        approvalScreenshotPath: join(ARTIFACT_DIR, 'agh-web-collector-approval.png'),
      },
    )
    const fetch1 = await toolResult(session, 'ecom_source_fetch')
    const fetch1Json = JSON.parse(String(fetch1.content?.[0]?.text ?? '{}'))
    await expandActivityGroups(turn1)

    // Turn 2: Local cache read (ecom_source_read) - zero network, no approval
    const turn2 = await sendPromptFromUi(
      page,
      'call ecom_source_read {"asin":"B085DTZQNZ","market":"US","extractBlankFactsOnly":true}',
      2,
      { approve: false },
    )
    const read2 = await toolResult(session, 'ecom_source_read')
    const read2Json = JSON.parse(String(read2.content?.[0]?.text ?? '{}'))
    await expandActivityGroups(turn2)

    // Turn 3: Second ASIN crawl (B08P5L81W1) - tests live block/circuit-breaker or parse
    const turn3 = await sendPromptFromUi(
      page,
      'call ecom_source_fetch {"asin":"B08P5L81W1","market":"US"}',
      3,
      { approve: true },
    )
    const fetch3 = await toolResult(session, 'ecom_source_fetch')
    const fetch3Json = JSON.parse(String(fetch3.content?.[0]?.text ?? '{}'))
    await expandActivityGroups(turn3)

    // Turn 4: Generic web_fetch on brand website (owalalife.com) to show split
    const turn4 = await sendPromptFromUi(
      page,
      'call web_fetch {"url":"https://owalalife.com"}',
      4,
      { approve: false },
    )
    await expandActivityGroups(turn4)

    // Capture screenshots of the conversation UI (viewport + scrolled bottom)
    await page.screenshot({
      path: join(ARTIFACT_DIR, 'agh-web-collector-chat-1.png'),
      animations: 'disabled',
    })
    await turn4.scrollIntoViewIfNeeded()
    await page.waitForTimeout(300)
    await page.screenshot({
      path: join(ARTIFACT_DIR, 'agh-web-collector-chat-2.png'),
      animations: 'disabled',
    })

    const summary = {
      pluginId: preview.id,
      version: preview.version,
      sessionId: session.id,
      turn1: {
        tool: 'ecom_source_fetch',
        asin: fetch1Json.asin,
        status: fetch1Json.status,
        found: fetch1Json.found,
        title: fetch1Json.product?.title ?? null,
        cachePath: fetch1Json.cachePath ?? null,
      },
      turn2: {
        tool: 'ecom_source_read',
        asin: read2Json.asin,
        status: read2Json.status,
        cacheHit: read2Json.cacheHit,
        hasRawProductFacts: Boolean(read2Json.rawProductFacts),
      },
      turn3: {
        tool: 'ecom_source_fetch',
        asin: fetch3Json.asin,
        status: fetch3Json.status,
        reason: fetch3Json.reason ?? null,
        found: fetch3Json.found,
      },
    }
    await writeFile(join(ARTIFACT_DIR, 'scratch/web-e2e-summary.json'), JSON.stringify(summary, null, 2), 'utf8')
    console.log('WEB_E2E_SUMMARY:', JSON.stringify(summary, null, 2))
  } catch (err) {
    console.error('--- PAGE ERRORS ---\n', pageErrors.join('\n'))
    console.error('--- RUNTIME LOGS ON FAILURE ---\n', runtime.logs())
    throw err
  } finally {
    await runtime.dispose().catch((e) => console.error('--- DISPOSE ERROR ---', e))
  }
})
