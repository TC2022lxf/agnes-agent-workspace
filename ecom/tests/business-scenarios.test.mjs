import { afterEach, describe, expect, it } from 'vitest'
import { createScriptedSideCall, mountEcomSuite } from './harness.mjs'

const cleanups = []
afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()()
  }
})

const decoder = new TextDecoder()

function makePlannedImages(productLabel) {
  return [
    {
      slot: 1,
      role: 'main',
      status: 'planned',
      alt: `${productLabel} isolated on pure white background`,
      prompt: `Professional studio product photograph of ${productLabel} on pure solid white #FFFFFF background, crisp lighting, zero badges or text overlays.`,
      requirements: '1600x1600px, 1:1 aspect ratio, pure white #FFFFFF background',
    },
    {
      slot: 2,
      role: 'secondary',
      status: 'planned',
      alt: `${productLabel} folded vs expanded dimension callout`,
      prompt: `Clean infographic showing folded 4.8 inch height vs expanded 9.2 inch height for ${productLabel}.`,
      requirements: '1600x1600px lifestyle/infographic',
    },
  ]
}

describe('Business Scenarios Dataset Matrix (B0G357C349 & B0HJ17ZRGT + Zero/Image/Deliverables)', () => {
  it('Scenario 1: zero-reference 0->1 generation keeps inferred provenance and conservative planned images', async () => {
    const suite = await mountEcomSuite()
    cleanups.push(() => suite.dispose())

    const saved = (
      await suite.invoke('listing_draft_save', {
        draftId: 'zero-ref-bottle',
        origin: 'new_from_zero',
        brand: 'NomadSip',
        price: '$22.99',
        title:
          'NomadSip Collapsible Silicone Camping Water Bottle 32oz BPA-Free Leakproof Wide Mouth Travel Flask',
        bullets: [
          'Foldable Travel Footprint: Compresses neatly to half height so backpacks and carry-on bags stay organized.',
          'Food-Safe Platinum Silicone: Odor-resistant BPA-free body handles cold trail water and warm beverages.',
          'Zero-Leak Precision Seal: Dual gasket screw lid stops drips inside hiking daypacks and gym totes.',
          'Wide-Mouth Ice Friendly: 2-inch opening fits full ice cubes and standard brushes for effortless rinsing.',
          'Clip-On Hiking Carabiner: Lightweight aluminum D-ring clips firmly to packs, belts, or strollers.',
        ],
        description:
          '<p><strong>Packable Trail Hydration</strong></p><p>Built for travelers and hikers who want reliable 32oz hydration without carrying bulky rigid bottles.</p>',
        searchTerms:
          'collapsible water bottle silicone hiking camping travel canteen foldable 32oz leakproof wide mouth carabiner',
        images: makePlannedImages('NomadSip 32oz Foldable Bottle'),
        fieldSources: {
          title: 'inferred',
          bullets: 'inferred',
          capacity: 'inferred',
        },
      })
    ).structured

    expect(saved.metrics.imagePlanCount).toBe(2)
    expect(saved.metrics.generatedImageCount).toBe(0)

    const rules = (await suite.invoke('compliance_rules_check', { draftId: 'zero-ref-bottle' })).structured
    const imgs = (await suite.invoke('compliance_image_audit', { draftId: 'zero-ref-bottle' })).structured
    const summary = (
      await suite.invoke('compliance_audit_summary', {
        draftId: 'zero-ref-bottle',
        imageReport: imgs,
      })
    ).structured

    expect(rules.blockingCount).toBe(0)
    expect(imgs.blockingCount).toBe(0)
    expect(summary.canDeliverAsCompliant).toBe(true)
  })

  it('Scenario 2A & 2B: direct compliance audit on B0G357C349 and B0HJ17ZRGT + mutual similarity comparison', async () => {
    const side = createScriptedSideCall(async (req) => ({
      status: 'ok',
      invocationId: req.invocationId,
      text: '{"findings":[]}',
      json: { findings: [] },
      usage: { tokens: { input: 50, output: 20, total: 70 }, credits: 1, creditSource: 'estimated' },
      latencyMs: 10,
      replayed: false,
    }))
    const suite = await mountEcomSuite({ sideCall: side })
    cleanups.push(() => suite.dispose())

    const colA = (await suite.invoke('ecom_asin_collect', { asin: 'B0G357C349' })).structured
    const colB = (await suite.invoke('ecom_asin_collect', { asin: 'B0HJ17ZRGT' })).structured
    expect(colA.found).toBe(true)
    expect(colB.found).toBe(true)
    expect(colA.dataOrigin).toBe('synthetic-fixture-awaiting-live-capture')

    // Audit B0G357C349 directly: must catch title > 200 / '!' / 'BEST SELLER' / 'Free Shipping' / 'YETI' IP risk
    const rulesA = (await suite.invoke('compliance_rules_check', { listing: colA.product })).structured
    const ipA = (await suite.invoke('compliance_ip_check', { listing: colA.product })).structured
    expect(rulesA.findings.some((f) => f.ruleId === 'US_TITLE_MAX_CHARS')).toBe(true)
    expect(rulesA.findings.some((f) => f.ruleId === 'US_TITLE_FORBIDDEN_CHARS')).toBe(true)
    expect(rulesA.findings.some((f) => f.ruleId === 'US_PROHIBITED_PROMOTIONAL')).toBe(true)
    expect(ipA.trademarkApiConnected).toBe(false)

    // Mutual similarity check between B0G357C349 and B0HJ17ZRGT
    const simAB = (
      await suite.invoke('compliance_similarity_check', {
        listing: colA.product,
        candidates: [colB.product],
      })
    ).structured
    expect(simAB.comparisons[0].asin).toBe('B0HJ17ZRGT')
    expect(simAB.comparisons[0].titleOverlap).toBeGreaterThan(0.25)

    // Similar search excluding self finds the sibling ASIN
    const simSearch = (
      await suite.invoke('ecom_similar_search', {
        title: colA.product.title,
        bullets: colA.product.bullets,
        excludeAsin: 'B0G357C349',
      })
    ).structured
    expect(simSearch.candidates.some((c) => c.asin === 'B0HJ17ZRGT')).toBe(true)
    expect(simSearch.candidates.some((c) => c.asin === 'B0G357C349')).toBe(false)
  })

  it('Scenario 3: extract raw facts from B0G357C349 & B0HJ17ZRGT to create brand-new blank ASINs (0->1) and cross-audit similarity', async () => {
    const suite = await mountEcomSuite()
    cleanups.push(() => suite.dispose())

    const factsFromA = (
      await suite.invoke('ecom_asin_collect', {
        asin: 'B0G357C349',
        extractBlankFactsOnly: true,
      })
    ).structured
    expect(factsFromA.product).toBeNull()
    expect(factsFromA.rawProductFacts.sourceAsinOmittedForBlankGeneration).toBe(true)
    expect(factsFromA.rawProductFacts.technicalSpecs.Brand).toBeUndefined()
    expect(factsFromA.rawProductFacts.capacity).toContain('32 fl oz')

    const factsFromB = (
      await suite.invoke('ecom_asin_collect', {
        asin: 'B0HJ17ZRGT',
        extractBlankFactsOnly: true,
      })
    ).structured
    expect(factsFromB.product).toBeNull()
    expect(factsFromB.rawProductFacts.coreFeatures.length).toBeGreaterThanOrEqual(4)

    // Create differentiated blank ASIN listing from extracted facts
    await suite.invoke('listing_draft_save', {
      draftId: 'blank-from-b0g357',
      origin: 'blank_from_asin_facts',
      brand: 'RidgeRoam',
      price: '$25.99',
      title:
        'RidgeRoam Packable 32oz Silicone Hydration Bottle with Dual-Seal Twist Lid & Clip for Trail Running',
      bullets: [
        'Folds Halfway in Seconds: Reduces packed height from 9.2 inches to 4.8 inches inside tight trail vests.',
        'Odor-Free Platinum Silicone: BPA-free flexible vessel resists dents, drops, and lingering sports drink taste.',
        'Cold & Warm Temperature Rated: Safe across -4F to 140F for icy summer climbs and brisk fall hikes.',
        'Wide Ice-Cube Mouth & Gasket: Precision screw seal locks out leaks while cleaning fast with any brush.',
        'Anodized Pack Carabiner Included: Clips securely to backpacks, kayak decks, and carry-on luggage.',
      ],
      description:
        '<p><strong>Engineered for Ultralight Trails</strong></p><p>RidgeRoam combines full 32oz capacity with a flexible platinum silicone body that collapses down once your hike is done.</p>',
      searchTerms:
        'packable hydration bottle trail running silicone canteen 32oz ultralight folding flask camping gear bpa free',
      technicalSpecs: factsFromA.rawProductFacts.technicalSpecs,
      images: makePlannedImages('RidgeRoam 32oz Packable Bottle'),
      referenceAsins: ['B0G357C349', 'B0HJ17ZRGT'],
      fieldSources: {
        capacity: 'scraped',
        material: 'scraped',
        title: 'inferred',
        bullets: 'inferred',
      },
    })

    const simRes = (await suite.invoke('compliance_similarity_check', { draftId: 'blank-from-b0g357' }))
      .structured
    expect(simRes.blockingCount).toBe(0)
    expect(simRes.comparisons.map((c) => c.asin)).toEqual(
      expect.arrayContaining(['B0G357C349', 'B0HJ17ZRGT']),
    )
  })

  it('Scenario 4: optimize B0G357C349 & B0HJ17ZRGT via competitor reference & existing ASIN audit -> patch -> dual deliverables', async () => {
    const suite = await mountEcomSuite()
    cleanups.push(() => suite.dispose())

    const colA = (await suite.invoke('ecom_asin_collect', { asin: 'B0G357C349' })).structured
    await suite.invoke('listing_draft_save', {
      draftId: 'opt-b0g357c349',
      asin: 'B0G357C349',
      origin: 'existing_asin_audit',
      categoryBreadcrumb: colA.product.categoryBreadcrumb,
      brand: colA.product.brand,
      price: colA.product.price,
      title: colA.product.title,
      bullets: colA.product.bullets,
      description: colA.product.description,
      searchTerms: colA.product.searchTerms,
      technicalSpecs: colA.product.technicalSpecs,
      images: makePlannedImages('TrailPeak 32oz Olive Bottle'),
      referenceAsins: ['B0HJ17ZRGT'],
      fieldSources: { title: 'scraped', bullets: 'scraped', description: 'scraped' },
    })

    const rules1 = (await suite.invoke('compliance_rules_check', { draftId: 'opt-b0g357c349' })).structured
    expect(rules1.findings.some((f) => f.ruleId === 'US_SEARCH_TERMS_MAX_BYTES')).toBe(true)
    const searchPatch = rules1.findings.find((f) => f.ruleId === 'US_SEARCH_TERMS_MAX_BYTES')?.suggestedPatch
    expect(searchPatch).toBeTruthy()

    const ip1 = (await suite.invoke('compliance_ip_check', { draftId: 'opt-b0g357c349' })).structured
    const summary1 = (
      await suite.invoke('compliance_audit_summary', {
        draftId: 'opt-b0g357c349',
        ipReport: ip1,
      })
    ).structured
    expect(summary1.blockingCount).toBeGreaterThan(0)
    expect(summary1.nextRequiredAction).toBe('AWAIT_USER_APPROVAL_TO_PATCH')

    // Apply user-approved patches targeting exact fields (including 252->247 byte searchTerms fix)
    const patched = (
      await suite.invoke('listing_apply_patch', {
        draftId: 'opt-b0g357c349',
        expectedRevision: 1,
        mode: 'user_edit',
        summary:
          'Clean title length/promo words, remove Free Shipping & YETI reference, and trim searchTerms <= 250 bytes.',
        patches: [
          {
            target: 'title',
            value:
              'TrailPeak Collapsible Silicone Water Bottle 32oz BPA-Free Leakproof Wide Mouth Hiking Canteen with Carabiner Clip for Camping & Travel',
            reason: 'Shorten below 200 chars and remove promotional exclamation & BEST SELLER.',
          },
          {
            target: 'bullets[3]',
            value:
              'CLIP-AND-GO CARABINER INCLUDED - Features an anodized aluminum D-ring clip and sturdy carry loop to attach securely to hiking packs, bike frames, or gym totes.',
            reason: 'Remove prohibited Free Shipping claim.',
          },
          {
            target: 'bullets[4]',
            value:
              'VERSATILE OUTDOOR COMPANION - Ideal 32 oz hydration capacity for trail running, camping trips, flights, and daily commuting with rugged shatterproof silicone durability.',
            reason: 'Remove third-party trademark YETI.',
          },
          searchPatch,
        ],
      })
    ).structured
    expect(patched.revision).toBe(2)
    expect(patched.changes).toHaveLength(4)

    const ip2 = (await suite.invoke('compliance_ip_check', { draftId: 'opt-b0g357c349' })).structured
    const summary2 = (
      await suite.invoke('compliance_audit_summary', {
        draftId: 'opt-b0g357c349',
        ipReport: ip2,
      })
    ).structured
    expect(summary2.blockingCount).toBe(0)
    expect(summary2.canDeliverAsCompliant).toBe(true)

    const rendered = (await suite.invoke('listing_render_deliverables', { draftId: 'opt-b0g357c349' }))
      .structured
    const mdText = decoder.decode(await suite.fs.read(rendered.paths.mdPath))
    const htmlText = decoder.decode(await suite.fs.read(rendered.paths.htmlPath))

    // Verify strict Amazon Markdown ordering
    const orderMarkers = [
      '## 1. Product Title',
      '## 2. Brand, Offer & Reference Context',
      '## 3. Product Images & Media Gallery',
      '## 4. About This Item',
      '## 5. Product Description',
      '## 6. Product Information',
      '## 7. Backend Search Terms',
      '## 8. Field Provenance',
      '## 9. Revision Change Log',
      '## 10. Compliance Audit Summary',
    ]
    let prevIdx = -1
    for (const marker of orderMarkers) {
      const idx = mdText.indexOf(marker)
      expect(idx).toBeGreaterThan(prevIdx)
      prevIdx = idx
    }

    // Verify Amazon PDP HTML preview structure & zero external CDN links
    expect(htmlText).toContain('About this item')
    expect(htmlText).toContain('Product Description')
    expect(htmlText).toContain('Product Information')
    expect(htmlText).toContain('Backend Search Terms')
    expect(htmlText).toContain('COMPLIANT (PASSED)')
    expect(htmlText).not.toMatch(/<script[^>]+src=["']https?:\/\//i)
    expect(htmlText).not.toMatch(/<link[^>]+href=["']https?:\/\//i)
  })

  it('Scenario 4B: B0HJ17ZRGT competitor-reference new listing, existing ASIN audit/optimization, and blank-from-zero cross-check vs B0G357C349', async () => {
    const suite = await mountEcomSuite()
    cleanups.push(() => suite.dispose())

    const colB = (await suite.invoke('ecom_asin_collect', { asin: 'B0HJ17ZRGT' })).structured
    expect(colB.found).toBe(true)

    // 1. Use B0HJ17ZRGT as competitor reference to generate a differentiated new Listing
    await suite.invoke('listing_draft_save', {
      draftId: 'ref-b0hj17-new',
      origin: 'competitor_reference',
      categoryBreadcrumb: colB.product.categoryBreadcrumb,
      brand: 'AeroFold',
      price: '$23.99',
      title: 'AeroFold Collapsible 32oz Silicone Trail Bottle with Dual-Lock Lid and Clip for Hiking Camping',
      bullets: [
        'Half-Height Travel Compression: Folds flat to 4.7 inches after use to free space inside daypacks.',
        'Odor-Free Platinum Silicone: BPA-free resilient vessel resists drops and keeps water tasting clean.',
        'Dual Gasket Screw Closure: Double O-ring cap prevents leaks when tossed into gym totes or carry-ons.',
        'Wide Ice-Cube Mouth: 2.1-inch opening accepts full ice cubes and brushes for fast rinsing.',
        'Detaching Trail Carabiner: Anodized clip attaches smoothly to trekking packs and bike frames.',
      ],
      description:
        '<p><strong>Trail Hydration Without Bulk</strong></p><p>AeroFold delivers 32oz hydration in a lightweight silicone vessel built for mountain trails and air travel.</p>',
      searchTerms:
        'collapsible trail bottle 32oz silicone hiking water flask foldable canteen bpa free camping gear',
      technicalSpecs: { ...colB.product.technicalSpecs, Brand: 'AeroFold' },
      images: makePlannedImages('AeroFold 32oz Collapsible Bottle'),
      referenceAsins: ['B0HJ17ZRGT'],
      fieldSources: { title: 'inferred', bullets: 'inferred', capacity: 'scraped' },
    })

    const refSim = (await suite.invoke('compliance_similarity_check', { draftId: 'ref-b0hj17-new' }))
      .structured
    expect(refSim.comparisons.map((c) => c.asin)).toContain('B0G357C349')
    expect(refSim.blockingCount).toBe(0)

    // 2. Existing ASIN audit & optimization on B0HJ17ZRGT (revision 1 -> 2)
    await suite.invoke('listing_draft_save', {
      draftId: 'opt-b0hj17zrgt',
      asin: 'B0HJ17ZRGT',
      origin: 'existing_asin_audit',
      categoryBreadcrumb: colB.product.categoryBreadcrumb,
      brand: colB.product.brand,
      price: colB.product.price,
      title: colB.product.title,
      bullets: colB.product.bullets,
      description: colB.product.description,
      searchTerms: colB.product.searchTerms,
      technicalSpecs: colB.product.technicalSpecs,
      images: makePlannedImages('SummitFold 32oz Alpine Blue Bottle'),
      referenceAsins: ['B0G357C349'],
      fieldSources: { title: 'scraped', bullets: 'scraped', description: 'scraped' },
    })

    const optB = (
      await suite.invoke('listing_apply_patch', {
        draftId: 'opt-b0hj17zrgt',
        expectedRevision: 1,
        mode: 'user_edit',
        summary: 'Add color keyword and tighten bullet readability for US conversion.',
        patches: [
          {
            target: 'title',
            value:
              'SummitFold Foldable Camping Water Bottle 32oz Alpine Blue BPA-Free Silicone Travel Canteen with Leakproof Wide Mouth Cap and Carabiner',
            reason: 'Clarify primary color variant and improve scannability.',
          },
        ],
      })
    ).structured
    expect(optB.revision).toBe(2)

    const sumB = (await suite.invoke('compliance_audit_summary', { draftId: 'opt-b0hj17zrgt' })).structured
    expect(sumB.blockingCount).toBe(0)
    expect(sumB.canDeliverAsCompliant).toBe(true)

    // 3. Extract raw facts from B0HJ17ZRGT -> blank-from-zero cross-checked against B0G357C349
    const factsB = (
      await suite.invoke('ecom_asin_collect', { asin: 'B0HJ17ZRGT', extractBlankFactsOnly: true })
    ).structured
    await suite.invoke('listing_draft_save', {
      draftId: 'blank-from-b0hj17',
      origin: 'blank_from_asin_facts',
      brand: 'CanyonSip',
      price: '$24.95',
      title:
        'CanyonSip 32oz Packable Platinum Silicone Hydration Flask with Dual-Seal Lid for Hiking & Travel',
      bullets: [
        'Ultra-Compact 4.7-Inch Fold: Shrinks by nearly half when empty for effortless backpack packing.',
        'Clean-Taste Platinum Silicone: BPA-free flexible vessel resists lingering flavors and trail impacts.',
        'Leakproof Dual O-Ring Cap: Precision screw lid locks moisture inside during climbs and flights.',
        '2.1-Inch Ice-Ready Opening: Accepts standard ice cubes and cleaning brushes with zero effort.',
        'Trail-Ready Carabiner Clip: Attaches cleanly to daypack loops, strollers, and gym duffels.',
      ],
      description:
        '<p><strong>Designed for Every Mile</strong></p><p>CanyonSip combines full 32oz trail capacity with flexible platinum silicone that folds compactly once empty.</p>',
      searchTerms:
        'packable hydration flask 32oz silicone camping bottle folding canteen hiking travel bpa free',
      technicalSpecs: factsB.rawProductFacts.technicalSpecs,
      images: makePlannedImages('CanyonSip 32oz Packable Flask'),
      referenceAsins: ['B0HJ17ZRGT'],
    })
    const crossSim = (await suite.invoke('compliance_similarity_check', { draftId: 'blank-from-b0hj17' }))
      .structured
    expect(crossSim.comparisons.map((c) => c.asin)).toContain('B0G357C349')
    expect(crossSim.blockingCount).toBe(0)
  })

  it('Scenario 5: pure image input & explicit image generation binding + XSS escaping in HTML preview', async () => {
    const side = createScriptedSideCall(async (req) => ({
      status: 'ok',
      invocationId: req.invocationId,
      text: '{"findings":[]}',
      json: { findings: [] },
      usage: { tokens: { input: 50, output: 10, total: 60 }, credits: 1, creditSource: 'estimated' },
      latencyMs: 12,
      replayed: false,
    }))
    const suite = await mountEcomSuite({ sideCall: side })
    cleanups.push(() => suite.dispose())

    await suite.invoke('listing_draft_save', {
      draftId: 'image-flow-xss',
      origin: 'image_only',
      brand: 'PureTrail <script>alert("x")</script>',
      title: 'PureTrail 32oz Forest Olive Collapsible Silicone Travel Bottle with Carabiner Clip',
      bullets: [
        'Matte Olive Platinum Silicone: BPA-free collapsible bottle designed for compact packing.',
        'Anodized Carabiner Carry Loop: Securely clips onto hiking daypacks or gym duffels.',
        'Leakproof Wide-Mouth Cap: Easy ice insertion and quick hand or top-rack dishwasher cleanup.',
        'Shatterproof Outdoor Build: Absorbs drops on rocky trails without denting like metal flasks.',
        'Lightweight 6.4oz Empty Weight: Folds flat to save carry-on space between flights.',
      ],
      description:
        '<p>Crafted from flexible platinum-grade silicone for hikers and travelers who value compact gear.</p>',
      searchTerms: 'olive collapsible silicone water bottle hiking travel 32oz bpa free carabiner',
      images: [
        {
          slot: 1,
          role: 'main',
          status: 'generated',
          path: 'ecom/fixtures/images/main-white-1200.png',
          alt: 'Olive bottle studio shot',
        },
      ],
    })

    const imgAudit = (await suite.invoke('compliance_image_audit', { draftId: 'image-flow-xss' })).structured
    expect(imgAudit.aiAuditMode).toBe('side_call')
    expect(imgAudit.blockingCount).toBe(0)

    const rendered = (await suite.invoke('listing_render_deliverables', { draftId: 'image-flow-xss' }))
      .structured
    const html = decoder.decode(await suite.fs.read(rendered.paths.htmlPath))
    expect(html).not.toContain('<script>alert("x")</script>')
    expect(html).toContain('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;')
  })

  it('Scenario 6: real public Amazon US ASINs B085DTZQNZ & B08P5L81W1 — collect, audit, competitor-ref generation & blank 0->1 extraction', async () => {
    const suite = await mountEcomSuite()
    cleanups.push(() => suite.dispose())

    const owala = (await suite.invoke('ecom_asin_collect', { asin: 'B085DTZQNZ' })).structured
    const nalgene = (await suite.invoke('ecom_asin_collect', { asin: 'B08P5L81W1' })).structured
    expect(owala.found).toBe(true)
    expect(nalgene.found).toBe(true)
    expect(owala.dataOrigin).toBe('amazon-us-public-product-specs')
    expect(nalgene.dataOrigin).toBe('amazon-us-public-product-specs')

    // Audit both real US ASIN listings against shared rules
    const owalaAudit = (await suite.invoke('compliance_rules_check', { listing: owala.product })).structured
    const nalgeneAudit = (await suite.invoke('compliance_rules_check', { listing: nalgene.product }))
      .structured
    expect(owalaAudit.blockingCount).toBe(0)
    expect(nalgeneAudit.blockingCount).toBe(0)

    // Use both real ASINs as competitor references to create a differentiated new 32oz bottle listing
    await suite.invoke('listing_draft_save', {
      draftId: 'real-asin-competitor-ref',
      origin: 'competitor_reference',
      categoryBreadcrumb: owala.product.categoryBreadcrumb,
      brand: 'GlacierTrail',
      price: '$28.99',
      title:
        'GlacierTrail 32oz Insulated Stainless Steel Water Bottle with Dual-Flow Locking Lid & Straw for Travel Gym',
      bullets: [
        'Dual-Mode Drinking Lid: Sip cleanly through the internal straw upright or pour smoothly from the wide spout.',
        '24-Hour Cold Vacuum Core: Triple-layer stainless steel wall keeps trail water icy cold without exterior sweat.',
        'One-Hand Locking Flip Top: Integrated carry loop snaps upward to lock the push button inside packed bags.',
        'Wide Ice-Cube Mouth: 2.5-inch opening fits large ice cubes and standard brushes for effortless hand cleanup.',
        'BPA-Free & Cup-Holder Ready: Powder-coated 32oz body fits most car cup holders for commuting and gym days.',
      ],
      description:
        '<p><strong>Cold Hydration Built for Miles</strong></p><p>GlacierTrail pairs triple-wall vacuum insulation with a one-hand locking flip spout so you can sip upright on commutes or swig fast between sets.</p>',
      searchTerms:
        'insulated stainless steel water bottle 32oz straw lid leakproof sports flask gym travel cold 24h bpa free cup holder',
      technicalSpecs: {
        Brand: 'GlacierTrail',
        Capacity: '32 Fluid Ounces (946 ml)',
        Material: '18/8 Stainless Steel, BPA-Free Lid',
        Dimensions: '3.4 x 3.4 x 10.6 inches',
      },
      images: makePlannedImages('GlacierTrail 32oz Insulated Bottle'),
      referenceAsins: ['B085DTZQNZ', 'B08P5L81W1'],
      fieldSources: {
        title: 'inferred',
        bullets: 'inferred',
        capacity: 'scraped',
      },
    })

    const refSim = (
      await suite.invoke('compliance_similarity_check', { draftId: 'real-asin-competitor-ref' })
    ).structured
    expect(refSim.comparisons.map((c) => c.asin)).toEqual(
      expect.arrayContaining(['B085DTZQNZ', 'B08P5L81W1']),
    )
    expect(refSim.blockingCount).toBe(0)

    // Extract blank raw facts from Nalgene B08P5L81W1 (no brand leak) -> new blank 0->1 listing
    const blankNalgene = (
      await suite.invoke('ecom_asin_collect', { asin: 'B08P5L81W1', extractBlankFactsOnly: true })
    ).structured
    expect(blankNalgene.product).toBeNull()
    expect(blankNalgene.rawProductFacts.technicalSpecs.Brand).toBeUndefined()
    expect(JSON.stringify(blankNalgene.rawProductFacts)).not.toContain('Nalgene')

    await suite.invoke('listing_draft_save', {
      draftId: 'blank-from-b08p5l81w1',
      origin: 'blank_from_asin_facts',
      brand: 'EcoTrail',
      price: '$17.99',
      title:
        'EcoTrail 32oz Wide Mouth Recycled Copolyester Hiking Water Bottle BPA-Free Loop Cap for Backpacking',
      bullets: [
        'Recycled Eco Resin Body: Molded from BPA/BPS-free copolyester derived from 50% certified recycled material.',
        'Semi-Buttress Leakproof Threads: Precision cap seal prevents drips inside daypacks and camp duffels.',
        '63mm Backcountry Wide Mouth: Fits large ice cubes and attaches directly to common trail water filters.',
        'Tethered Loop-Top Lid: Attached screw cap prevents dropped or lost lids on rocky mountain switchbacks.',
        'Dishwasher Safe & Impact Tough: Built for cold or warm drinks at 6.25 oz empty weight for ultralight packs.',
      ],
      description:
        '<p><strong>Lighter Footprint on Every Trail</strong></p><p>EcoTrail combines a 63mm backcountry filter-compatible opening with shatter-resistant recycled copolyester.</p>',
      searchTerms:
        '32oz wide mouth hiking bottle bpa free recycled plastic leakproof backpacking canteen dishwasher safe loop cap',
      technicalSpecs: blankNalgene.rawProductFacts.technicalSpecs,
      images: makePlannedImages('EcoTrail 32oz Wide Mouth Bottle'),
      referenceAsins: ['B08P5L81W1'],
    })

    const blankSum = (await suite.invoke('compliance_audit_summary', { draftId: 'blank-from-b08p5l81w1' }))
      .structured
    expect(blankSum.canDeliverAsCompliant).toBe(true)
  })

  it('Scenario 7: brief.json syncs designated keywords & sessionPreferences into L1 rules check and L2 subjective audit', async () => {
    const side = createScriptedSideCall(async (req) => ({
      status: 'ok',
      invocationId: req.invocationId,
      text: JSON.stringify({
        findings: [
          {
            ruleId: 'SUBJ_SESSION_PREF',
            target: 'description',
            ruleOrigin: 'task_brief',
            severity: 'warning',
            message: 'Session preference requested highlighting commuter backpack fit.',
            evidence: 'description opening',
            rewriteGuidance: 'Mention commuter backpack sleeve in opening paragraph.',
          },
        ],
      }),
      json: {
        findings: [
          {
            ruleId: 'SUBJ_SESSION_PREF',
            target: 'description',
            ruleOrigin: 'task_brief',
            severity: 'warning',
            message: 'Session preference requested highlighting commuter backpack fit.',
            evidence: 'description opening',
            rewriteGuidance: 'Mention commuter backpack sleeve in opening paragraph.',
          },
        ],
      },
      usage: { tokens: { input: 80, output: 30, total: 110 }, credits: 1, creditSource: 'estimated' },
      latencyMs: 12,
      replayed: false,
    }))
    const suite = await mountEcomSuite({ sideCall: side })
    cleanups.push(() => suite.dispose())

    const draftId = 'brief-context-sync'
    await suite.invoke('listing_draft_save', {
      draftId,
      origin: 'new_from_zero',
      brand: 'PeakLite',
      title: 'PeakLite Water Bottle Travel: Foldable Silicone Canteen - 32oz',
      highlights:
        'Leakproof Dual Gasket Threaded Cap with Wide Ice Mouth, Food-Grade Platinum Silicone and Clip-On Aluminum Carabiner',
      bullets: [
        'Compact Folding Space Saver: Collapses to 4.8 inches when empty so commuters and travelers save daily pack space.',
        'Platinum Food-Grade Silicone: Shatterproof BPA-free body handles cold water and warm drinks from -4F to 140F.',
        'Leakproof Threaded Lid Seal: Dual silicone gasket keeps laptops and documents dry on flights and train commutes.',
        'Ice-Ready Wide Mouth Top: Fits full-size ice cubes and standard brushes for effortless daily sink rinsing.',
        'Carabiner Carry Clip Included: Attaches securely to daypacks, gym bags, or camping packs for hands-free carry.',
      ],
      description:
        'Designed for daily commuters and trail travelers who want 32oz hydration capacity without rigid bulk.',
      searchTerms: 'collapsible water bottle 32oz silicone travel canteen bpa free',
    })

    await suite.invoke('listing_brief_save', {
      draftId,
      designatedKeywords: {
        title: 'Foldable Silicone Canteen',
        highlights: 'Leakproof Dual Gasket',
        bullets: ['Platinum Food-Grade Silicone', 'missing keyword phrase'],
      },
      sessionPreferences: ['Emphasize commuter backpack fit'],
      missingDataPolicy: { customerInsightsProvided: false },
    })

    const rCheck = (await suite.invoke('compliance_rules_check', { draftId })).structured
    expect(rCheck.findings.some((f) => f.ruleId === 'BRIEF_KEYWORD_BULLET_MISSING')).toBe(true)
    expect(rCheck.keywordCoverage.some((k) => k.keyword === 'Foldable Silicone Canteen' && k.embedded)).toBe(
      true,
    )

    const subj = (await suite.invoke('compliance_subjective_audit', { draftId })).structured
    expect(subj.briefContextUsed.hasBrief).toBe(true)
    expect(subj.briefContextUsed.sessionPreferencesCount).toBe(1)
    expect(subj.findings.some((f) => f.checkLayer === 'subjective' && f.ruleOrigin === 'task_brief')).toBe(
      true,
    )
    // Verify isolated sideCall actually received brief context
    expect(JSON.stringify(side.calls[0].messages)).toContain('Emphasize commuter backpack fit')
    expect(JSON.stringify(side.calls[0].messages)).toContain('Foldable Silicone Canteen')
  })

  it('Scenario 8: compliance_asin_duplicate_check prioritizes Main Image > Secondary Images > Text Attributes (warning only) + reserved IP seam', async () => {
    const suite = await mountEcomSuite()
    cleanups.push(() => suite.dispose())

    // Case 1: Identical main image -> blocker (Priority 1), plus text overlap -> warning (Priority 3)
    const dupMain = (
      await suite.invoke('compliance_asin_duplicate_check', {
        market: 'US',
        targetAsin: {
          asin: 'B0TARGET01',
          title: 'TrailNova Collapsible Silicone Water Bottle 32oz Leakproof Camping',
          bullets: ['Collapsible silicone bottle 32oz leakproof camping'],
          mainImagePath: 'ecom/fixtures/images/main-white-1200.png',
        },
        referenceAsin: {
          asin: 'B0REF00001',
          title: 'TrailNova Collapsible Silicone Water Bottle 32oz Leakproof Camping',
          bullets: ['Collapsible silicone bottle 32oz leakproof camping'],
          mainImagePath: 'ecom/fixtures/images/main-white-1200.png',
        },
      })
    ).structured
    expect(dupMain.isDuplicateViolation).toBe(true)
    expect(dupMain.findings[0].ruleId).toBe('ASIN_DUP_MAIN_IMAGE')
    expect(dupMain.findings[0].severity).toBe('blocker')
    expect(dupMain.findings.at(-1).ruleId).toBe('ASIN_DUP_TEXT_ATTRIBUTES')
    expect(dupMain.findings.at(-1).severity).toBe('warning')
    expect(dupMain.ipCompliance.status).toBe('not_implemented')

    // Case 2: Different main & secondary images, high text similarity only -> warning only (NOT blocking)
    const textOnly = (
      await suite.invoke('compliance_asin_duplicate_check', {
        market: 'US',
        targetAsin: {
          asin: 'B0TARGET02',
          title: 'TrailNova Collapsible Silicone Water Bottle 32oz Leakproof',
          model: 'TN-32',
          mainImagePath: 'ecom/fixtures/images/main-white-1200.png',
        },
        referenceAsin: {
          asin: 'B0REF00002',
          title: 'TrailNova Collapsible Silicone Water Bottle 32oz Leakproof',
          model: 'TN-32',
          mainImagePath: 'ecom/fixtures/images/main-colored-1200.png',
        },
      })
    ).structured
    expect(textOnly.isDuplicateViolation).toBe(false)
    expect(textOnly.blockingCount).toBe(0)
    expect(textOnly.warningCount).toBeGreaterThan(0)
    expect(textOnly.findings[0].ruleId).toBe('ASIN_DUP_TEXT_ATTRIBUTES')
    expect(textOnly.findings[0].severity).toBe('warning')
  })
})
