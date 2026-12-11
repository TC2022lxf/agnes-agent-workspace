import { afterEach, describe, expect, it } from 'vitest'
import { createScriptedSideCall, mountEcomSuite } from './harness.mjs'

const cleanups = []
afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()()
  }
})

describe('Main Agent Loop Choreography & Skill Registration', () => {
  it('registers amazon-listing-ops, amazon-listing-compliance, and amazon-asin-audit skills with SOP contracts', async () => {
    const suite = await mountEcomSuite()
    cleanups.push(() => suite.dispose())

    expect(suite.registeredSkills).toHaveLength(3)
    const ops = suite.registeredSkills.find((s) => s.name === 'amazon-listing-ops')
    const comp = suite.registeredSkills.find((s) => s.name === 'amazon-listing-compliance')
    const asin = suite.registeredSkills.find((s) => s.name === 'amazon-asin-audit')

    expect(ops).toBeTruthy()
    expect(ops.body).toContain('listing_rules_get')
    expect(ops.body).toContain('Do NOT call `image_generate` by default')
    expect(ops.body).toContain('status: "planned"')
    expect(ops.body).toContain('2 rounds maximum')
    expect(ops.body).toContain('ESCALATE_TO_USER')
    expect(ops.body).toContain('listing-preview.md')
    expect(ops.body).toContain('amazon-preview.html')
    expect(ops.body).toContain('listing_brief_save')

    expect(comp).toBeTruthy()
    expect(comp.body).toContain('compliance_subjective_audit')
    expect(comp.body).toContain('brief.json')

    expect(asin).toBeTruthy()
    expect(asin.body).toContain('compliance_asin_duplicate_check')
    expect(asin.body).toContain('Main Image')
  })

  it('executes full multi-turn loop: rules+collect -> draft save -> parallel 4-way compliance -> auto_fix round 1 -> re-audit pass -> deliverables', async () => {
    const side = createScriptedSideCall(async (req) => ({
      status: 'ok',
      invocationId: req.invocationId,
      text: '{"findings":[]}',
      json: { findings: [] },
      usage: { tokens: { input: 60, output: 15, total: 75 }, credits: 1, creditSource: 'estimated' },
      latencyMs: 15,
      replayed: false,
    }))
    const suite = await mountEcomSuite({ sideCall: side })
    cleanups.push(() => suite.dispose())

    // Turn 1: Concurrent rules + blank product facts collection from B0HJ17ZRGT
    const [rulesRes, collectRes] = await Promise.all([
      suite.invoke('listing_rules_get', { market: 'US' }),
      suite.invoke('ecom_asin_collect', { asin: 'B0HJ17ZRGT', extractBlankFactsOnly: true }),
    ])
    expect(rulesRes.structured.rules.workflow.maxAutoFixRounds).toBe(2)
    expect(collectRes.structured.rawProductFacts.capacity).toContain('32 fl oz')

    // Turn 2: Save initial draft with deliberate violations (promo word + exclamation + over-byte searchTerms)
    const draftId = 'loop-choreo-01'
    const saveRes = (
      await suite.invoke('listing_draft_save', {
        draftId,
        origin: 'blank_from_asin_facts',
        brand: 'TrailNova',
        price: '$24.99',
        title: 'TrailNova Foldable Camping Water Bottle 32oz BPA-Free Silicone Travel Canteen Best Seller!',
        bullets: [
          'Compact Folding Design: Compresses to 4.7 inches when empty so hikers save space in packs.',
          'Platinum Silicone Build: Shatterproof BPA-free material resists drops on rugged mountain trails.',
          'Leakproof Dual Seal Lid: Reinforced threaded cap keeps backpacks dry during active travel.',
          'Wide Ice-Friendly Opening: 2.1-inch mouth fits standard ice cubes and bottle brushes easily.',
          'Anodized Pack Carabiner: Clips securely onto hiking packs, duffel straps, or gym bags.',
        ],
        description:
          '<p>Built for travelers, campers, and hikers who want reliable 32oz hydration that packs down small when empty.</p>',
        searchTerms: `${'foldable camping bottle silicone 32oz hiking canteen travel '.repeat(6)}`,
        technicalSpecs: collectRes.structured.rawProductFacts.technicalSpecs,
        images: [
          {
            slot: 1,
            role: 'main',
            status: 'planned',
            alt: 'TrailNova 32oz Foldable Bottle on pure white background',
            prompt: 'Studio product photo on pure white #FFFFFF background, centered, no badges',
          },
        ],
        referenceAsins: ['B0HJ17ZRGT'],
      })
    ).structured
    expect(saveRes.revision).toBe(1)

    // Turn 3: Similar search + parallel 4-way read-only compliance checks
    const simCandidates = (
      await suite.invoke('ecom_similar_search', {
        title: 'TrailNova Foldable Camping Water Bottle 32oz',
        bullets: [],
      })
    ).structured.candidates

    const [rCheck, sCheck, iCheck, imgCheck] = await Promise.all([
      suite.invoke('compliance_rules_check', { draftId }),
      suite.invoke('compliance_similarity_check', { draftId, candidates: simCandidates }),
      suite.invoke('compliance_ip_check', { draftId }),
      suite.invoke('compliance_image_audit', { draftId }),
    ])

    const summary1 = (
      await suite.invoke('compliance_audit_summary', {
        draftId,
        similarityReport: sCheck.structured,
        ipReport: iCheck.structured,
        imageReport: imgCheck.structured,
      })
    ).structured
    expect(summary1.blockingCount).toBeGreaterThanOrEqual(3)
    expect(summary1.nextRequiredAction).toBe('AUTO_FIX_OR_PATCH')
    expect(summary1.canDeliverAsCompliant).toBe(false)

    // Turn 4: Apply suggested patches in auto_fix round 1
    const autoPatches = rCheck.structured.findings
      .filter((f) => f.severity === 'blocker' && f.suggestedPatch)
      .map((f) => f.suggestedPatch)

    // Deduplicate patches targeting the same field by composing clean final values
    const patched = (
      await suite.invoke('listing_apply_patch', {
        draftId,
        expectedRevision: 1,
        mode: 'auto_fix',
        summary: 'Auto-fix round 1: remove exclamation/Best Seller and trim searchTerms under 250 bytes.',
        patches: [
          {
            target: 'title',
            value:
              'TrailNova Foldable Camping Water Bottle 32oz BPA-Free Silicone Travel Canteen with Carabiner',
            reason: 'Remove Best Seller and forbidden exclamation mark.',
          },
          autoPatches.find((p) => p.target === 'searchTerms'),
        ],
      })
    ).structured
    expect(patched.revision).toBe(2)
    expect(patched.autoFixRound).toBe(1)

    // Turn 5: Re-audit after auto-fix -> clean PASS
    const [sCheck2, iCheck2, imgCheck2] = await Promise.all([
      suite.invoke('compliance_similarity_check', { draftId, candidates: simCandidates }),
      suite.invoke('compliance_ip_check', { draftId }),
      suite.invoke('compliance_image_audit', { draftId }),
    ])
    const summary2 = (
      await suite.invoke('compliance_audit_summary', {
        draftId,
        similarityReport: sCheck2.structured,
        ipReport: iCheck2.structured,
        imageReport: imgCheck2.structured,
      })
    ).structured
    expect(summary2.blockingCount).toBe(0)
    expect(summary2.canDeliverAsCompliant).toBe(true)
    expect(summary2.nextRequiredAction).toBe('READY_TO_DELIVER')

    const rendered = (await suite.invoke('listing_render_deliverables', { draftId })).structured
    expect(rendered.hasComplianceReport).toBe(true)

    const loaded = (await suite.invoke('listing_draft_get', { draftId })).structured
    expect(loaded.draft.revisionHistory).toHaveLength(2)
    expect(loaded.draft.revisionHistory[1].changes).toHaveLength(2)
  })

  it('keeps existing ASIN audit baseline untouched and requests user approval before patching', async () => {
    const suite = await mountEcomSuite()
    cleanups.push(() => suite.dispose())

    const collected = (await suite.invoke('ecom_asin_collect', { asin: 'B0G357C349' })).structured
    await suite.invoke('listing_draft_save', {
      draftId: 'audit-only-b0g357',
      asin: 'B0G357C349',
      origin: 'existing_asin_audit',
      brand: collected.product.brand,
      title: collected.product.title,
      bullets: collected.product.bullets,
      description: collected.product.description,
      searchTerms: collected.product.searchTerms,
    })

    const ip = (await suite.invoke('compliance_ip_check', { draftId: 'audit-only-b0g357' })).structured
    const summary = (
      await suite.invoke('compliance_audit_summary', {
        draftId: 'audit-only-b0g357',
        ipReport: ip,
      })
    ).structured

    expect(summary.nextRequiredAction).toBe('AWAIT_USER_APPROVAL_TO_PATCH')
    const draft = (await suite.invoke('listing_draft_get', { draftId: 'audit-only-b0g357' })).structured.draft
    expect(draft.revision).toBe(1)
    expect(draft.title).toBe(collected.product.title)
  })
})
