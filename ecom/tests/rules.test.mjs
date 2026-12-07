import { afterEach, describe, expect, it } from 'vitest'
import { createIsolatedEcomWorkspace, mountEcomSuite } from './harness.mjs'

const cleanups = []
afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()()
  }
})

function validBaseListing(overrides = {}) {
  return {
    brand: 'AlpinePeak',
    title:
      'AlpinePeak Foldable Silicone Water Bottle 32oz BPA-Free Leakproof Wide Mouth Hiking Canteen with Carabiner',
    bullets: [
      'Compact Folding Space Saver: Collapses to 4.8 inches when empty so hikers and travelers save backpack space.',
      'Platinum Food-Grade Silicone: Shatterproof BPA-free bottle body handles cold water and warm drinks safely.',
      'Leakproof Threaded Lid Seal: Dual silicone gasket design keeps luggage dry on bumpy trails and flights.',
      'Ice-Ready Wide Mouth Top: Fits full-size ice cubes and standard brushes for effortless daily cleaning.',
      'Carabiner Carry Clip Included: Attach securely to daypacks, gym bags, or camping packs for hands-free carry.',
    ],
    description:
      '<p><strong>Built for Light Packing</strong></p><p>Designed for hikers, campers, and frequent flyers who want full 32oz hydration without rigid bulk in their pack.</p>',
    searchTerms: 'collapsible water bottle 32oz silicone hiking camping travel canteen bpa free leakproof',
    images: [
      {
        slot: 1,
        role: 'main',
        status: 'planned',
        alt: 'Pure white studio product shot',
        prompt: 'Studio product photo on pure white #FFFFFF background, centered, no text or badges',
      },
    ],
    ...overrides,
  }
}

describe('Single-source-of-truth rules & objective boundaries', () => {
  it('propagates edits to ecom/rules/us-listing-rules.json identically to both listing and compliance plugins', async () => {
    const suite = await mountEcomSuite()
    cleanups.push(() => suite.dispose())

    const initialRules = (await suite.invoke('listing_rules_get', { market: 'US' })).structured
    expect(initialRules.rulesSource).toBe('workspace')
    expect(initialRules.rules.title.maxChars).toBe(200)

    const initialAudit = (
      await suite.invoke('compliance_rules_check', {
        listing: validBaseListing({ title: `${'A'.repeat(130)} Outdoor Hydration Bottle Packable` }),
      })
    ).structured
    expect(initialAudit.rulesHash).toBe(initialRules.rulesHash)
    expect(initialAudit.blockingCount).toBe(0)

    // Mutate the single shared rules file: tighten title.maxChars to 120
    const updatedRules = structuredClone(initialRules.rules)
    updatedRules.title.maxChars = 120
    await suite.fs.write('ecom/rules/us-listing-rules.json', JSON.stringify(updatedRules, null, 2))

    const refreshedRules = (await suite.invoke('listing_rules_get', { market: 'US' })).structured
    expect(refreshedRules.rulesHash).not.toBe(initialRules.rulesHash)
    expect(refreshedRules.rules.title.maxChars).toBe(120)

    const reAudit = (
      await suite.invoke('compliance_rules_check', {
        listing: validBaseListing({ title: `${'A'.repeat(130)} Outdoor Hydration Bottle Packable` }),
      })
    ).structured
    expect(reAudit.rulesHash).toBe(refreshedRules.rulesHash)
    expect(reAudit.blockingCount).toBeGreaterThan(0)
    expect(reAudit.findings.some((f) => f.ruleId === 'US_TITLE_MAX_CHARS')).toBe(true)
  })

  it('fails closed on corrupt rules JSON and falls back cleanly only when file is absent', async () => {
    const wsCorrupt = await createIsolatedEcomWorkspace()
    await wsCorrupt.fs.write('ecom/rules/us-listing-rules.json', '{ invalid json !!!')
    const corruptSuite = await mountEcomSuite({ workspace: wsCorrupt })
    cleanups.push(async () => {
      await corruptSuite.dispose()
      await wsCorrupt.cleanup()
    })

    await expect(corruptSuite.invoke('listing_rules_get', { market: 'US' })).rejects.toThrow(
      /CORRUPT_RULES_FILE/,
    )
    await expect(
      corruptSuite.invoke('compliance_rules_check', { listing: validBaseListing() }),
    ).rejects.toThrow(/CORRUPT_RULES_FILE/)

    const wsMissing = await createIsolatedEcomWorkspace({ copyRules: false })
    const missingSuite = await mountEcomSuite({ workspace: wsMissing })
    cleanups.push(async () => {
      await missingSuite.dispose()
      await wsMissing.cleanup()
    })

    const fallbackRules = (await missingSuite.invoke('listing_rules_get', { market: 'US' })).structured
    expect(fallbackRules.rulesSource).toBe('default')
  })

  it.each([
    [
      'title 200 chars passes',
      { title: `${'Camping Water Bottle '.repeat(9)}Packable123`.slice(0, 200) },
      false,
      null,
    ],
    [
      'title 201 chars blocks',
      { title: `${'Camping Water Bottle '.repeat(10)}Packable123`.slice(0, 201) },
      true,
      'US_TITLE_MAX_CHARS',
    ],
    [
      'title ALL-CAPS shouting blocks',
      { title: 'CAMPING HIKING WATER BOTTLE LEAKPROOF OUTDOOR CANTEEN FOR TRAVEL' },
      true,
      'US_TITLE_ALL_CAPS',
    ],
    [
      'title forbidden char ! blocks',
      { title: 'Trail Hydration Collapsible Bottle 32oz Wide Mouth Travel Flask!' },
      true,
      'US_TITLE_FORBIDDEN_CHARS',
    ],
    [
      'title promotional Best Seller blocks',
      { title: 'Best Seller Collapsible Silicone Water Bottle 32oz Hiking Travel Canteen' },
      true,
      'US_PROHIBITED_PROMOTIONAL',
    ],
    ['bullet count 4 blocks', { bullets: validBaseListing().bullets.slice(0, 4) }, true, 'US_BULLETS_COUNT'],
    [
      'bullet emoji blocks',
      {
        bullets: [
          '🔥 Compact Foldable Design for Camping and Daily Travel Hydration Gear',
          ...validBaseListing().bullets.slice(1),
        ],
      },
      true,
      'US_BULLET_EMOJI',
    ],
    [
      'description script tag blocks',
      {
        description:
          '<p>Good bottle for outdoor hiking and camping trips all year round.</p><script>alert(1)</script>',
      },
      true,
      'US_DESCRIPTION_DISALLOWED_HTML',
    ],
    ['searchTerms 250 ASCII bytes passes', { searchTerms: `${'a '.repeat(83)}word` }, false, null],
    [
      'searchTerms 251 UTF-8 bytes with multibyte chars blocks',
      { searchTerms: `${'bottle '.repeat(35)}café_extra` },
      true,
      'US_SEARCH_TERMS_MAX_BYTES',
    ],
    [
      'searchTerms embedded ASIN blocks',
      { searchTerms: 'collapsible bottle hiking gear B0G357C349 camping canteen' },
      true,
      'US_SEARCH_TERMS_ASIN',
    ],
  ])('deterministic rule table: %s', async (_name, patch, expectBlock, expectedRuleId) => {
    const suite = await mountEcomSuite()
    cleanups.push(() => suite.dispose())

    const res = (
      await suite.invoke('compliance_rules_check', {
        listing: validBaseListing(patch),
      })
    ).structured
    if (expectBlock) {
      expect(res.blockingCount).toBeGreaterThan(0)
      expect(res.canDeliverAsCompliant).toBe(false)
      if (expectedRuleId) {
        expect(res.findings.some((f) => f.ruleId === expectedRuleId)).toBe(true)
      }
    } else {
      expect(res.blockingCount).toBe(0)
      expect(res.canDeliverAsCompliant).toBe(true)
    }
  })

  it('validates real PNG image pixels (1200x1200 pure-white pass vs colored-bg block vs 500x500 low-res block) and planned prompts', async () => {
    const suite = await mountEcomSuite()
    cleanups.push(() => suite.dispose())

    const whitePass = (
      await suite.invoke('compliance_image_audit', {
        images: [
          { slot: 1, role: 'main', status: 'generated', path: 'ecom/fixtures/images/main-white-1200.png' },
        ],
      })
    ).structured
    expect(whitePass.blockingCount).toBe(0)
    expect(whitePass.inspectedImages[0].whiteBorderRatio).toBeGreaterThanOrEqual(0.95)

    const coloredBlock = (
      await suite.invoke('compliance_image_audit', {
        images: [
          { slot: 1, role: 'main', status: 'generated', path: 'ecom/fixtures/images/main-colored-1200.png' },
        ],
      })
    ).structured
    expect(coloredBlock.blockingCount).toBeGreaterThan(0)
    expect(coloredBlock.findings.some((f) => f.ruleId === 'US_MAIN_IMAGE_NOT_WHITE_BG')).toBe(true)
    expect(coloredBlock.findings[0].suggestedPatch).toBeTruthy()

    const lowResBlock = (
      await suite.invoke('compliance_image_audit', {
        images: [{ slot: 1, role: 'main', status: 'generated', path: 'ecom/fixtures/images/lowres-500.png' }],
      })
    ).structured
    expect(lowResBlock.blockingCount).toBeGreaterThan(0)
    expect(lowResBlock.findings.some((f) => f.ruleId === 'US_IMAGE_LOW_RESOLUTION')).toBe(true)

    const plannedBadPrompt = (
      await suite.invoke('compliance_image_audit', {
        images: [
          {
            slot: 1,
            role: 'main',
            status: 'planned',
            prompt: 'Product photo on wooden table with Best Seller badge and watermark',
          },
        ],
      })
    ).structured
    expect(plannedBadPrompt.blockingCount).toBeGreaterThanOrEqual(2)
    expect(plannedBadPrompt.findings.some((f) => f.ruleId === 'US_IMAGE_PROMPT_BANNED_ELEMENT')).toBe(true)
    expect(plannedBadPrompt.findings.some((f) => f.ruleId === 'US_MAIN_IMAGE_PROMPT_WHITE_BG')).toBe(true)
  })
})
