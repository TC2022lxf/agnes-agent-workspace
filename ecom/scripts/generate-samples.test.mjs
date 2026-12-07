import { cp, mkdir, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { expect, it } from 'vitest'
import {
  createIsolatedEcomWorkspace,
  createScriptedSideCall,
  mountEcomSuite,
  REPO_ROOT,
} from '../tests/harness.mjs'

it('generates inspectable Amazon US MVP sample deliverables under ecom/samples/', async () => {
  const ws = await createIsolatedEcomWorkspace()
  const side = createScriptedSideCall(async (req) => ({
    status: 'ok',
    invocationId: req.invocationId,
    text: '{"findings":[]}',
    json: { findings: [] },
    usage: { tokens: { input: 50, output: 15, total: 65 }, credits: 1, creditSource: 'estimated' },
    latencyMs: 8,
    replayed: false,
  }))
  const suite = await mountEcomSuite({ workspace: ws, sideCall: side })

  try {
    // Sample 1: Real Amazon US ASINs B085DTZQNZ & B08P5L81W1 -> Competitor-Ref New Listing with real studio PNG
    const owala = (await suite.invoke('ecom_asin_collect', { asin: 'B085DTZQNZ' })).structured
    const nalgene = (await suite.invoke('ecom_asin_collect', { asin: 'B08P5L81W1' })).structured
    expect(owala.found && nalgene.found).toBe(true)

    const studioBytes = await suite.fs.read('ecom/fixtures/images/main-white-1200.png')
    await suite.fs.write('ecom/drafts/B085DTZQNZ-vs-B08P5L81W1-new/main-image.png', studioBytes)

    await suite.invoke('listing_draft_save', {
      draftId: 'B085DTZQNZ-vs-B08P5L81W1-new',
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
        'Item Weight': '14.4 Ounces',
      },
      images: [
        {
          slot: 1,
          role: 'main',
          status: 'generated',
          path: 'ecom/drafts/B085DTZQNZ-vs-B08P5L81W1-new/main-image.png',
          alt: 'GlacierTrail 32oz Insulated Water Bottle Studio Cutout on Pure White Background',
        },
        {
          slot: 2,
          role: 'secondary',
          status: 'planned',
          alt: 'Dual Sip and Pour Lid Diagram',
          prompt: 'Infographic showing upright straw sipping vs tilted wide-mouth pouring.',
          requirements: '1600x1600px feature callout',
        },
      ],
      referenceAsins: ['B085DTZQNZ', 'B08P5L81W1'],
      fieldSources: {
        title: 'inferred',
        bullets: 'inferred',
        capacity: 'scraped',
      },
    })
    const [simReal, ipReal, imgReal] = await Promise.all([
      suite.invoke('compliance_similarity_check', { draftId: 'B085DTZQNZ-vs-B08P5L81W1-new' }),
      suite.invoke('compliance_ip_check', { draftId: 'B085DTZQNZ-vs-B08P5L81W1-new' }),
      suite.invoke('compliance_image_audit', { draftId: 'B085DTZQNZ-vs-B08P5L81W1-new' }),
    ])
    const sumReal = (
      await suite.invoke('compliance_audit_summary', {
        draftId: 'B085DTZQNZ-vs-B08P5L81W1-new',
        similarityReport: simReal.structured,
        ipReport: ipReal.structured,
        imageReport: imgReal.structured,
      })
    ).structured
    expect(sumReal.canDeliverAsCompliant).toBe(true)
    await suite.invoke('listing_render_deliverables', { draftId: 'B085DTZQNZ-vs-B08P5L81W1-new' })

    // Sample 2: Extract raw physical specs from real ASIN B08P5L81W1 -> Blank ASIN 0->1 generation (planned images)
    const blankFacts = (
      await suite.invoke('ecom_asin_collect', { asin: 'B08P5L81W1', extractBlankFactsOnly: true })
    ).structured
    await suite.invoke('listing_draft_save', {
      draftId: 'B08P5L81W1-blank-from-zero',
      origin: 'blank_from_asin_facts',
      categoryBreadcrumb: blankFacts.rawProductFacts.categoryBreadcrumb,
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
      technicalSpecs: blankFacts.rawProductFacts.technicalSpecs,
      images: [
        {
          slot: 1,
          role: 'main',
          status: 'planned',
          alt: 'EcoTrail 32oz Wide Mouth Recycled Bottle on Pure White Background',
          prompt:
            'Isolated studio product photo of clear 32oz wide-mouth trail water bottle with tethered loop cap on #FFFFFF pure white background, 1600x1600px, zero badges.',
          requirements: '1600x1600px, pure white #FFFFFF background',
        },
      ],
      referenceAsins: ['B08P5L81W1'],
      fieldSources: {
        capacity: 'scraped',
        material: 'scraped',
        title: 'inferred',
        bullets: 'inferred',
      },
    })
    const [sim2, ip2, img2] = await Promise.all([
      suite.invoke('compliance_similarity_check', { draftId: 'B08P5L81W1-blank-from-zero' }),
      suite.invoke('compliance_ip_check', { draftId: 'B08P5L81W1-blank-from-zero' }),
      suite.invoke('compliance_image_audit', { draftId: 'B08P5L81W1-blank-from-zero' }),
    ])
    const sum2 = (
      await suite.invoke('compliance_audit_summary', {
        draftId: 'B08P5L81W1-blank-from-zero',
        similarityReport: sim2.structured,
        ipReport: ip2.structured,
        imageReport: img2.structured,
      })
    ).structured
    expect(sum2.canDeliverAsCompliant).toBe(true)
    await suite.invoke('listing_render_deliverables', { draftId: 'B08P5L81W1-blank-from-zero' })

    // Sample 3: B0G357C349 audit -> user-approved optimization -> rev 1 -> rev 2 Diff deliverables
    const colA = (await suite.invoke('ecom_asin_collect', { asin: 'B0G357C349' })).structured
    await suite.invoke('listing_draft_save', {
      draftId: 'B0G357C349-audit-optimized',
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
      images: [
        {
          slot: 1,
          role: 'main',
          status: 'planned',
          alt: 'TrailPeak 32oz Olive Collapsible Silicone Bottle on Pure White Background',
          prompt:
            'Studio product shot of olive collapsible silicone water bottle with carabiner on pure #FFFFFF white background, zero badges or text overlay.',
          requirements: '1600x1600px, 1:1 ratio, pure white #FFFFFF background',
        },
      ],
      referenceAsins: ['B0HJ17ZRGT'],
      fieldSources: {
        title: 'scraped',
        bullets: 'scraped',
        description: 'scraped',
        searchTerms: 'scraped',
      },
    })
    const rules1 = (await suite.invoke('compliance_rules_check', { draftId: 'B0G357C349-audit-optimized' }))
      .structured
    const searchPatch = rules1.findings.find((f) => f.ruleId === 'US_SEARCH_TERMS_MAX_BYTES')?.suggestedPatch
    expect(searchPatch).toBeTruthy()

    await suite.invoke('listing_apply_patch', {
      draftId: 'B0G357C349-audit-optimized',
      expectedRevision: 1,
      mode: 'user_edit',
      summary:
        'Remove promotional BEST SELLER!, Free Shipping, third-party trademark YETI, and trim searchTerms <= 250 bytes.',
      patches: [
        {
          target: 'title',
          value:
            'TrailPeak Collapsible Silicone Water Bottle 32oz BPA-Free Leakproof Wide Mouth Hiking Canteen with Carabiner Clip for Camping Travel',
          reason: 'Within 200-char US limit; removed BEST SELLER! promo violation.',
        },
        {
          target: 'bullets[3]',
          value:
            'CLIP-AND-GO CARABINER INCLUDED - Features an anodized aluminum D-ring clip and sturdy carry loop to attach securely to hiking packs, bike frames, or gym totes.',
          reason: 'Removed prohibited "Free Shipping for Prime" promotional text.',
        },
        {
          target: 'bullets[4]',
          value:
            'VERSATILE OUTDOOR COMPANION - Ideal 32 oz hydration capacity for trail running, camping trips, flights, and daily commuting with rugged shatterproof silicone durability.',
          reason: 'Removed third-party YETI trademark mention.',
        },
        searchPatch,
      ],
    })
    const [sim1, ip1, img1] = await Promise.all([
      suite.invoke('compliance_similarity_check', { draftId: 'B0G357C349-audit-optimized' }),
      suite.invoke('compliance_ip_check', { draftId: 'B0G357C349-audit-optimized' }),
      suite.invoke('compliance_image_audit', { draftId: 'B0G357C349-audit-optimized' }),
    ])
    const sum1 = (
      await suite.invoke('compliance_audit_summary', {
        draftId: 'B0G357C349-audit-optimized',
        similarityReport: sim1.structured,
        ipReport: ip1.structured,
        imageReport: img1.structured,
      })
    ).structured
    expect(sum1.canDeliverAsCompliant).toBe(true)
    await suite.invoke('listing_render_deliverables', { draftId: 'B0G357C349-audit-optimized' })

    // Sample 4: 2-round auto-fix cap reached -> ESCALATE_TO_USER demo
    await suite.invoke('listing_draft_save', {
      draftId: 'escalation-2rounds-demo',
      origin: 'new_from_zero',
      brand: 'CrestFlow',
      price: '$23.50',
      title: 'CrestFlow Best Seller Collapsible Silicone Water Bottle 32oz Hiking Canteen!',
      bullets: [
        'Compact Folding Space Saver: Folds down to half height when empty for easy carry-on packing.',
        'Platinum Food-Grade Silicone: Shatterproof BPA-free material safe for cold and warm beverages.',
        'Leakproof Threaded Lid: Dual silicone seal prevents drips inside backpacks and gym bags.',
        'Wide Ice-Cube Mouth: Fits ice cubes and standard brushes for effortless daily cleaning.',
        'Aluminum Carabiner Clip: Attaches securely to daypacks, bike frames, or hiking gear.',
      ],
      description:
        '<p>Packable 32oz silicone water bottle engineered for hikers, campers, and frequent flyers.</p>',
      searchTerms: 'collapsible silicone water bottle 32oz hiking camping travel flask',
      images: [
        {
          slot: 1,
          role: 'main',
          status: 'planned',
          alt: 'CrestFlow bottle studio shot',
          prompt: 'Isolated bottle on pure white #FFFFFF background',
        },
      ],
    })
    await suite.invoke('listing_apply_patch', {
      draftId: 'escalation-2rounds-demo',
      expectedRevision: 1,
      mode: 'auto_fix',
      summary: 'Auto-fix round 1: remove forbidden exclamation mark.',
      patches: [
        {
          target: 'title',
          value: 'CrestFlow Best Seller Collapsible Silicone Water Bottle 32oz Hiking Canteen',
          reason: 'Remove ! punctuation.',
        },
      ],
    })
    await suite.invoke('listing_apply_patch', {
      draftId: 'escalation-2rounds-demo',
      expectedRevision: 2,
      mode: 'auto_fix',
      summary: 'Auto-fix round 2: refine copy while promotional phrase conflict remains.',
      patches: [
        {
          target: 'title',
          value: 'CrestFlow Best Seller Collapsible Silicone Water Bottle 32oz Travel Canteen',
          reason: 'Second auto-fix attempt.',
        },
      ],
    })
    const sum3 = (await suite.invoke('compliance_audit_summary', { draftId: 'escalation-2rounds-demo' }))
      .structured
    expect(sum3.nextRequiredAction).toBe('ESCALATE_TO_USER')
    await suite.invoke('listing_render_deliverables', { draftId: 'escalation-2rounds-demo' })

    const samplesRoot = resolve(REPO_ROOT, 'ecom/samples')
    await mkdir(samplesRoot, { recursive: true })
    for (const id of [
      'B085DTZQNZ-vs-B08P5L81W1-new',
      'B08P5L81W1-blank-from-zero',
      'B0G357C349-audit-optimized',
      'escalation-2rounds-demo',
    ]) {
      const dest = join(samplesRoot, id)
      await rm(dest, { recursive: true, force: true })
      await cp(join(ws.dir, 'ecom/drafts', id), dest, { recursive: true })
    }
  } finally {
    await suite.dispose()
    await ws.cleanup()
  }
})
