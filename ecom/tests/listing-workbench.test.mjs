import { cp, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createPluginTestHost, createPluginTestRegistration } from '@agnes/host/author-testkit'
import { discoverLocalPlugins, localPluginRoots, stageLocalPlugin } from '@agnes/package-manager'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createImageEditHandoff,
  DEFAULT_VISUAL_WORKBENCH_PANEL_ID,
  HANDOFF_IMAGE_EDIT_SCHEMA,
  HANDOFF_IMAGE_RESULT_SCHEMA,
  isSafeWorkspaceRelativePath,
  LISTING_WORKBENCH_PANEL_ID,
  openVisualWorkbench,
  parseImageResultHandoff,
} from '../../.agh/plugins/amazon-listing/client/handoff.js'
import { main as listingMain } from '../../.agh/plugins/amazon-listing/index.mjs'
import { inspectStaged } from '../../packages/package-manager/src/inspect.ts'
import { createWorkspaceFs, LISTING_DIR, REPO_ROOT } from './harness.mjs'

const cleanups = []
afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()()
  }
})

async function createSampleWorkspace() {
  const dir = await mkdtemp(join(tmpdir(), 'agnes-wb-ws-'))
  cleanups.push(() => rm(dir, { recursive: true, force: true }))
  await mkdir(join(dir, 'ecom'), { recursive: true })
  await cp(join(REPO_ROOT, 'ecom/rules'), join(dir, 'ecom/rules'), { recursive: true })
  await cp(join(REPO_ROOT, 'ecom/fixtures'), join(dir, 'ecom/fixtures'), { recursive: true })
  await cp(
    join(REPO_ROOT, 'ecom/samples/B0G357C349-audit-optimized'),
    join(dir, 'ecom/drafts/B0G357C349-audit-optimized'),
    { recursive: true },
  )
  await cp(
    join(REPO_ROOT, 'ecom/samples/escalation-2rounds-demo'),
    join(dir, 'ecom/drafts/escalation-2rounds-demo'),
    { recursive: true },
  )
  return dir
}

describe('Listing Product Workbench Backend Services, Handoff Protocol & Package Inspection', () => {
  it('registers all 4 workbench services and executes list, read, check, and idempotent user_edit patch', async () => {
    const wsDir = await createSampleWorkspace()
    const wsFs = createWorkspaceFs(wsDir)
    const pkgJson = JSON.parse(await readFile(join(LISTING_DIR, 'package.json'), 'utf8'))
    const bridge = createPluginTestRegistration({
      describePackage: () => ({
        version: pkgJson.version,
        integrity: 'sha256-test',
        declaredCapabilities: pkgJson.agnes.plugins[0].capabilities,
      }),
    })

    const host = await createPluginTestHost(listingMain, {
      packageDir: LISTING_DIR,
      registration: bridge,
      services: {
        skills: { register: () => () => {} },
      },
      context: { fs: wsFs },
    })
    cleanups.push(() => host.dispose())

    const resolveSvc = (name) => {
      const binding = bridge.serviceRegistry.binding([name])
      expect(binding).toBeTruthy()
      const entry = bridge.serviceRegistry.resolve(binding.extension, name)
      expect(entry).toBeTruthy()
      return entry
    }

    const listEntry = resolveSvc('listing.draft.list')
    const readEntry = resolveSvc('listing.draft.read')
    const checkEntry = resolveSvc('listing.draft.check')
    const patchEntry = resolveSvc('listing.draft.patch')

    const ac = new AbortController()
    const makeServiceCtx = (opId) => ({
      fs: wsFs,
      cwd: wsDir,
      session: { workspaceRoot: wsDir },
      signal: ac.signal,
      ...(opId ? { admission: { operationId: opId } } : {}),
    })

    // 1. List drafts
    expect(listEntry.input({})).toBe(true)
    const listRes = await listEntry.handler({}, makeServiceCtx())
    expect(listEntry.output(listRes)).toBe(true)
    expect(listRes.drafts.map((d) => d.draftId).sort()).toEqual([
      'B0G357C349-audit-optimized',
      'escalation-2rounds-demo',
    ])

    // 2. Read blocked draft
    const readInput = { draftId: 'escalation-2rounds-demo' }
    expect(readEntry.input(readInput)).toBe(true)
    const readBlocked = await readEntry.handler(readInput, makeServiceCtx())
    expect(readEntry.output(readBlocked)).toBe(true)
    expect(readBlocked.draft.revision).toBe(3)
    expect(readBlocked.draft.autoFixRound).toBe(2)
    expect(readBlocked.quickCheck.blockingCount).toBeGreaterThanOrEqual(1)
    expect(readBlocked.previewHtml).toContain('CrestFlow')

    // 3. Patch via user_edit service (must NOT increment autoFixRound; must persist to disk)
    const patchInput = {
      draftId: 'escalation-2rounds-demo',
      expectedRevision: 3,
      summary: 'User fixed promotional phrase in workbench',
      patches: [
        {
          target: 'title',
          value: 'CrestFlow Collapsible Silicone Water Bottle 32oz Travel Canteen',
          reason: 'Apply compliance fix (US_PROHIBITED_PROMOTIONAL)',
        },
      ],
    }
    expect(patchEntry.input(patchInput)).toBe(true)
    const patched = await patchEntry.handler(patchInput, makeServiceCtx('op-fix-1'))
    expect(patchEntry.output(patched)).toBe(true)
    expect(patched.revision).toBe(4)
    expect(patched.autoFixRound).toBe(2)
    expect(patched.quickCheck.blockingCount).toBe(0)

    const persisted = JSON.parse(
      await readFile(join(wsDir, 'ecom/drafts/escalation-2rounds-demo/draft.json'), 'utf8'),
    )
    expect(persisted.revision).toBe(4)
    expect(persisted.revisionHistory.at(-1).mode).toBe('user_edit')

    // 4. Idempotent retry with same operationId returns cached result even though rev is now 4
    const replayed = await patchEntry.handler(
      {
        draftId: 'escalation-2rounds-demo',
        expectedRevision: 3,
        patches: [{ target: 'title', value: 'ignored on replay' }],
      },
      makeServiceCtx('op-fix-1'),
    )
    expect(replayed.revision).toBe(4)

    // 5. Stale expectedRevision with new operationId rejects cleanly
    await expect(
      patchEntry.handler(
        {
          draftId: 'escalation-2rounds-demo',
          expectedRevision: 3,
          patches: [{ target: 'price', value: '$19.99' }],
        },
        makeServiceCtx('op-stale-2'),
      ),
    ).rejects.toThrow(/REVISION_CONFLICT/)

    // 6. Quick image pixel checks: white passes, colored fails, lowres fails
    const whiteCheck = await checkEntry.handler(
      {
        candidateImages: [
          { slot: 1, role: 'main', status: 'generated', path: 'ecom/fixtures/images/main-white-1200.png' },
        ],
      },
      makeServiceCtx(),
    )
    expect(whiteCheck.blockingCount).toBe(0)
    expect(whiteCheck.inspectedImages[0].whiteBorderRatio).toBeGreaterThanOrEqual(0.88)

    const coloredCheck = await checkEntry.handler(
      {
        candidateImages: [
          { slot: 1, role: 'main', status: 'generated', path: 'ecom/fixtures/images/main-colored-1200.png' },
        ],
      },
      makeServiceCtx(),
    )
    expect(coloredCheck.blockingCount).toBe(1)
    expect(coloredCheck.findings[0].ruleId).toBe('US_MAIN_IMAGE_NOT_WHITE_BG')

    const lowresCheck = await checkEntry.handler(
      {
        candidateImages: [
          { slot: 1, role: 'main', status: 'generated', path: 'ecom/fixtures/images/lowres-500.png' },
        ],
      },
      makeServiceCtx(),
    )
    expect(lowresCheck.findings.some((f) => f.ruleId === 'US_IMAGE_LOW_RESOLUTION')).toBe(true)
  })

  it('validates minimal handoff protocol v1 encode/decode, traversal refusal, and L2/L0 openPanel behavior', () => {
    expect(isSafeWorkspaceRelativePath('ecom/drafts/d1/main.png')).toBe(true)
    expect(isSafeWorkspaceRelativePath('../secret.png')).toBe(false)
    expect(isSafeWorkspaceRelativePath('/etc/passwd')).toBe(false)
    expect(isSafeWorkspaceRelativePath('C:\\temp\\a.png')).toBe(false)

    const outbound = createImageEditHandoff({
      draftId: 'B0G357C349-audit-optimized',
      slotIndex: 0,
      expectedRevision: 2,
      imageSlot: { slot: 1, role: 'main', prompt: 'Olive bottle on pure white' },
      requestId: 'req-123',
    })
    expect(outbound.schema).toBe(HANDOFF_IMAGE_EDIT_SCHEMA)
    expect(outbound.returnTo.panelId).toBe(LISTING_WORKBENCH_PANEL_ID)
    expect(outbound.returnTo.context).toEqual({
      draftId: 'B0G357C349-audit-optimized',
      slotIndex: 0,
      expectedRevision: 2,
    })
    expect(outbound.hints.requirePureWhiteBg).toBe(true)

    const validInbound = parseImageResultHandoff({
      schema: HANDOFF_IMAGE_RESULT_SCHEMA,
      requestId: 'req-123',
      context: outbound.returnTo.context,
      result: {
        path: 'ecom/fixtures/images/main-white-1200.png',
        status: 'generated',
        width: 1200,
        height: 1200,
      },
    })
    expect(validInbound?.result.path).toBe('ecom/fixtures/images/main-white-1200.png')

    expect(
      parseImageResultHandoff({
        schema: HANDOFF_IMAGE_RESULT_SCHEMA,
        requestId: 'req-123',
        context: outbound.returnTo.context,
        result: { path: '../../escape.png', status: 'generated' },
      }),
    ).toBeNull()

    let captured = null
    const l2 = openVisualWorkbench(
      {
        openPanel(id, sel) {
          captured = { id, sel }
          return true
        },
      },
      undefined,
      outbound,
    )
    expect(l2).toEqual({ opened: true, mode: 'L2', targetPanelId: DEFAULT_VISUAL_WORKBENCH_PANEL_ID })
    expect(captured.id).toBe(DEFAULT_VISUAL_WORKBENCH_PANEL_ID)

    const l0 = openVisualWorkbench({ openPanel: () => false }, undefined, outbound)
    expect(l0).toEqual({ opened: false, mode: 'L0', targetPanelId: DEFAULT_VISUAL_WORKBENCH_PANEL_ID })
  })

  it('passes real @agnes/package-manager inspectStaged validation including clientDescriptors and services', async () => {
    const isolatedHome = await mkdtemp(join(tmpdir(), 'agnes-inspect-home-'))
    const isolatedStage = await mkdtemp(join(tmpdir(), 'agnes-inspect-stage-'))
    cleanups.push(async () => {
      await rm(isolatedHome, { recursive: true, force: true })
      await rm(isolatedStage, { recursive: true, force: true })
    })
    await mkdir(join(isolatedHome, 'plugins'), { recursive: true })
    const candidates = discoverLocalPlugins(localPluginRoots(isolatedHome, REPO_ROOT))
    const listingCand = candidates.find((c) => c.name === 'amazon-listing')
    expect(listingCand).toBeTruthy()

    const stageDir = join(isolatedStage, 'amazon-listing')
    const staged = stageLocalPlugin(listingCand, stageDir)

    const inspected = await inspectStaged({
      dir: stageDir,
      source: listingCand.source,
      fetched: {
        dir: stageDir,
        version: staged.pkg.version,
        license: staged.pkg.license,
        dependencies: staged.pkg.dependencies ?? {},
        integrity: staged.integrity,
      },
    })
    expect(inspected.preview.blockers).toEqual([])
    const clientContrib = inspected.preview.contributions.find((c) => c.kind === 'client')
    expect(clientContrib).toBeTruthy()
    expect(clientContrib.client.services).toEqual([
      'listing.draft.check',
      'listing.draft.list',
      'listing.draft.patch',
      'listing.draft.read',
    ])
    expect(clientContrib.client.publicConfig).toEqual({
      visualWorkbenchPanelId: 'design-view',
    })
  })

  it('supports highlights, a_plus image slots, and brief.json in workbench read & patch services', async () => {
    const wsDir = await createSampleWorkspace()
    const wsFs = createWorkspaceFs(wsDir)
    const pkgJson = JSON.parse(await readFile(join(LISTING_DIR, 'package.json'), 'utf8'))
    const bridge = createPluginTestRegistration({
      describePackage: () => ({
        version: pkgJson.version,
        integrity: 'sha256-test',
        declaredCapabilities: pkgJson.agnes.plugins[0].capabilities,
      }),
    })
    const host = await createPluginTestHost(listingMain, {
      packageDir: LISTING_DIR,
      registration: bridge,
      services: { skills: { register: () => () => {} } },
      context: { fs: wsFs },
    })
    cleanups.push(() => host.dispose())

    await host.invoke('listing_brief_save', {
      draftId: 'B0G357C349-audit-optimized',
      designatedKeywords: { title: 'Water Bottle' },
      sessionPreferences: ['Keep outdoor trail tone'],
    })

    const resolveSvc = (name) => {
      const binding = bridge.serviceRegistry.binding([name])
      return bridge.serviceRegistry.resolve(binding.extension, name)
    }
    const readEntry = resolveSvc('listing.draft.read')
    const patchEntry = resolveSvc('listing.draft.patch')
    const ac = new AbortController()
    const svcCtx = { fs: wsFs, cwd: wsDir, session: { workspaceRoot: wsDir }, signal: ac.signal }

    const readRes = await readEntry.handler({ draftId: 'B0G357C349-audit-optimized' }, svcCtx)
    expect(readRes.brief).toBeTruthy()
    expect(readRes.brief.sessionPreferences).toContain('Keep outdoor trail tone')
    expect(readRes.personalPreferences).toBeTruthy()
    expect(readRes.quickCheck.tierSummary).toBeTruthy()

    const patchRes = await patchEntry.handler(
      {
        draftId: 'B0G357C349-audit-optimized',
        expectedRevision: readRes.draft.revision,
        summary: 'Add highlights and A+ image slot',
        patches: [
          {
            target: 'highlights',
            value:
              '18/8 Vacuum Insulated Core, Leakproof Straw Lid and Wide Ice Mouth for Camping, Gym, Commuting',
          },
          {
            target: 'images',
            value: [
              ...(readRes.draft.images ?? []),
              { slot: 9, role: 'a_plus', status: 'generated', path: 'ecom/fixtures/images/lowres-500.png' },
              { slot: 10, role: 'a_plus', status: 'planned', alt: 'A+ banner without path' },
            ],
          },
        ],
      },
      { ...svcCtx, admission: { operationId: 'wb-op-highlights-aplus' } },
    )
    expect(patchRes.draft.highlights).toContain('18/8 Vacuum Insulated Core')
    expect(
      patchRes.quickCheck.inspectedImages.some((i) => i.role === 'a_plus' && i.structureCheckSkipped),
    ).toBe(true)
    const readWithPlannedAPlus = await readEntry.handler(
      { draftId: 'B0G357C349-audit-optimized' },
      svcCtx,
    )
    const plannedAPlus = readWithPlannedAPlus.quickCheck.inspectedImages.find(
      (i) => i.slot === 10 && i.role === 'a_plus',
    )
    expect(plannedAPlus).toBeTruthy()
    expect(plannedAPlus.structureCheckSkipped).toBe(true)
    expect(Object.values(plannedAPlus).includes(undefined)).toBe(false)
    expect('path' in plannedAPlus).toBe(false)
  })
})
