import { afterEach, describe, expect, it } from 'vitest'
import { createScriptedSideCall, mountEcomSuite } from './harness.mjs'

const cleanups = []
afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()()
  }
})

function validDraftInput(draftId, titleOverride) {
  return {
    draftId,
    origin: 'new_from_zero',
    brand: 'PeakLite',
    title:
      titleOverride ??
      'PeakLite Collapsible Silicone Water Bottle 32oz BPA-Free Leakproof Camping Travel Canteen',
    bullets: [
      'Compact Folding Space Saver: Collapses to 4.8 inches when empty for easy backpack storage.',
      'Platinum Food-Grade Silicone: Shatterproof BPA-free body handles cold and warm trail drinks.',
      'Leakproof Threaded Cap: Dual silicone seal prevents spills inside luggage and gym bags.',
      'Wide Ice-Ready Opening: Fits full ice cubes and cleaning brushes with zero hassle.',
      'Carabiner Carry Clip Included: Attaches securely to daypacks, bikes, or camping packs.',
    ],
    description:
      '<p>Built for campers and travelers who want dependable 32oz hydration without rigid bottle bulk.</p>',
    searchTerms: 'collapsible silicone water bottle 32oz camping hiking travel canteen bpa free',
  }
}

describe('Hard Controls, Concurrency, Timeout, Isolation & Fault Boundaries', () => {
  it('hard-enforces max 2 auto_fix rounds, refuses round 3, and triggers ESCALATE_TO_USER when blockers remain', async () => {
    const suite = await mountEcomSuite()
    cleanups.push(() => suite.dispose())

    const draftId = 'hard-cap-escalation'
    await suite.invoke(
      'listing_draft_save',
      validDraftInput(
        draftId,
        'PeakLite Best Seller Collapsible Water Bottle 32oz BPA-Free Camping Canteen!',
      ),
    )

    // Round 1 auto_fix: fixes exclamation mark, leaves "Best Seller" blocker
    const r1 = await suite.invoke('listing_apply_patch', {
      draftId,
      expectedRevision: 1,
      mode: 'auto_fix',
      patches: [
        {
          target: 'title',
          value: 'PeakLite Best Seller Collapsible Water Bottle 32oz BPA-Free Camping Canteen',
          reason: 'Remove exclamation mark',
        },
      ],
    })
    expect(r1.structured.autoFixRound).toBe(1)

    // Round 2 auto_fix: still has "Best Seller" -> hits maxAutoFixRounds (2)
    const r2 = await suite.invoke('listing_apply_patch', {
      draftId,
      expectedRevision: 2,
      mode: 'auto_fix',
      patches: [
        {
          target: 'title',
          value: 'PeakLite Best Seller Collapsible Silicone Water Bottle 32oz Camping Canteen',
          reason: 'Attempt wording tweak while preserving promotional phrase',
        },
      ],
    })
    expect(r2.structured.autoFixRound).toBe(2)

    // Summary after round 2 with remaining blocker MUST set ESCALATE_TO_USER + escalationChoices
    const summary = (await suite.invoke('compliance_audit_summary', { draftId })).structured
    expect(summary.blockingCount).toBeGreaterThan(0)
    expect(summary.canDeliverAsCompliant).toBe(false)
    expect(summary.nextRequiredAction).toBe('ESCALATE_TO_USER')
    expect(summary.escalationChoices.length).toBeGreaterThanOrEqual(2)

    // Round 3 auto_fix MUST be hard refused by code!
    const r3 = await suite.invoke('listing_apply_patch', {
      draftId,
      expectedRevision: 3,
      mode: 'auto_fix',
      patches: [
        {
          target: 'title',
          value: 'PeakLite Collapsible Silicone Water Bottle 32oz Camping Canteen',
          reason: 'Should be refused in auto_fix mode',
        },
      ],
    })
    expect(r3.isError).toBe(true)
    expect(r3.content[0].text).toContain('MAX_AUTO_FIX_ROUNDS_EXCEEDED')
    expect(r3.content[0].text).toContain('ESCALATE_TO_USER')

    // Explicit user_edit mode IS still allowed after user makes a decision
    const userPatch = await suite.invoke('listing_apply_patch', {
      draftId,
      expectedRevision: 3,
      mode: 'user_edit',
      patches: [
        {
          target: 'title',
          value: 'PeakLite Collapsible Silicone Water Bottle 32oz BPA-Free Camping Canteen',
          reason: 'User approved removal of Best Seller',
        },
      ],
    })
    expect(userPatch.isError).not.toBe(true)
    expect(userPatch.structured.revision).toBe(4)
  })

  it('rejects stale expectedRevision (optimistic concurrency) and bad patch targets/paths', async () => {
    const suite = await mountEcomSuite()
    cleanups.push(() => suite.dispose())

    await suite.invoke('listing_draft_save', validDraftInput('concurrency-draft'))
    await suite.invoke('listing_apply_patch', {
      draftId: 'concurrency-draft',
      expectedRevision: 1,
      mode: 'user_edit',
      patches: [{ target: 'price', value: '$21.99' }],
    })

    // Stale expectedRevision=1 must fail
    const stale = await suite.invoke('listing_apply_patch', {
      draftId: 'concurrency-draft',
      expectedRevision: 1,
      mode: 'user_edit',
      patches: [{ target: 'price', value: '$19.99' }],
    })
    expect(stale.isError).toBe(true)
    expect(stale.content[0].text).toContain('REVISION_CONFLICT')

    // Out-of-range bullet index must fail cleanly
    const badBullet = await suite.invoke('listing_apply_patch', {
      draftId: 'concurrency-draft',
      expectedRevision: 2,
      mode: 'user_edit',
      patches: [{ target: 'bullets[99]', value: 'oops' }],
    })
    expect(badBullet.isError).toBe(true)
    expect(badBullet.content[0].text).toContain('INVALID_PATCH_TARGET')

    // Path traversal draftId must be rejected
    const traversal = await suite.invoke('listing_draft_get', { draftId: '../secrets' })
    expect(traversal.isError).toBe(true)
    expect(traversal.content[0].text).toContain('INVALID_DRAFT_ID')

    // Invalid ASIN & missing draftId must return clean errors
    const badAsin = await suite.invoke('ecom_asin_collect', { asin: 'NOT_AN_ASIN' })
    expect(badAsin.isError).toBe(true)
    expect(badAsin.content[0].text).toContain('INVALID_ASIN')

    const missingDraft = await suite.invoke('listing_draft_get', { draftId: 'does-not-exist' })
    expect(missingDraft.isError).toBe(true)
    expect(missingDraft.content[0].text).toContain('DRAFT_NOT_FOUND')
  })

  it('enforces isolated sideCall context (no main conversation history), handles timeout/budget/error, and never fakes pass', async () => {
    // 1. Timeout simulation
    const timeoutSide = createScriptedSideCall(async (req) => ({
      status: 'failed',
      invocationId: req.invocationId,
      reason: 'deadline',
      retryable: true,
      dispatch: 'may-have-sent',
    }))
    const timeoutSuite = await mountEcomSuite({ sideCall: timeoutSide })
    cleanups.push(() => timeoutSuite.dispose())

    await timeoutSuite.invoke('listing_draft_save', validDraftInput('timeout-draft'))
    const simTimeout = (
      await timeoutSuite.invoke('compliance_similarity_check', {
        draftId: 'timeout-draft',
        deadlineMs: 500,
      })
    ).structured
    expect(simTimeout.aiAuditMode).toBe('timeout')
    expect(simTimeout.canDeliverAsCompliant).toBe(false)

    // Summary must detect incomplete check and refuse compliant flag
    const sumTimeout = (
      await timeoutSuite.invoke('compliance_audit_summary', {
        draftId: 'timeout-draft',
        similarityReport: simTimeout,
      })
    ).structured
    expect(sumTimeout.canDeliverAsCompliant).toBe(false)
    expect(sumTimeout.incompleteChecks).toHaveLength(1)
    expect(sumTimeout.nextRequiredAction).toBe('RETRY_INCOMPLETE_CHECKS')

    // Assert sideCall received ONLY 1 clean user message and NO main conversation history
    expect(timeoutSide.calls).toHaveLength(1)
    expect(timeoutSide.calls[0].messages).toHaveLength(1)
    expect(timeoutSide.calls[0].messages[0].role).toBe('user')
    expect(timeoutSide.calls[0].output).toBe('json')

    // 2. Budget refused / adapter error
    const refusedSide = createScriptedSideCall(async (req) => ({
      status: 'refused',
      invocationId: req.invocationId,
      reason: 'budget',
    }))
    const refusedSuite = await mountEcomSuite({ sideCall: refusedSide })
    cleanups.push(() => refusedSuite.dispose())

    const ipRefused = (
      await refusedSuite.invoke('compliance_ip_check', {
        listing: validDraftInput('refused-draft'),
      })
    ).structured
    expect(ipRefused.aiAuditMode).toBe('error')
    expect(ipRefused.canDeliverAsCompliant).toBe(false)

    // 3. Fallback when sideCall is completely absent
    const noSideSuite = await mountEcomSuite({ sideCall: null })
    cleanups.push(() => noSideSuite.dispose())
    const ipFallback = (
      await noSideSuite.invoke('compliance_ip_check', {
        listing: validDraftInput('fallback-draft'),
      })
    ).structured
    expect(ipFallback.aiAuditMode).toBe('fallback')
    expect(ipFallback.canDeliverAsCompliant).toBe(true)
  })

  it('supports concurrent read-only compliance & intel calls and aborts cleanly on AbortSignal', async () => {
    const side = createScriptedSideCall(async (req) => ({
      status: 'ok',
      invocationId: req.invocationId,
      text: '{"findings":[]}',
      json: { findings: [] },
      usage: { tokens: { input: 20, output: 10, total: 30 }, credits: 1, creditSource: 'estimated' },
      latencyMs: 5,
      replayed: false,
    }))
    const suite = await mountEcomSuite({ sideCall: side })
    cleanups.push(() => suite.dispose())

    await suite.invoke('listing_draft_save', validDraftInput('parallel-draft'))

    // Run 5 read-only tools concurrently
    const results = await Promise.all([
      suite.invoke('ecom_similar_search', { title: 'PeakLite Collapsible Silicone Water Bottle 32oz' }),
      suite.invoke('compliance_rules_check', { draftId: 'parallel-draft' }),
      suite.invoke('compliance_similarity_check', { draftId: 'parallel-draft' }),
      suite.invoke('compliance_ip_check', { draftId: 'parallel-draft' }),
      suite.invoke('compliance_image_audit', {
        images: [
          { slot: 1, role: 'main', status: 'generated', path: 'ecom/fixtures/images/main-white-1200.png' },
        ],
      }),
    ])
    expect(results.every((r) => !r.isError)).toBe(true)
    const invIds = new Set(side.calls.map((c) => c.invocationId))
    expect(invIds.size).toBe(side.calls.length)

    // Pre-aborted signal must reject cleanly
    const ac = new AbortController()
    ac.abort(new DOMException('User pressed Stop', 'AbortError'))
    await expect(
      suite.invoke('compliance_rules_check', { draftId: 'parallel-draft' }, ac.signal),
    ).rejects.toThrow(/User pressed Stop/)
  })

  it('rejects corrupt PNG bytes cleanly in compliance_image_audit', async () => {
    const suite = await mountEcomSuite()
    cleanups.push(() => suite.dispose())

    await suite.fs.write('ecom/drafts/bad-img/fake.png', 'not-a-png-file')
    const res = (
      await suite.invoke('compliance_image_audit', {
        images: [{ slot: 1, role: 'main', status: 'generated', path: 'ecom/drafts/bad-img/fake.png' }],
      })
    ).structured
    expect(res.blockingCount).toBe(1)
    expect(res.findings[0].ruleId).toBe('US_IMAGE_CORRUPT_OR_UNSUPPORTED')
    expect(res.canDeliverAsCompliant).toBe(false)
  })
})
