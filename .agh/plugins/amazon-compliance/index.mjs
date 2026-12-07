import { defineAgnesPlugin, defineTool, readOnlyTool, toolError, writeTool } from '@agnes/plugin-runtime'
import { Type } from '@sinclair/typebox'
import { checkPlannedImagePrompt, inspectImageBytes } from './lib/image-inspector.mjs'
import {
  DRAFTS_DIR,
  DRAFT_ID_REGEX,
  evaluateDeterministicRules,
  loadSharedRules,
} from './lib/rules-engine.mjs'
import { runIsolatedSideCall } from './lib/sidecall-audit.mjs'

const decoder = new TextDecoder()

const ListingInlineSchema = Type.Object(
  {
    asin: Type.Optional(Type.String()),
    brand: Type.Optional(Type.String()),
    title: Type.String(),
    bullets: Type.Array(Type.String()),
    description: Type.String(),
    searchTerms: Type.String(),
    images: Type.Optional(Type.Array(Type.Object({}, { additionalProperties: true }))),
  },
  { additionalProperties: true },
)

function assertValidDraftId(draftId) {
  if (
    typeof draftId !== 'string' ||
    !DRAFT_ID_REGEX.test(draftId) ||
    draftId.includes('..') ||
    draftId.includes('/') ||
    draftId.includes('\\')
  ) {
    throw new Error(`INVALID_DRAFT_ID: "${String(draftId)}" is not a valid draft identifier.`)
  }
}

async function resolveDraftOrListing(fs, args) {
  if (args.draftId) {
    assertValidDraftId(args.draftId)
    const path = `${DRAFTS_DIR}/${args.draftId}/draft.json`
    const bytes = await fs.read(path)
    const draft = JSON.parse(decoder.decode(bytes))
    return { draft, listing: draft, draftPath: path }
  }
  if (args.listing) {
    return { draft: null, listing: args.listing, draftPath: null }
  }
  throw new Error('MISSING_INPUT: provide either draftId or listing.')
}

function tokenize(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2)
}

function jaccard(a, b) {
  const sA = new Set(a)
  const sB = new Set(b)
  if (sA.size === 0 || sB.size === 0) return 0
  let inter = 0
  for (const t of sA) if (sB.has(t)) inter += 1
  return inter / (sA.size + sB.size - inter)
}

export const complianceRulesCheckTool = defineTool({
  name: 'compliance_rules_check',
  description:
    'Run deterministic Amazon US compliance checks against shared ecom/rules/us-listing-rules.json (exact chars, UTF-8 bytes, HTML, prohibited terms, structure).',
  parameters: Type.Object(
    {
      draftId: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
      listing: Type.Optional(ListingInlineSchema),
      market: Type.Optional(Type.Union([Type.Literal('US')])),
    },
    { additionalProperties: false },
  ),
  meta: {
    ...readOnlyTool,
    discoveryGroup: 'amazon-compliance',
  },
  async execute(args, ctx) {
    ctx.signal.throwIfAborted()
    let resolved
    try {
      resolved = await resolveDraftOrListing(ctx.fs, args)
    } catch (err) {
      return toolError(err.message)
    }
    const { rules, rulesSource, rulesHash } = await loadSharedRules(ctx.fs)
    const evalOut = evaluateDeterministicRules(resolved.listing, rules)
    const result = {
      checkType: 'rules',
      market: args.market ?? 'US',
      draftId: resolved.draft?.draftId ?? null,
      revision: resolved.draft?.revision ?? null,
      rulesSource,
      rulesHash,
      blockingCount: evalOut.blockingCount,
      warningCount: evalOut.warningCount,
      canDeliverAsCompliant: evalOut.blockingCount === 0,
      metrics: evalOut.metrics,
      findings: evalOut.findings,
    }
    return {
      content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      structured: result,
    }
  },
})

export const complianceSimilarityCheckTool = defineTool({
  name: 'compliance_similarity_check',
  description:
    'Check whether a Listing duplicates or closely copies competitor ASINs using lexical overlap plus an isolated sideCall AI semantic judgment.',
  parameters: Type.Object(
    {
      draftId: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
      listing: Type.Optional(ListingInlineSchema),
      candidates: Type.Optional(
        Type.Array(
          Type.Object(
            {
              asin: Type.String({ minLength: 10, maxLength: 10 }),
              title: Type.String(),
              brand: Type.Optional(Type.String()),
              bullets: Type.Optional(Type.Array(Type.String())),
              url: Type.Optional(Type.String()),
            },
            { additionalProperties: true },
          ),
          { maxItems: 10 },
        ),
      ),
      deadlineMs: Type.Optional(Type.Integer({ minimum: 100, maximum: 120000 })),
    },
    { additionalProperties: false },
  ),
  meta: {
    ...readOnlyTool,
    discoveryGroup: 'amazon-compliance',
  },
  async execute(args, ctx) {
    ctx.signal.throwIfAborted()
    let resolved
    try {
      resolved = await resolveDraftOrListing(ctx.fs, args)
    } catch (err) {
      return toolError(err.message)
    }
    const { rules, rulesHash } = await loadSharedRules(ctx.fs)
    const simCfg = rules.similarity ?? {}
    const highTitle = simCfg.highRiskTitleOverlap ?? 0.72
    const highBullet = simCfg.highRiskBulletOverlap ?? 0.65
    const warnTitle = simCfg.warningTitleOverlap ?? 0.5

    let candidates = args.candidates ?? []
    if (candidates.length === 0) {
      try {
        const entries = await ctx.fs.list('ecom/fixtures/asins')
        for (const e of entries) {
          const name = typeof e === 'string' ? e : e?.name
          if (!name || !name.endsWith('.json')) continue
          const data = JSON.parse(decoder.decode(await ctx.fs.read(`ecom/fixtures/asins/${name}`)))
          if (resolved.listing.asin && data.asin === resolved.listing.asin) continue
          candidates.push(data)
        }
      } catch {
        // Optional auto-discovery
      }
    }

    const comparisons = []
    const findings = []
    let seq = 1
    const targetTitleTokens = tokenize(resolved.listing.title)
    const targetBulletTokens = tokenize((resolved.listing.bullets ?? []).join(' '))

    for (const c of candidates) {
      const titleOverlap = Number(jaccard(targetTitleTokens, tokenize(c.title)).toFixed(4))
      const bulletOverlap = Number(
        jaccard(targetBulletTokens, tokenize((c.bullets ?? []).join(' '))).toFixed(4),
      )
      comparisons.push({
        asin: c.asin,
        titleOverlap,
        bulletOverlap,
        url: c.url ?? `https://www.amazon.com/dp/${c.asin}`,
      })
      if (titleOverlap >= highTitle || bulletOverlap >= highBullet) {
        findings.push({
          id: `sim-${seq++}`,
          ruleId: 'US_SIMILARITY_DUPLICATE_HIGH',
          target: titleOverlap >= highTitle ? 'title' : 'bullets',
          category: 'similar_asin',
          severity: 'blocker',
          message: `High duplicate similarity with ASIN ${c.asin} (titleOverlap=${titleOverlap}, bulletOverlap=${bulletOverlap}). Rewrite angle/phrasing to avoid duplicate listing or copy infringement.`,
          evidence: `${c.asin} (${c.url ?? `https://www.amazon.com/dp/${c.asin}`})`,
          suggestedPatch: {
            target: titleOverlap >= highTitle ? 'title' : 'bullets[0]',
            value:
              titleOverlap >= highTitle
                ? `${resolved.listing.brand || 'Unique'} ${resolved.listing.title}`
                : `Differentiated feature highlight distinct from ${c.asin}.`,
            reason: `Differentiate copy from similar ASIN ${c.asin}.`,
          },
        })
      } else if (titleOverlap >= warnTitle) {
        findings.push({
          id: `sim-${seq++}`,
          ruleId: 'US_SIMILARITY_WARNING',
          target: 'title',
          category: 'similar_asin',
          severity: 'warning',
          message: `Moderate keyword overlap with ASIN ${c.asin} (titleOverlap=${titleOverlap}); ensure brand and selling points remain differentiated.`,
          evidence: `${c.asin} (${c.url ?? `https://www.amazon.com/dp/${c.asin}`})`,
        })
      }
    }

    const sideRes = await runIsolatedSideCall(ctx, {
      label: 'ecom.compliance.similarity',
      deadlineMs: args.deadlineMs ?? 20_000,
      system:
        'You are an independent Amazon US Listing similarity & duplicate-listing compliance auditor. Return strictly JSON: {"riskLevel":"low|medium|high","findings":[{"target":"title|bullets|description","severity":"blocker|warning","message":"...","evidence":"..."}]}.',
      userContent: [
        {
          type: 'text',
          text: JSON.stringify({
            targetListing: {
              title: resolved.listing.title,
              bullets: resolved.listing.bullets,
              brand: resolved.listing.brand,
            },
            similarCandidates: candidates.slice(0, 5).map((c) => ({
              asin: c.asin,
              brand: c.brand,
              title: c.title,
              bullets: (c.bullets ?? []).slice(0, 3),
            })),
            lexicalComparisons: comparisons,
          }),
        },
      ],
    })

    if (sideRes.ok && sideRes.json && Array.isArray(sideRes.json.findings)) {
      for (const aiF of sideRes.json.findings) {
        if (!aiF || typeof aiF.message !== 'string') continue
        findings.push({
          id: `sim-ai-${seq++}`,
          ruleId: 'US_SIMILARITY_AI_AUDIT',
          target: typeof aiF.target === 'string' ? aiF.target : 'title',
          category: 'similar_asin',
          severity: aiF.severity === 'blocker' ? 'blocker' : 'warning',
          message: aiF.message,
          evidence: typeof aiF.evidence === 'string' ? aiF.evidence : 'isolated sideCall analysis',
        })
      }
    }

    const blockingCount = findings.filter((f) => f.severity === 'blocker').length
    const warningCount = findings.filter((f) => f.severity === 'warning').length
    const incomplete = sideRes.mode === 'timeout' || sideRes.mode === 'error' || sideRes.mode === 'cancelled'
    const result = {
      checkType: 'similarity',
      draftId: resolved.draft?.draftId ?? null,
      rulesHash,
      aiAuditMode: sideRes.mode,
      aiAuditReason: sideRes.reason ?? null,
      comparisons,
      blockingCount,
      warningCount,
      canDeliverAsCompliant: blockingCount === 0 && !incomplete,
      findings,
    }
    return {
      content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      structured: result,
    }
  },
})

export const complianceIpCheckTool = defineTool({
  name: 'compliance_ip_check',
  description:
    'Check listing text for third-party trademark/brand IP risks using shared watchlist, future Trademark API seam, and isolated sideCall contextual judgment.',
  parameters: Type.Object(
    {
      draftId: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
      listing: Type.Optional(ListingInlineSchema),
      deadlineMs: Type.Optional(Type.Integer({ minimum: 100, maximum: 120000 })),
    },
    { additionalProperties: false },
  ),
  meta: {
    ...readOnlyTool,
    discoveryGroup: 'amazon-compliance',
  },
  async execute(args, ctx) {
    ctx.signal.throwIfAborted()
    let resolved
    try {
      resolved = await resolveDraftOrListing(ctx.fs, args)
    } catch (err) {
      return toolError(err.message)
    }
    const { rules, rulesHash } = await loadSharedRules(ctx.fs)
    const ownBrand = String(resolved.listing.brand ?? '').trim().toLowerCase()
    const watchlist = (rules.prohibitedTerms?.highRiskBrands ?? []).filter(
      (b) => b.toLowerCase() !== ownBrand,
    )

    const fieldsToScan = [
      ['title', resolved.listing.title ?? ''],
      ...(resolved.listing.bullets ?? []).map((b, i) => [`bullets[${i}]`, b]),
      ['description', resolved.listing.description ?? ''],
      ['searchTerms', resolved.listing.searchTerms ?? ''],
    ]

    const hits = []
    for (const [target, text] of fieldsToScan) {
      for (const brand of watchlist) {
        const re = new RegExp(`\\b${brand.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i')
        if (re.test(String(text))) {
          const isCompatiblePhrase = new RegExp(`compatible\\s+with\\s+[^.]*\\b${brand}\\b`, 'i').test(
            String(text),
          )
          hits.push({ target, brand, isCompatiblePhrase, snippet: String(text).slice(0, 220) })
        }
      }
    }

    const sideRes = await runIsolatedSideCall(ctx, {
      label: 'ecom.compliance.ip',
      deadlineMs: args.deadlineMs ?? 20_000,
      system:
        'You are an Amazon US Trademark & IP compliance auditor. Distinguish infringing third-party brand usage from legitimate "compatible with <Brand>" phrasing. Return JSON: {"findings":[{"target":"...","brand":"...","severity":"blocker|warning","message":"...","suggestedReplacement":"..."}]}.',
      userContent: [
        {
          type: 'text',
          text: JSON.stringify({
            ownBrand: resolved.listing.brand ?? null,
            trademarkApiConnected: false,
            watchlistHits: hits,
            title: resolved.listing.title,
            bullets: resolved.listing.bullets,
            searchTerms: resolved.listing.searchTerms,
          }),
        },
      ],
    })

    const findings = []
    let seq = 1
    if (sideRes.ok && sideRes.json && Array.isArray(sideRes.json.findings)) {
      for (const aiF of sideRes.json.findings) {
        if (!aiF || typeof aiF.message !== 'string') continue
        const target = typeof aiF.target === 'string' ? aiF.target : 'bullets[0]'
        findings.push({
          id: `ip-ai-${seq++}`,
          ruleId: 'US_IP_TRADEMARK_AI_RISK',
          target,
          category: 'trademark_ip',
          severity: aiF.severity === 'warning' ? 'warning' : 'blocker',
          message: aiF.message,
          evidence: typeof aiF.brand === 'string' ? `brand=${aiF.brand}` : 'isolated sideCall IP audit',
          ...(typeof aiF.suggestedReplacement === 'string' && aiF.suggestedReplacement
            ? {
                suggestedPatch: {
                  target,
                  value: aiF.suggestedReplacement,
                  reason: 'Remove third-party trademark risk.',
                },
              }
            : {}),
        })
      }
    } else {
      // Deterministic watchlist evaluation
      for (const h of hits) {
        const severity = h.isCompatiblePhrase && h.target !== 'searchTerms' ? 'warning' : 'blocker'
        const originalText = h.target === 'title'
          ? resolved.listing.title
          : h.target === 'description'
            ? resolved.listing.description
            : h.target === 'searchTerms'
              ? resolved.listing.searchTerms
              : resolved.listing.bullets?.[Number(h.target.match(/\[(\d+)\]/)?.[1] ?? 0)] ?? ''
        const cleaned = String(originalText)
          .replace(new RegExp(`\\b${h.brand.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'gi'), '')
          .replace(/\s{2,}/g, ' ')
          .trim()
        findings.push({
          id: `ip-${seq++}`,
          ruleId: h.target === 'searchTerms' ? 'US_SEARCH_TERMS_BRAND_IP' : 'US_TRADEMARK_WATCHLIST_HIT',
          target: h.target,
          category: 'trademark_ip',
          severity,
          message:
            severity === 'warning'
              ? `Third-party brand "${h.brand}" appears in compatibility context (${h.target}); confirm authorized compatibility claim.`
              : `Third-party brand "${h.brand}" detected in ${h.target}; unauthorized brand references risk IP takedown.`,
          evidence: h.snippet,
          suggestedPatch: {
            target: h.target,
            value: cleaned,
            reason: `Remove third-party brand "${h.brand}" from ${h.target}.`,
          },
        })
      }
    }

    const blockingCount = findings.filter((f) => f.severity === 'blocker').length
    const warningCount = findings.filter((f) => f.severity === 'warning').length
    const incomplete = sideRes.mode === 'timeout' || sideRes.mode === 'error' || sideRes.mode === 'cancelled'
    const result = {
      checkType: 'ip',
      draftId: resolved.draft?.draftId ?? null,
      rulesHash,
      trademarkApiConnected: false,
      trademarkApiSeam: 'ready-for-uspto-euipo-adapter',
      aiAuditMode: sideRes.mode,
      aiAuditReason: sideRes.reason ?? null,
      blockingCount,
      warningCount,
      canDeliverAsCompliant: blockingCount === 0 && !incomplete,
      findings,
    }
    return {
      content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      structured: result,
    }
  },
})

export const complianceImageAuditTool = defineTool({
  name: 'compliance_image_audit',
  description:
    'Audit Amazon US planned image prompts and/or real PNG/JPEG image files (dimensions, aspect ratio, pure-white border ratio, and isolated visual sideCall check).',
  parameters: Type.Object(
    {
      draftId: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
      images: Type.Optional(
        Type.Array(
          Type.Object(
            {
              slot: Type.Optional(Type.Integer({ minimum: 1, maximum: 12 })),
              role: Type.Optional(Type.Union([Type.Literal('main'), Type.Literal('secondary')])),
              status: Type.Optional(
                Type.Union([Type.Literal('planned'), Type.Literal('generated'), Type.Literal('uploaded')]),
              ),
              path: Type.Optional(Type.String()),
              prompt: Type.Optional(Type.String()),
              alt: Type.Optional(Type.String()),
              requirements: Type.Optional(Type.String()),
            },
            { additionalProperties: true },
          ),
          { maxItems: 12 },
        ),
      ),
      deadlineMs: Type.Optional(Type.Integer({ minimum: 100, maximum: 120000 })),
    },
    { additionalProperties: false },
  ),
  meta: {
    ...readOnlyTool,
    discoveryGroup: 'amazon-compliance',
  },
  async execute(args, ctx) {
    ctx.signal.throwIfAborted()
    let images = args.images ?? null
    let draftId = null
    if (!images && args.draftId) {
      try {
        const resolved = await resolveDraftOrListing(ctx.fs, { draftId: args.draftId })
        images = resolved.listing.images ?? []
        draftId = resolved.draft?.draftId ?? null
      } catch (err) {
        return toolError(err.message)
      }
    }
    if (!images) {
      return toolError('MISSING_INPUT: provide either draftId or images array.')
    }

    const { rules, rulesHash } = await loadSharedRules(ctx.fs)
    const mainRules = rules.images?.main ?? {}
    const secRules = rules.images?.secondary ?? {}
    const minPx = mainRules.minLongestSidePx ?? 1000
    const whiteThreshold = mainRules.whiteRgbThreshold ?? 245
    const minWhiteRatio = mainRules.minWhiteBorderRatio ?? 0.88
    const [minAr, maxAr] = mainRules.allowedAspectRatioRange ?? [0.8, 1.25]

    const findings = []
    const inspectedImages = []
    let seq = 1
    let lastSideMode = 'not_needed_planned_only'
    let lastSideReason = null

    for (let i = 0; i < images.length; i += 1) {
      const img = images[i]
      const slot = img.slot ?? i + 1
      const role = img.role ?? (slot === 1 ? 'main' : 'secondary')
      const status = img.status ?? (img.path ? 'generated' : 'planned')
      const target = `images[${i}]`

      if (status === 'planned' && !img.path) {
        const promptFindings = checkPlannedImagePrompt({ ...img, slot, role })
        for (const pf of promptFindings) findings.push({ id: `img-${seq++}`, ...pf })
        inspectedImages.push({ slot, role, status: 'planned', pixelChecked: false })
        continue
      }

      if (!img.path) {
        findings.push({
          id: `img-${seq++}`,
          ruleId: 'US_IMAGE_MISSING_PATH',
          target,
          category: 'image_spec',
          severity: 'blocker',
          message: `Image slot ${slot} is marked "${status}" but has no workspace file path.`,
          evidence: JSON.stringify(img),
        })
        continue
      }

      let bytes
      try {
        bytes = await ctx.fs.read(img.path)
      } catch (err) {
        findings.push({
          id: `img-${seq++}`,
          ruleId: 'US_IMAGE_UNREADABLE',
          target,
          category: 'image_spec',
          severity: 'blocker',
          message: `Unable to read image file at "${img.path}": ${err.message}`,
          evidence: img.path,
        })
        continue
      }

      let info
      try {
        info = inspectImageBytes(bytes, whiteThreshold)
      } catch (err) {
        findings.push({
          id: `img-${seq++}`,
          ruleId: 'US_IMAGE_CORRUPT_OR_UNSUPPORTED',
          target,
          category: 'image_spec',
          severity: 'blocker',
          message: `Image "${img.path}" failed binary validation: ${err.message}`,
          evidence: img.path,
        })
        continue
      }

      inspectedImages.push({ slot, role, status, path: img.path, pixelChecked: true, ...info })
      const longestSide = Math.max(info.width, info.height)
      const reqMin = role === 'main' ? minPx : secRules.minLongestSidePx ?? 1000
      if (longestSide < reqMin) {
        findings.push({
          id: `img-${seq++}`,
          ruleId: 'US_IMAGE_LOW_RESOLUTION',
          target,
          category: 'image_spec',
          severity: 'blocker',
          message: `Image slot ${slot} (${info.width}x${info.height}px) has longest side ${longestSide}px, below Amazon US minimum ${reqMin}px for zoom.`,
          evidence: `${info.width}x${info.height}`,
        })
      }

      if (role === 'main') {
        if (info.aspectRatio < minAr || info.aspectRatio > maxAr) {
          findings.push({
            id: `img-${seq++}`,
            ruleId: 'US_MAIN_IMAGE_ASPECT_RATIO',
            target,
            category: 'image_spec',
            severity: 'warning',
            message: `Main image aspect ratio ${info.aspectRatio} is outside recommended ${minAr}..${maxAr}.`,
            evidence: `${info.width}x${info.height}`,
          })
        }
        if (mainRules.requirePureWhiteBg && info.whiteBorderRatio !== null && info.whiteBorderRatio < minWhiteRatio) {
          findings.push({
            id: `img-${seq++}`,
            ruleId: 'US_MAIN_IMAGE_NOT_WHITE_BG',
            target,
            category: 'image_spec',
            severity: 'blocker',
            message: `Main image border pure-white ratio is ${(info.whiteBorderRatio * 100).toFixed(1)}%, below required ${(minWhiteRatio * 100).toFixed(0)}% (#FFFFFF RGB >= ${whiteThreshold}).`,
            evidence: `whiteBorderRatio=${info.whiteBorderRatio}`,
            suggestedPatch: {
              target,
              value: {
                ...img,
                status: 'planned',
                prompt: `${img.prompt || 'Studio product photo'} — regenerate isolated on pure solid white #FFFFFF background with no props, text, or badges.`,
              },
              reason: 'Regenerate main image on pure #FFFFFF white background.',
            },
          })
        }
      }

      // Optional isolated visual sideCall audit for generated/uploaded images
      const b64 = Buffer.from(bytes).toString('base64')
      const mediaType = info.format === 'jpeg' ? 'image/jpeg' : 'image/png'
      const sideRes = await runIsolatedSideCall(ctx, {
        label: 'ecom.compliance.image',
        deadlineMs: args.deadlineMs ?? 20_000,
        requireImageInput: true,
        system:
          'You are an Amazon US Main/Secondary Image compliance auditor. Check for watermarks, promo badges, text overlays on main image, or mismatched product visual. Return JSON: {"findings":[{"severity":"blocker|warning","message":"..."}]}.',
        userContent: [
          { type: 'text', text: `Audit Amazon US ${role} image slot ${slot} (${img.alt ?? ''}).` },
          { type: 'image', data: b64, mimeType: mediaType },
        ],
      })
      lastSideMode = sideRes.mode
      lastSideReason = sideRes.reason ?? null
      if (sideRes.ok && sideRes.json && Array.isArray(sideRes.json.findings)) {
        for (const vf of sideRes.json.findings) {
          if (!vf || typeof vf.message !== 'string') continue
          findings.push({
            id: `img-ai-${seq++}`,
            ruleId: 'US_IMAGE_VISUAL_AI_AUDIT',
            target,
            category: 'image_spec',
            severity: vf.severity === 'blocker' ? 'blocker' : 'warning',
            message: vf.message,
            evidence: `visual sideCall on ${img.path}`,
          })
        }
      }
    }

    const blockingCount = findings.filter((f) => f.severity === 'blocker').length
    const warningCount = findings.filter((f) => f.severity === 'warning').length
    const incomplete =
      lastSideMode === 'timeout' || lastSideMode === 'error' || lastSideMode === 'cancelled'
    const result = {
      checkType: 'image',
      draftId,
      rulesHash,
      aiAuditMode: lastSideMode,
      aiAuditReason: lastSideReason,
      inspectedImages,
      blockingCount,
      warningCount,
      canDeliverAsCompliant: blockingCount === 0 && !incomplete,
      findings,
    }
    return {
      content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      structured: result,
    }
  },
})

export const complianceAuditSummaryTool = defineTool({
  name: 'compliance_audit_summary',
  description:
    'Aggregate rule, similarity, IP, and image audit results, persist compliance-report.json, update draft auditState, and enforce ESCALATE_TO_USER if blockers remain at maxAutoFixRounds.',
  parameters: Type.Object(
    {
      draftId: Type.String({ minLength: 1, maxLength: 64 }),
      similarityReport: Type.Optional(Type.Object({}, { additionalProperties: true })),
      ipReport: Type.Optional(Type.Object({}, { additionalProperties: true })),
      imageReport: Type.Optional(Type.Object({}, { additionalProperties: true })),
    },
    { additionalProperties: false },
  ),
  meta: {
    ...writeTool,
    isDestructive: false,
    requiresApproval: 'never',
    discoveryGroup: 'amazon-compliance',
  },
  async execute(args, ctx) {
    ctx.signal.throwIfAborted()
    try {
      assertValidDraftId(args.draftId)
    } catch (err) {
      return toolError(err.message)
    }
    const dir = `${DRAFTS_DIR}/${args.draftId}`
    let draft
    try {
      draft = JSON.parse(decoder.decode(await ctx.fs.read(`${dir}/draft.json`)))
    } catch {
      return toolError(`DRAFT_NOT_FOUND: no draft found at ${dir}/draft.json`)
    }

    const { rules, rulesHash } = await loadSharedRules(ctx.fs)
    const rulesOut = evaluateDeterministicRules(draft, rules)
    const mergedFindings = [...rulesOut.findings]
    const subCheckModes = { rules: 'deterministic' }
    const incompleteChecks = []

    for (const [label, sub] of [
      ['similarity', args.similarityReport],
      ['ip', args.ipReport],
      ['image', args.imageReport],
    ]) {
      if (!sub) continue
      const mode = String(sub.aiAuditMode ?? 'unknown')
      subCheckModes[label] = mode
      if (mode === 'timeout' || mode === 'error' || mode === 'cancelled') {
        incompleteChecks.push({ check: label, mode, reason: sub.aiAuditReason ?? null })
      }
      if (Array.isArray(sub.findings)) {
        for (const f of sub.findings) mergedFindings.push(f)
      }
    }

    const blockingCount = mergedFindings.filter((f) => f.severity === 'blocker').length
    const warningCount = mergedFindings.filter((f) => f.severity === 'warning').length
    const infoCount = mergedFindings.filter((f) => f.severity === 'info').length
    const maxAutoFixRounds = rules.workflow?.maxAutoFixRounds ?? 2
    const autoFixRound = draft.autoFixRound ?? 0
    const isBlocked = blockingCount > 0
    const canDeliverAsCompliant = !isBlocked && incompleteChecks.length === 0
    const mustEscalate = isBlocked && autoFixRound >= maxAutoFixRounds

    const escalationChoices = mustEscalate
      ? [
          {
            id: 'trim_to_rule',
            title: 'Prioritize strict compliance',
            description:
              'Apply automated rule-safe trimming/replacements to clear all blockers even if some descriptive phrasing is shortened.',
          },
          {
            id: 'manual_rewrite',
            title: 'Provide your preferred wording',
            description:
              'Tell the assistant which selling points must stay and edit the blocked fields together with mode="user_edit".',
          },
          {
            id: 'keep_for_manual_review',
            title: 'Keep draft with explicit risk flag',
            description:
              'Save this draft as-is for manual Seller Central review without marking it compliant.',
          },
        ]
      : []

    const nextRequiredAction = mustEscalate
      ? 'ESCALATE_TO_USER'
      : isBlocked
        ? draft.origin === 'existing_asin_audit'
          ? 'AWAIT_USER_APPROVAL_TO_PATCH'
          : 'AUTO_FIX_OR_PATCH'
        : incompleteChecks.length > 0
          ? 'RETRY_INCOMPLETE_CHECKS'
          : 'READY_TO_DELIVER'

    const report = {
      draftId: draft.draftId,
      revision: draft.revision,
      autoFixRound,
      maxAutoFixRounds,
      rulesHash,
      auditState: isBlocked ? 'blocked' : incompleteChecks.length > 0 ? 'unchecked' : 'passed',
      blockingCount,
      warningCount,
      infoCount,
      incompleteChecks,
      subCheckModes,
      canDeliverAsCompliant,
      nextRequiredAction,
      escalationChoices,
      metrics: rulesOut.metrics,
      findings: mergedFindings,
      auditedAt: new Date().toISOString(),
    }

    await ctx.fs.write(`${dir}/compliance-report.json`, `${JSON.stringify(report, null, 2)}\n`)
    draft.auditState = report.auditState
    draft.blockingCount = blockingCount
    draft.canDeliverAsCompliant = canDeliverAsCompliant
    await ctx.fs.write(`${dir}/draft.json`, `${JSON.stringify(draft, null, 2)}\n`)

    return {
      content: [{ type: 'text', text: JSON.stringify(report, null, 2) }],
      structured: report,
    }
  },
})

export const main = defineAgnesPlugin({
  name: 'local-amazon-compliance',
  apply(ctx) {
    ctx.tools.register(complianceRulesCheckTool)
    ctx.tools.register(complianceSimilarityCheckTool)
    ctx.tools.register(complianceIpCheckTool)
    ctx.tools.register(complianceImageAuditTool)
    ctx.tools.register(complianceAuditSummaryTool)
  },
})
