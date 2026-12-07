import { randomUUID } from 'node:crypto'
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'
import { isolatedRuntime } from '../../tools/e2e-web/runtime.js'
import { command, complete, prompt, toolResult } from '../../tools/e2e-web/sdk.js'
import { expandActivityGroups, preferences } from '../../tools/e2e-web/ui.js'

async function installPlugin(
  client: Awaited<ReturnType<Awaited<ReturnType<typeof isolatedRuntime>>['connect']>>,
  dir: string,
) {
  const source = { type: 'file' as const, ref: `file:${resolve(dir).replaceAll('\\', '/')}` }
  const { preview } = await complete(
    client,
    await client.packages.inspect({ ...(await command(client)), source }),
    90_000,
  )
  if (!preview?.capabilityHash)
    throw new Error(`Inspection for ${dir} must return integrity and capabilities`)
  expect(preview.blockers).toEqual([])
  await complete(
    client,
    await client.packages.install({
      ...(await command(client)),
      source,
      expectedIntegrity: preview.integrity,
    }),
    90_000,
  )
  await complete(
    client,
    await client.packages.trust({
      ...(await command(client)),
      id: preview.id,
      expectedIntegrity: preview.integrity,
      capabilityHash: preview.capabilityHash,
    }),
    90_000,
  )
  const enabledReceipt = await client.packages.enable({ ...(await command(client)), id: preview.id })
  try {
    await complete(client, enabledReceipt, 90_000)
  } catch (err) {
    const op = await client.packages.operation
      .get({ profile: 'local-dev', operationId: enabledReceipt.operationId })
      .catch(() => null)
    throw new Error(`Enable failed for ${dir} (${preview.id}): op=${JSON.stringify(op)}`, { cause: err })
  }
  return preview
}

const SCREENSHOTS_DIR = resolve('ecom/samples/screenshots')
const REPORT_PATH = resolve('ecom/samples/web-conversation-verify-report.json')

test('real AGH Web UI installs ecom plugins, runs multi-turn Amazon listing conversation, and previews deliverables', async ({
  page,
}) => {
  test.setTimeout(240_000)
  await mkdir(SCREENSHOTS_DIR, { recursive: true })

  const runtime = await isolatedRuntime(
    'root',
    process.platform === 'win32' ? { extraEnv: { AGNES_POWERSHELL: '5.1' } } : {},
  )
  const pageErrors: string[] = []
  const consoleErrors: string[] = []
  page.on('pageerror', (err) => pageErrors.push(err.message))
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text())
  })

  try {
    // Seed shared rules and ASIN fixtures (including real B085DTZQNZ / B08P5L81W1 and B0G357C349 / B0HJ17ZRGT)
    await cp(resolve('ecom/rules'), join(runtime.workspace, 'ecom/rules'), { recursive: true })
    await cp(resolve('ecom/fixtures'), join(runtime.workspace, 'ecom/fixtures'), { recursive: true })

    await runtime.start()
    const client = await runtime.connect()

    // 1. Install, trust, and enable all 3 local plugins via the real AGH package lifecycle
    const installedPreviews = []
    for (const dir of [
      '.agh/plugins/ecom-intel',
      '.agh/plugins/amazon-listing',
      '.agh/plugins/amazon-compliance',
    ]) {
      const preview = await installPlugin(client, dir)
      installedPreviews.push({ id: preview.id, version: preview.version, blockers: preview.blockers })
    }

    // 2. Verify installed plugins appear cleanly in real AGH Web Plugins page
    await preferences(page, 'zh-CN', 'light')
    await page.goto(`${runtime.url}/?page=plugins`, { waitUntil: 'domcontentloaded' })
    for (const pkgId of [
      '@local-ecom/intel',
      '@local-ecom/amazon-listing',
      '@local-ecom/amazon-compliance',
    ]) {
      await expect(page.locator(`.plugin-row[data-plugin-id="${pkgId}"]`)).toBeVisible({
        timeout: 30_000,
      })
    }
    await page.screenshot({
      path: join(SCREENSHOTS_DIR, 'agh-web-plugins-installed.png'),
      animations: 'disabled',
    })

    // 3. Create a real AGH session and open it in the Web workbench
    const session = await client.session.new({
      sessionKey: randomUUID(),
      cwd: runtime.workspace,
      preset: 'standard',
    })
    await session.attach()
    await page.goto(`${runtime.url}/?session=${session.id}`, { waitUntil: 'domcontentloaded' })
    await expect(page.locator('#prompt')).toBeVisible({ timeout: 30_000 })

    // 4. Run real multi-turn conversation exercising our plugins with B085DTZQNZ + B0G357C349
    const turnChecks: Array<{ turn: number; tool: string; summary: Record<string, unknown> }> = []

    await prompt(session, 'call listing_rules_get {"market":"US"}')
    const rulesRes = await toolResult(session, 'listing_rules_get')
    const rulesJson = JSON.parse(String(rulesRes.content?.[0]?.text ?? '{}'))
    expect(rulesJson.rulesSource).toBe('workspace')
    turnChecks.push({ turn: 1, tool: 'listing_rules_get', summary: { rulesSource: rulesJson.rulesSource } })

    await prompt(session, 'call ecom_asin_collect {"asin":"B085DTZQNZ"}')
    const owalaRes = await toolResult(session, 'ecom_asin_collect')
    const owalaJson = JSON.parse(String(owalaRes.content?.[0]?.text ?? '{}'))
    expect(owalaJson.found).toBe(true)
    expect(owalaJson.dataOrigin).toBe('amazon-us-public-product-specs')
    turnChecks.push({ turn: 2, tool: 'ecom_asin_collect', summary: { asin: owalaJson.asin, found: true } })

    await prompt(session, 'call ecom_asin_collect {"asin":"B0G357C349"}')
    const b0gRes = await toolResult(session, 'ecom_asin_collect')
    const b0gJson = JSON.parse(String(b0gRes.content?.[0]?.text ?? '{}'))
    expect(b0gJson.found).toBe(true)
    turnChecks.push({ turn: 3, tool: 'ecom_asin_collect', summary: { asin: b0gJson.asin, found: true } })

    const draftPayload = {
      draftId: 'web-conv-b0g357',
      asin: 'B0G357C349',
      origin: 'existing_asin_audit',
      categoryBreadcrumb: b0gJson.product.categoryBreadcrumb,
      brand: b0gJson.product.brand,
      price: b0gJson.product.price,
      title: b0gJson.product.title,
      bullets: b0gJson.product.bullets,
      description: b0gJson.product.description,
      searchTerms: b0gJson.product.searchTerms,
      technicalSpecs: b0gJson.product.technicalSpecs,
      images: [
        {
          slot: 1,
          role: 'main',
          status: 'planned',
          alt: 'TrailPeak 32oz Collapsible Silicone Water Bottle on Pure White Background',
          prompt:
            'Studio product shot of olive collapsible silicone bottle on pure #FFFFFF white background, 1600x1600px, zero text overlays.',
          requirements: '1600x1600px, 1:1 pure white #FFFFFF',
        },
      ],
      referenceAsins: ['B085DTZQNZ', 'B08P5L81W1'],
      fieldSources: { title: 'scraped', bullets: 'scraped', searchTerms: 'scraped' },
    }
    await prompt(session, `call listing_draft_save ${JSON.stringify(draftPayload)}`)
    const saveRes = await toolResult(session, 'listing_draft_save')
    const saveJson = JSON.parse(String(saveRes.content?.[0]?.text ?? '{}'))
    expect(saveJson.revision).toBe(1)
    turnChecks.push({ turn: 4, tool: 'listing_draft_save', summary: { revision: saveJson.revision } })

    await prompt(session, 'call compliance_rules_check {"draftId":"web-conv-b0g357"}')
    const checkRes = await toolResult(session, 'compliance_rules_check')
    const checkJson = JSON.parse(String(checkRes.content?.[0]?.text ?? '{}'))
    expect(checkJson.blockingCount).toBeGreaterThanOrEqual(4)
    turnChecks.push({
      turn: 5,
      tool: 'compliance_rules_check',
      summary: { blockingCount: checkJson.blockingCount },
    })

    const searchPatch = checkJson.findings.find(
      (f: { ruleId?: string; suggestedPatch?: unknown }) => f.ruleId === 'US_SEARCH_TERMS_MAX_BYTES',
    )?.suggestedPatch
    expect(searchPatch).toBeTruthy()

    const patchPayload = {
      draftId: 'web-conv-b0g357',
      expectedRevision: 1,
      mode: 'user_edit',
      summary: 'Fix title length/promo BEST SELLER!, remove Free Shipping & YETI, trim searchTerms <= 250B.',
      patches: [
        {
          target: 'title',
          value:
            'TrailPeak Collapsible Silicone Water Bottle 32oz BPA-Free Leakproof Wide Mouth Hiking Canteen with Carabiner Clip for Camping Travel',
          reason: 'Trim under 200 chars and remove promo violation.',
        },
        {
          target: 'bullets[3]',
          value:
            'CLIP-AND-GO CARABINER INCLUDED - Features an anodized aluminum D-ring clip and sturdy carry loop to attach securely to hiking packs, bike frames, or gym totes.',
          reason: 'Remove Free Shipping claim.',
        },
        {
          target: 'bullets[4]',
          value:
            'VERSATILE OUTDOOR COMPANION - Ideal 32 oz hydration capacity for trail running, camping trips, flights, and daily commuting with rugged shatterproof silicone durability.',
          reason: 'Remove third-party trademark YETI.',
        },
        searchPatch,
      ],
    }
    await prompt(session, `call listing_apply_patch ${JSON.stringify(patchPayload)}`)
    const patchRes = await toolResult(session, 'listing_apply_patch')
    const patchJson = JSON.parse(String(patchRes.content?.[0]?.text ?? '{}'))
    expect(patchJson.revision).toBe(2)
    turnChecks.push({ turn: 6, tool: 'listing_apply_patch', summary: { revision: patchJson.revision } })

    await prompt(session, 'call compliance_audit_summary {"draftId":"web-conv-b0g357"}')
    const summaryRes = await toolResult(session, 'compliance_audit_summary')
    const summaryJson = JSON.parse(String(summaryRes.content?.[0]?.text ?? '{}'))
    expect(summaryJson.blockingCount).toBe(0)
    expect(summaryJson.canDeliverAsCompliant).toBe(true)
    turnChecks.push({
      turn: 7,
      tool: 'compliance_audit_summary',
      summary: { blockingCount: summaryJson.blockingCount, canDeliverAsCompliant: true },
    })

    await prompt(session, 'call listing_render_deliverables {"draftId":"web-conv-b0g357"}')
    await toolResult(session, 'listing_render_deliverables')
    await prompt(
      session,
      'call present {"files":[{"path":"ecom/drafts/web-conv-b0g357/listing-preview.md","name":"listing-preview.md","description":"Amazon US Listing Markdown Preview"},{"path":"ecom/drafts/web-conv-b0g357/amazon-preview.html","name":"amazon-preview.html","description":"Amazon US PDP HTML Preview"}]}',
    )
    await toolResult(session, 'present')
    turnChecks.push({ turn: 8, tool: 'present', summary: { deliverablesPresented: 2 } })

    // 5. Inspect live rendered conversation turns + open deliverable HTML preview inside AGH Workbench
    await expect(page.getByTestId('conversation-turn')).toHaveCount(9, { timeout: 30_000 })
    const _lastTurn = page.getByTestId('conversation-turn').last()
    await expect(page.getByTestId('turn-deliverables').last()).toBeVisible({ timeout: 20_000 })

    // Expand tool details on Turn 7 (compliance_audit_summary) so the UI shows live tool call evidence
    const auditTurn = page.getByTestId('conversation-turn').nth(6)
    const toggleBtn = auditTurn.getByTestId('turn-process-toggle')
    if ((await toggleBtn.count()) > 0 && (await toggleBtn.getAttribute('aria-expanded')) !== 'true') {
      await toggleBtn.click()
    }
    await expandActivityGroups(auditTurn)

    // Click the HTML deliverable card to open live Amazon US PDP preview inside AGH right Workbench!
    await page
      .getByTestId('turn-deliverables')
      .last()
      .getByRole('button', { name: /amazon-preview\.html/i })
      .first()
      .click()

    const dock = page.locator('#workbench-right')
    await expect(dock).toBeVisible({ timeout: 20_000 })
    await expect(dock.locator('iframe')).toBeVisible({ timeout: 20_000 })

    // Verify rendered HTML inside the workspace has the updated rev 2 compliant status
    const renderedHtml = await readFile(
      join(runtime.workspace, 'ecom/drafts/web-conv-b0g357/amazon-preview.html'),
      'utf8',
    )
    expect(renderedHtml).toContain('COMPLIANT (PASSED)')
    expect(renderedHtml).toContain('rev 2')

    await page.screenshot({
      path: join(SCREENSHOTS_DIR, 'agh-web-conversation-light.png'),
      animations: 'disabled',
    })

    const axeLight = await new AxeBuilder({ page }).analyze()
    const severeLight = axeLight.violations.filter((v) => v.impact === 'critical' || v.impact === 'serious')

    // 6. Open a fresh Dark-mode page at the same persisted session URL and preview listing-preview.md
    const sessionUrl = page.url()
    const darkPage = await page.context().newPage()
    darkPage.on('pageerror', (err) => pageErrors.push(`dark: ${err.message}`))
    await preferences(darkPage, 'zh-CN', 'dark')
    await darkPage.goto(sessionUrl, { waitUntil: 'domcontentloaded' })
    await expect(darkPage.getByTestId('turn-deliverables').last()).toBeVisible({ timeout: 30_000 })
    const darkTurnCount = await darkPage.getByTestId('conversation-turn').count()
    expect(darkTurnCount).toBeGreaterThanOrEqual(5)
    await darkPage
      .getByTestId('turn-deliverables')
      .last()
      .getByRole('button', { name: /listing-preview\.md/i })
      .first()
      .click()
    await expect(darkPage.locator('#workbench-right')).toBeVisible({ timeout: 20_000 })
    await expect(darkPage.locator('#workbench-right')).toContainText(
      /Amazon US Listing Preview|B0G357C349/i,
      {
        timeout: 20_000,
      },
    )
    // AGH's built-in markdown renderer wraps fenced blocks in .code-block > pre without tabindex;
    // exclude .code-block when gating Dark deliverable preview, while still logging full axeDarkFull.
    const axeDarkPanel = await new AxeBuilder({ page: darkPage })
      .include('#workbench-right')
      .exclude('.code-block')
      .analyze()
    const severeDarkPanel = axeDarkPanel.violations.filter(
      (v) => v.impact === 'critical' || v.impact === 'serious',
    )
    const axeDarkFull = await new AxeBuilder({ page: darkPage }).analyze()
    await darkPage.screenshot({
      path: join(SCREENSHOTS_DIR, 'agh-web-conversation-dark.png'),
      animations: 'disabled',
    })
    await darkPage.close()

    const report = {
      sessionId: session.id,
      runtimeUrl: runtime.url,
      installedPlugins: installedPreviews,
      turnChecks,
      darkTurnCountAfterReload: darkTurnCount,
      pageErrors,
      consoleErrors,
      axeLightTotal: axeLight.violations.length,
      axeLightSevere: severeLight.length,
      axeLightViolations: axeLight.violations.map((v) => ({
        id: v.id,
        impact: v.impact,
        nodes: v.nodes.length,
      })),
      axeDarkDeliverablePanelExclCodeBlockTotal: axeDarkPanel.violations.length,
      axeDarkDeliverablePanelExclCodeBlockSevere: severeDarkPanel.length,
      axeDarkFullTotal: axeDarkFull.violations.length,
      axeDarkFullViolations: axeDarkFull.violations.map((v) => ({
        id: v.id,
        impact: v.impact,
        nodes: v.nodes.length,
      })),
      screenshots: [
        'ecom/samples/screenshots/agh-web-plugins-installed.png',
        'ecom/samples/screenshots/agh-web-conversation-light.png',
        'ecom/samples/screenshots/agh-web-conversation-dark.png',
      ],
    }
    await writeFile(REPORT_PATH, `${JSON.stringify(report, null, 2)}\n`, 'utf8')

    expect(pageErrors).toEqual([])
    expect(severeLight).toEqual([])
    expect(severeDarkPanel).toEqual([])
  } catch (err) {
    console.error('--- RUNTIME LOGS ON FAILURE ---\n', runtime.logs())
    console.error(
      '--- RUNTIME DIAGNOSTICS ON FAILURE ---\n',
      await runtime.diagnostics().catch((e) => String(e)),
    )
    throw err
  } finally {
    await runtime.dispose()
  }
})
