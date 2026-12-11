import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { defineAgnesPlugin, defineTool, readOnlyTool, toolError, writeTool } from '@agnes/plugin-runtime'
import { Type } from '@sinclair/typebox'
import { checkPlannedImagePrompt, inspectImageBytes } from './lib/image-inspector.mjs'
import {
  DRAFT_ID_REGEX,
  DRAFTS_DIR,
  evaluateDeterministicRules,
  loadSharedRules,
  summarizeByTier,
} from './lib/rules-engine.mjs'
import { runIsolatedSideCall } from './lib/sidecall-audit.mjs'

const decoder = new TextDecoder()

const ListingInlineSchema = Type.Object(
  {
    asin: Type.Optional(Type.String()),
    brand: Type.Optional(Type.String()),
    title: Type.String(),
    highlights: Type.Optional(Type.String()),
    bullets: Type.Array(Type.String()),
    description: Type.String(),
    searchTerms: Type.String(),
    technicalSpecs: Type.Optional(Type.Object({}, { additionalProperties: true })),
    images: Type.Optional(Type.Array(Type.Object({}, { additionalProperties: true }))),
  },
  { additionalProperties: true },
)

async function readOptionalBrief(fs, draftId, inlineBrief) {
  if (inlineBrief && typeof inlineBrief === 'object') return inlineBrief
  if (!draftId) return null
  try {
    const bytes = await fs.read(`${DRAFTS_DIR}/${draftId}/brief.json`)
    return JSON.parse(decoder.decode(bytes))
  } catch {
    return null
  }
}

function hashBytesHex(bytes) {
  return createHash('sha256').update(Buffer.from(bytes)).digest('hex')
}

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
    'Run deterministic two-tier Amazon US compliance checks against shared official rules (us-listing-rules.json), personal preferences (personal-preferences.json), and optional task brief (brief.json).',
  parameters: Type.Object(
    {
      draftId: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
      listing: Type.Optional(ListingInlineSchema),
      brief: Type.Optional(Type.Object({}, { additionalProperties: true })),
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
    const {
      rules,
      personalPreferences,
      rulesSource,
      preferencesSource,
      officialRulesHash,
      personalRulesHash,
      rulesHash,
    } = await loadSharedRules(ctx.fs)
    const brief = await readOptionalBrief(ctx.fs, resolved.draft?.draftId ?? args.draftId, args.brief)
    const evalOut = evaluateDeterministicRules(resolved.listing, rules, {
      personalPreferences,
      brief,
    })
    const result = {
      checkType: 'rules',
      market: args.market ?? 'US',
      draftId: resolved.draft?.draftId ?? null,
      revision: resolved.draft?.revision ?? null,
      rulesSource,
      preferencesSource,
      officialRulesHash,
      personalRulesHash,
      rulesHash,
      blockingCount: evalOut.blockingCount,
      warningCount: evalOut.warningCount,
      tierSummary: evalOut.tierSummary,
      keywordCoverage: evalOut.keywordCoverage,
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

    const candidates = args.candidates ?? []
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
          message: `与 ASIN ${c.asin} 文本高度重复（titleOverlap=${titleOverlap}, bulletOverlap=${bulletOverlap}），请调整表达角度以避免重复铺货或文案抄袭风险。`,
          evidence: `${c.asin} (${c.url ?? `https://www.amazon.com/dp/${c.asin}`})`,
          suggestedPatch: {
            target: titleOverlap >= highTitle ? 'title' : 'bullets[0]',
            value:
              titleOverlap >= highTitle
                ? `${resolved.listing.brand || 'Unique'} ${resolved.listing.title}`
                : `Differentiated feature highlight distinct from ${c.asin}.`,
            reason: `与相似 ASIN ${c.asin} 区分卖点文案。`,
          },
        })
      } else if (titleOverlap >= warnTitle) {
        findings.push({
          id: `sim-${seq++}`,
          ruleId: 'US_SIMILARITY_WARNING',
          target: 'title',
          category: 'similar_asin',
          severity: 'warning',
          message: `与 ASIN ${c.asin} 存在中度关键词重合（titleOverlap=${titleOverlap}），建议进一步突出自有品牌与差异化卖点。`,
          evidence: `${c.asin} (${c.url ?? `https://www.amazon.com/dp/${c.asin}`})`,
        })
      }
    }

    const sideRes = await runIsolatedSideCall(ctx, {
      label: 'ecom.compliance.similarity',
      deadlineMs: args.deadlineMs ?? 20_000,
      system:
        'You are an independent Amazon US Listing similarity & duplicate-listing compliance auditor. Write every "message" value in Simplified Chinese (简体中文). Return strictly JSON: {"riskLevel":"low|medium|high","findings":[{"target":"title|bullets|description","severity":"blocker|warning","message":"简体中文说明","evidence":"..."}]}.',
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
    const ownBrand = String(resolved.listing.brand ?? '')
      .trim()
      .toLowerCase()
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
        'You are an Amazon US Trademark & IP compliance auditor. Distinguish infringing third-party brand usage from legitimate "compatible with <Brand>" phrasing. Write every "message" value in Simplified Chinese (简体中文). Return JSON: {"findings":[{"target":"...","brand":"...","severity":"blocker|warning","message":"简体中文说明","suggestedReplacement":"..."}]}.',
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
        const originalText =
          h.target === 'title'
            ? resolved.listing.title
            : h.target === 'description'
              ? resolved.listing.description
              : h.target === 'searchTerms'
                ? resolved.listing.searchTerms
                : (resolved.listing.bullets?.[Number(h.target.match(/\[(\d+)\]/)?.[1] ?? 0)] ?? '')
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
              ? `在 ${h.target} 中检测到兼容语境下的第三方品牌 "${h.brand}"，请确认具备合法兼容性表述依据。`
              : `在 ${h.target} 中检测到未经授权的第三方品牌 "${h.brand}"，存在商标侵权下架风险。`,
          evidence: h.snippet,
          suggestedPatch: {
            target: h.target,
            value: cleaned,
            reason: `从 ${h.target} 中移除第三方品牌 "${h.brand}"。`,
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
              role: Type.Optional(
                Type.Union([Type.Literal('main'), Type.Literal('secondary'), Type.Literal('a_plus')]),
              ),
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
    const aPlusRules = rules.images?.aPlus ?? {}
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

      if (role === 'a_plus' && aPlusRules.enforceStructureRules === false) {
        inspectedImages.push({
          slot,
          role: 'a_plus',
          status,
          ...(img.path ? { path: img.path } : {}),
          pixelChecked: false,
          structureCheckSkipped: true,
        })
        continue
      }

      if (status === 'planned' && !img.path) {
        const promptFindings = checkPlannedImagePrompt({ ...img, slot, role })
        for (const pf of promptFindings) {
          findings.push({
            id: `img-${seq++}`,
            ruleOrigin: 'official',
            ruleTier: 1,
            checkLayer: 'deterministic',
            ...pf,
          })
        }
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
          message: `图槽 #${slot} 标记为 "${status}" 但未绑定工作区文件路径。`,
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
          message: `无法读取图片文件 "${img.path}"：${err.message}`,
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
          message: `图片 "${img.path}" 二进制格式校验失败：${err.message}`,
          evidence: img.path,
        })
        continue
      }

      inspectedImages.push({ slot, role, status, path: img.path, pixelChecked: true, ...info })
      const longestSide = Math.max(info.width, info.height)
      const reqMin = role === 'main' ? minPx : (secRules.minLongestSidePx ?? 1000)
      if (longestSide < reqMin) {
        findings.push({
          id: `img-${seq++}`,
          ruleId: 'US_IMAGE_LOW_RESOLUTION',
          target,
          category: 'image_spec',
          severity: 'blocker',
          message: `图槽 #${slot}（${info.width}x${info.height}px）最长边 ${longestSide}px，低于亚马逊美国站最低缩放分辨率 ${reqMin}px。`,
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
            message: `主图长宽比 ${info.aspectRatio} 超出建议范围 ${minAr}..${maxAr}。`,
            evidence: `${info.width}x${info.height}`,
          })
        }
        if (
          mainRules.requirePureWhiteBg &&
          info.whiteBorderRatio !== null &&
          info.whiteBorderRatio < minWhiteRatio
        ) {
          findings.push({
            id: `img-${seq++}`,
            ruleId: 'US_MAIN_IMAGE_NOT_WHITE_BG',
            target,
            category: 'image_spec',
            severity: 'blocker',
            message: `主图边缘纯白底占比为 ${(info.whiteBorderRatio * 100).toFixed(1)}%，低于官方要求 ${(minWhiteRatio * 100).toFixed(0)}%（#FFFFFF RGB >= ${whiteThreshold}）。`,
            evidence: `whiteBorderRatio=${info.whiteBorderRatio}`,
            suggestedPatch: {
              target,
              value: {
                ...img,
                status: 'planned',
                prompt: `${img.prompt || 'Studio product photo'} — regenerate isolated on pure solid white #FFFFFF background with no props, text, or badges.`,
              },
              reason: '请在纯白 #FFFFFF 背景下重新生成主图。',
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
          'You are an Amazon US Main/Secondary Image compliance auditor. Check for watermarks, promo badges, text overlays on main image, or mismatched product visual. Write every "message" in Simplified Chinese (简体中文). Return JSON: {"findings":[{"severity":"blocker|warning","message":"简体中文说明"}]}.',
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
    const incomplete = lastSideMode === 'timeout' || lastSideMode === 'error' || lastSideMode === 'cancelled'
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

export const complianceSubjectiveAuditTool = defineTool({
  name: 'compliance_subjective_audit',
  description:
    'Run an isolated read-only L2 Compliance Auditor sideCall holding shared official + personal rules AND the user brief.json context (designated keywords, product facts, Alexa Q&A, sessionPreferences) to detect implicit EPA G1 claims, style mismatches, cross-module data drift, and missing user requirements.',
  parameters: Type.Object(
    {
      draftId: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
      listing: Type.Optional(ListingInlineSchema),
      brief: Type.Optional(Type.Object({}, { additionalProperties: true })),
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
    const { rules, personalPreferences, officialRulesHash, personalRulesHash, rulesHash } =
      await loadSharedRules(ctx.fs)
    const draftId = resolved.draft?.draftId ?? args.draftId ?? null
    const brief = await readOptionalBrief(ctx.fs, draftId, args.brief)
    const l1 = evaluateDeterministicRules(resolved.listing, rules, {
      personalPreferences,
      brief,
    })

    const auditPackage = {
      listing: {
        asin: resolved.listing.asin ?? null,
        brand: resolved.listing.brand ?? null,
        title: resolved.listing.title,
        highlights: resolved.listing.highlights ?? '',
        bullets: resolved.listing.bullets ?? [],
        description: resolved.listing.description ?? '',
        searchTerms: resolved.listing.searchTerms ?? '',
        technicalSpecs: resolved.listing.technicalSpecs ?? {},
      },
      officialPrinciples: {
        epaG1Principles: [
          '1. Positive description only (forbid "non-toxic / chemical-free / coating-free" framing).',
          '2. Physical attributes & usage only (forbid antimicrobial/sanitizing/pest-repelling efficacy claims).',
          '3. Material grade & physical specs only (forbid linking material to antibacterial/purifying).',
          '4. Forbid uncertified eco/natural/organic claims.',
        ],
        prohibitedNarrativeClaims: [
          'No fabricated customer quotes or reviews',
          'No unverified statistics (e.g., "95% of users...")',
          'No implied competitor comparisons (e.g., "unlike other products")',
        ],
      },
      personalStylePreferences: personalPreferences?.style ?? {},
      personalDescriptionPreferences: personalPreferences?.description ?? {},
      userTaskBrief: brief ?? null,
      alreadyCaughtDeterministicSummary: l1.findings.map((f) => ({
        ruleId: f.ruleId,
        target: f.target,
        evidence: f.evidence,
      })),
    }

    const sideRes = await runIsolatedSideCall(ctx, {
      label: 'ecom.compliance.subjective',
      deadlineMs: args.deadlineMs ?? 20_000,
      system: [
        'You are an independent read-only Amazon US Listing Compliance & Quality Auditor.',
        'You receive the listing draft, Tier-1 Official EPA G1 rules, Tier-2 Personal Style rules, and the userTaskBrief (including designatedKeywords, productFacts, customerInsights, sessionPreferences, missingDataPolicy).',
        'Do NOT repeat issues listed in alreadyCaughtDeterministicSummary.',
        'Check specifically for:',
        '1) Implicit EPA G1 violations or safety/efficacy implications missed by keyword matching (ruleOrigin="official", severity="blocker" or "warning").',
        '2) Cross-module numeric/spec consistency across title, highlights, bullets, description, and technicalSpecs (ruleOrigin="official", severity="blocker").',
        '3) Unverified or fabricated claims contradicting productFacts / missingDataPolicy (ruleOrigin="official", severity="blocker").',
        '4) Tier-2 Personal SOP style: Natural Professional tone, buyer perspective (you/your), short sentences, three-principles description quality (ruleOrigin="personal", severity="warning").',
        '5) User sessionPreferences & customerInsights adherence ONLY when present in userTaskBrief (ruleOrigin="task_brief", severity="warning" or "blocker").',
        'IMPORTANT: Write "message" and "rewriteGuidance" in Simplified Chinese (简体中文).',
        'Return strictly JSON: {"findings":[{"ruleId":"SUBJ_...","target":"title|highlights|bullets[0]|description|searchTerms|cross_module","ruleOrigin":"official|personal|task_brief","severity":"blocker|warning","message":"简体中文问题说明","evidence":"...","rewriteGuidance":"简体中文修改建议"}]}.',
      ].join('\n'),
      userContent: [{ type: 'text', text: JSON.stringify(auditPackage) }],
    })

    const findings = []
    let seq = 1
    if (sideRes.ok && sideRes.json && Array.isArray(sideRes.json.findings)) {
      for (const sf of sideRes.json.findings) {
        if (!sf || typeof sf.message !== 'string') continue
        const origin =
          sf.ruleOrigin === 'personal' || sf.ruleOrigin === 'task_brief' ? sf.ruleOrigin : 'official'
        findings.push({
          id: `subj-${seq++}`,
          ruleId:
            typeof sf.ruleId === 'string' && sf.ruleId.trim() ? sf.ruleId.trim() : 'SUBJECTIVE_AUDIT_ISSUE',
          target: typeof sf.target === 'string' ? sf.target : 'description',
          category:
            origin === 'personal'
              ? 'personal_preference'
              : origin === 'task_brief'
                ? 'task_brief'
                : 'subjective_compliance',
          ruleOrigin: origin,
          ruleTier: origin === 'official' ? 1 : 2,
          checkLayer: 'subjective',
          severity: sf.severity === 'blocker' ? 'blocker' : 'warning',
          message: sf.message,
          evidence: typeof sf.evidence === 'string' ? sf.evidence : 'isolated subjective sideCall',
          ...(typeof sf.rewriteGuidance === 'string' && sf.rewriteGuidance
            ? { rewriteGuidance: sf.rewriteGuidance }
            : {}),
        })
      }
    }

    const blockingCount = findings.filter((f) => f.severity === 'blocker').length
    const warningCount = findings.filter((f) => f.severity === 'warning').length
    const incomplete = sideRes.mode === 'timeout' || sideRes.mode === 'error' || sideRes.mode === 'cancelled'
    const dkCount =
      (brief?.designatedKeywords?.title ? 1 : 0) +
      (brief?.designatedKeywords?.highlights ? 1 : 0) +
      (Array.isArray(brief?.designatedKeywords?.bullets) ? brief.designatedKeywords.bullets.length : 0)

    const result = {
      checkType: 'subjective',
      draftId,
      officialRulesHash,
      personalRulesHash,
      rulesHash,
      aiAuditMode: sideRes.mode,
      aiAuditReason: sideRes.reason ?? null,
      briefContextUsed: {
        hasBrief: Boolean(brief),
        designatedKeywordCount: dkCount,
        sessionPreferencesCount: Array.isArray(brief?.sessionPreferences)
          ? brief.sessionPreferences.length
          : 0,
        hasCustomerInsights: Boolean(brief?.customerInsights),
      },
      tierSummary: summarizeByTier(findings),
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

const AsinCompareItemSchema = Type.Object(
  {
    asin: Type.String({ minLength: 10, maxLength: 10 }),
    market: Type.Optional(Type.String()),
    category: Type.Optional(Type.String()),
    brand: Type.Optional(Type.String()),
    title: Type.Optional(Type.String()),
    model: Type.Optional(Type.String()),
    color: Type.Optional(Type.String()),
    bullets: Type.Optional(Type.Array(Type.String())),
    specs: Type.Optional(Type.Object({}, { additionalProperties: true })),
    mainImagePath: Type.Optional(Type.String()),
    mainImageUrl: Type.Optional(Type.String()),
    secondaryImagePaths: Type.Optional(Type.Array(Type.String(), { maxItems: 12 })),
    secondaryImageUrls: Type.Optional(Type.Array(Type.String(), { maxItems: 12 })),
  },
  { additionalProperties: true },
)

export const complianceAsinDuplicateCheckTool = defineTool({
  name: 'compliance_asin_duplicate_check',
  description:
    'Check duplicate product ASIN violations strictly ordered by priority: (1) Main Image similarity (core blocker), (2) Secondary Image identity (blocker), (3) Text/Model/Color/Specs similarity (secondary warning reminder only). Includes reserved IP compliance seam.',
  parameters: Type.Object(
    {
      market: Type.Optional(Type.String({ minLength: 2, maxLength: 16 })),
      targetAsin: AsinCompareItemSchema,
      referenceAsin: AsinCompareItemSchema,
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
    const { rules, officialRulesHash, personalRulesHash, rulesHash } = await loadSharedRules(ctx.fs)
    const dupCfg = rules.asinDuplicate ?? {}
    const levels = dupCfg.levels ?? {}
    const findings = []
    let seq = 1

    const readImageForVision = async (relPath) => {
      if (!relPath) return null
      try {
        const bytes = await ctx.fs.read(relPath)
        const info = inspectImageBytes(bytes)
        return {
          path: relPath,
          hash: hashBytesHex(bytes),
          mediaType: info.format === 'jpeg' ? 'image/jpeg' : 'image/png',
          b64: Buffer.from(bytes).toString('base64'),
          width: info.width,
          height: info.height,
        }
      } catch {
        return null
      }
    }

    // 1. Priority #1: Main image comparison (core blocker)
    const targetMain = await readImageForVision(args.targetAsin.mainImagePath)
    const refMain = await readImageForVision(args.referenceAsin.mainImagePath)
    let mainDupDetected = false

    if (targetMain && refMain && targetMain.hash === refMain.hash) {
      mainDupDetected = true
      findings.push({
        id: `asindup-${seq++}`,
        ruleId: levels.main_image_similar?.ruleId ?? 'ASIN_DUP_MAIN_IMAGE',
        target: 'main_image',
        category: 'asin_duplicate',
        ruleOrigin: 'official',
        ruleTier: 1,
        checkLayer: 'deterministic',
        priorityRank: 1,
        severity: 'blocker',
        message: `目标 ASIN ${args.targetAsin.asin} 的主图与对照 ASIN ${args.referenceAsin.asin} 主图文件字节完全一致（核心重复件违规）。`,
        evidence: `sha256=${targetMain.hash}`,
      })
    } else if (
      args.targetAsin.mainImageUrl &&
      args.referenceAsin.mainImageUrl &&
      args.targetAsin.mainImageUrl.trim() === args.referenceAsin.mainImageUrl.trim()
    ) {
      mainDupDetected = true
      findings.push({
        id: `asindup-${seq++}`,
        ruleId: levels.main_image_similar?.ruleId ?? 'ASIN_DUP_MAIN_IMAGE',
        target: 'main_image',
        category: 'asin_duplicate',
        ruleOrigin: 'official',
        ruleTier: 1,
        checkLayer: 'deterministic',
        priorityRank: 1,
        severity: 'blocker',
        message: `目标 ASIN ${args.targetAsin.asin} 与对照 ASIN ${args.referenceAsin.asin} 使用了完全相同的主图链接（mainImageUrl）。`,
        evidence: args.targetAsin.mainImageUrl,
      })
    }

    // 2. Priority #2: Secondary image identity (blocker)
    const targetSecHashes = new Map()
    for (const p of args.targetAsin.secondaryImagePaths ?? []) {
      const img = await readImageForVision(p)
      if (img) targetSecHashes.set(img.hash, p)
    }
    const secMatchedPaths = []
    for (const p of args.referenceAsin.secondaryImagePaths ?? []) {
      const img = await readImageForVision(p)
      if (img && targetSecHashes.has(img.hash)) {
        secMatchedPaths.push(`${targetSecHashes.get(img.hash)} == ${p}`)
      }
    }
    const targetSecUrls = new Set(
      (args.targetAsin.secondaryImageUrls ?? []).map((u) => u.trim()).filter(Boolean),
    )
    const secMatchedUrls = (args.referenceAsin.secondaryImageUrls ?? [])
      .map((u) => u.trim())
      .filter((u) => u && targetSecUrls.has(u))

    if (secMatchedPaths.length > 0 || secMatchedUrls.length > 0) {
      findings.push({
        id: `asindup-${seq++}`,
        ruleId: levels.secondary_image_identical?.ruleId ?? 'ASIN_DUP_SECONDARY_IMAGE',
        target: 'secondary_images',
        category: 'asin_duplicate',
        ruleOrigin: 'official',
        ruleTier: 1,
        checkLayer: 'deterministic',
        priorityRank: 2,
        severity: 'blocker',
        message: `目标 ASIN ${args.targetAsin.asin} 与对照 ASIN ${args.referenceAsin.asin} 存在完全相同的副图。`,
        evidence: [...secMatchedPaths, ...secMatchedUrls].join('; '),
      })
    }

    // Vision sideCall for main & secondary images when local images are readable (and not already byte-identical)
    let aiAuditMode = 'not_needed'
    let aiAuditReason = null
    if (!mainDupDetected && targetMain && refMain) {
      const sideRes = await runIsolatedSideCall(ctx, {
        label: 'ecom.compliance.asin_duplicate_vision',
        deadlineMs: args.deadlineMs ?? 20_000,
        requireImageInput: true,
        system: [
          'You are an Amazon ASIN Duplicate Product Auditor. Compare the target ASIN main image (image 1) and reference ASIN main image (image 2).',
          'Focus primarily on whether the physical product shape/design/appearance in the main image is identical or highly similar (duplicate product listing).',
          'Write "reason" in Simplified Chinese (简体中文).',
          'Return strictly JSON: {"mainImageSimilar":true|false,"secondaryImageSimilar":true|false,"confidence":"high|medium|low","reason":"简体中文说明"}.',
        ].join('\n'),
        userContent: [
          {
            type: 'text',
            text: `Compare target ASIN ${args.targetAsin.asin} vs reference ASIN ${args.referenceAsin.asin} (market=${args.market ?? args.targetAsin.market ?? 'US'}).`,
          },
          { type: 'image', data: targetMain.b64, mimeType: targetMain.mediaType },
          { type: 'image', data: refMain.b64, mimeType: refMain.mediaType },
        ],
      })
      aiAuditMode = sideRes.mode
      aiAuditReason = sideRes.reason ?? null
      if (sideRes.ok && sideRes.json?.mainImageSimilar === true) {
        findings.push({
          id: `asindup-${seq++}`,
          ruleId: levels.main_image_similar?.ruleId ?? 'ASIN_DUP_MAIN_IMAGE',
          target: 'main_image',
          category: 'asin_duplicate',
          ruleOrigin: 'official',
          ruleTier: 1,
          checkLayer: 'subjective',
          priorityRank: 1,
          severity: 'blocker',
          message: `视觉研判发现目标 ASIN ${args.targetAsin.asin} 与对照 ASIN ${args.referenceAsin.asin} 主图产品外观高度相似：${sideRes.json.reason ?? '核心产品外观一致'}。`,
          evidence: `confidence=${sideRes.json.confidence ?? 'medium'}`,
        })
      }
      if (sideRes.ok && sideRes.json?.secondaryImageSimilar === true && secMatchedPaths.length === 0) {
        findings.push({
          id: `asindup-${seq++}`,
          ruleId: levels.secondary_image_identical?.ruleId ?? 'ASIN_DUP_SECONDARY_IMAGE',
          target: 'secondary_images',
          category: 'asin_duplicate',
          ruleOrigin: 'official',
          ruleTier: 1,
          checkLayer: 'subjective',
          priorityRank: 2,
          severity: 'blocker',
          message: `视觉研判发现目标 ASIN ${args.targetAsin.asin} 与对照 ASIN ${args.referenceAsin.asin} 副图存在重复。`,
          evidence: sideRes.json.reason ?? 'visual secondary match',
        })
      }
    }

    // 3. Priority #3: Text & attributes (title, bullets, model, color, specs) — ALWAYS warning reminder only
    const titleOverlap = Number(
      jaccard(tokenize(args.targetAsin.title), tokenize(args.referenceAsin.title)).toFixed(4),
    )
    const bulletOverlap = Number(
      jaccard(
        tokenize((args.targetAsin.bullets ?? []).join(' ')),
        tokenize((args.referenceAsin.bullets ?? []).join(' ')),
      ).toFixed(4),
    )
    const sameModel =
      Boolean(args.targetAsin.model && args.referenceAsin.model) &&
      args.targetAsin.model.trim().toLowerCase() === args.referenceAsin.model.trim().toLowerCase()
    const sameColor =
      Boolean(args.targetAsin.color && args.referenceAsin.color) &&
      args.targetAsin.color.trim().toLowerCase() === args.referenceAsin.color.trim().toLowerCase()

    if (titleOverlap >= 0.45 || bulletOverlap >= 0.45 || sameModel || (sameColor && titleOverlap >= 0.3)) {
      findings.push({
        id: `asindup-${seq++}`,
        ruleId: levels.text_attributes_similar?.ruleId ?? 'ASIN_DUP_TEXT_ATTRIBUTES',
        target: 'text_attributes',
        category: 'asin_duplicate',
        ruleOrigin: 'official',
        ruleTier: 1,
        checkLayer: 'deterministic',
        priorityRank: 3,
        severity: 'warning',
        message: `次要提示：${args.targetAsin.asin} 与 ${args.referenceAsin.asin} 的标题/五点/型号/颜色等文本属性存在相似（titleOverlap=${titleOverlap}, bulletOverlap=${bulletOverlap}${sameModel ? ', 同型号' : ''}${sameColor ? ', 同颜色' : ''}），仅作非阻塞提醒。`,
        evidence: `titleOverlap=${titleOverlap}, bulletOverlap=${bulletOverlap}`,
      })
    }

    findings.sort((a, b) => (a.priorityRank ?? 99) - (b.priorityRank ?? 99))
    const blockingCount = findings.filter((f) => f.severity === 'blocker').length
    const warningCount = findings.filter((f) => f.severity === 'warning').length
    const result = {
      checkType: 'asin_duplicate',
      market: args.market ?? args.targetAsin.market ?? 'US',
      targetAsin: args.targetAsin.asin,
      referenceAsin: args.referenceAsin.asin,
      priorityOrder: dupCfg.priorityOrder ?? ['main_image', 'secondary_images', 'text_attributes'],
      officialRulesHash,
      personalRulesHash,
      rulesHash,
      aiAuditMode,
      aiAuditReason,
      blockingCount,
      warningCount,
      isDuplicateViolation: blockingCount > 0,
      findings,
      ipCompliance: {
        status: rules.asinIpAudit?.status ?? 'not_implemented',
        enabled: Boolean(rules.asinIpAudit?.enabled),
        note:
          rules.asinIpAudit?.note ?? '商品 ASIN 知识产权（商标/外观专利/版权）违规检测预留槽位，待后续补充。',
        findings: [],
      },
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
    'Aggregate rule, similarity, IP, image, and subjective audit results, persist compliance-report.json, update draft auditState, and enforce ESCALATE_TO_USER if blockers remain at maxAutoFixRounds.',
  parameters: Type.Object(
    {
      draftId: Type.String({ minLength: 1, maxLength: 64 }),
      similarityReport: Type.Optional(Type.Object({}, { additionalProperties: true })),
      ipReport: Type.Optional(Type.Object({}, { additionalProperties: true })),
      imageReport: Type.Optional(Type.Object({}, { additionalProperties: true })),
      subjectiveReport: Type.Optional(Type.Object({}, { additionalProperties: true })),
      asinDuplicateReport: Type.Optional(Type.Object({}, { additionalProperties: true })),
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

    const { rules, personalPreferences, officialRulesHash, personalRulesHash, rulesHash } =
      await loadSharedRules(ctx.fs)
    const brief = await readOptionalBrief(ctx.fs, args.draftId)
    const rulesOut = evaluateDeterministicRules(draft, rules, { personalPreferences, brief })
    const mergedFindings = [...rulesOut.findings]
    const subCheckModes = { rules: 'deterministic' }
    const incompleteChecks = []

    for (const [label, sub] of [
      ['similarity', args.similarityReport],
      ['ip', args.ipReport],
      ['image', args.imageReport],
      ['subjective', args.subjectiveReport],
      ['asinDuplicate', args.asinDuplicateReport],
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
    const tierSummary = summarizeByTier(mergedFindings)
    const maxAutoFixRounds = rules.workflow?.maxAutoFixRounds ?? 2
    const autoFixRound = draft.autoFixRound ?? 0
    const isBlocked = blockingCount > 0
    const canDeliverAsCompliant = !isBlocked && incompleteChecks.length === 0
    const mustEscalate = isBlocked && autoFixRound >= maxAutoFixRounds

    const escalationChoices = mustEscalate
      ? [
          {
            id: 'trim_to_rule',
            title: '优先严格合规',
            description: '采用符合官方规则的安全精简与 G3 替代写法，优先消除全部阻塞项。',
          },
          {
            id: 'manual_rewrite',
            title: '提供你的保留偏好与改写方案',
            description: '告知必须保留的卖点或关键词，由双方配合以 user_edit 模式手动修订阻塞字段。',
          },
          {
            id: 'keep_for_manual_review',
            title: '保留当前草稿并标注风险',
            description: '按现状保留草稿供卖家后台人工复核，不将其标记为合规通过。',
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
      officialRulesHash,
      personalRulesHash,
      rulesHash,
      auditState: isBlocked ? 'blocked' : incompleteChecks.length > 0 ? 'unchecked' : 'passed',
      blockingCount,
      warningCount,
      infoCount,
      tierSummary,
      keywordCoverage: rulesOut.keywordCoverage,
      incompleteChecks,
      subCheckModes,
      canDeliverAsCompliant,
      nextRequiredAction,
      escalationChoices,
      ipCompliance: {
        status: rules.asinIpAudit?.status ?? 'not_implemented',
        enabled: Boolean(rules.asinIpAudit?.enabled),
        note:
          rules.asinIpAudit?.note ?? '商品 ASIN 知识产权（商标/外观专利/版权）违规检测预留槽位，待后续补充。',
        findings: [],
      },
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
    if (ctx.skills && typeof ctx.skills.register === 'function') {
      const complianceBody = readFileSync(
        new URL('./skills/amazon-listing-compliance/SKILL.md', import.meta.url),
        'utf8',
      )
      ctx.skills.register({
        name: 'amazon-listing-compliance',
        description:
          'Independent read-only Listing compliance auditor SOP combining Tier-1 Official + EPA G1-G3, Tier-2 Personal SOP rules, and user brief.json subjective review.',
        body: complianceBody,
      })
      const asinBody = readFileSync(new URL('./skills/amazon-asin-audit/SKILL.md', import.meta.url), 'utf8')
      ctx.skills.register({
        name: 'amazon-asin-audit',
        description:
          'Product ASIN duplicate-listing & compliance audit SOP prioritized by Main Image > Secondary Images > Text Attributes, with reserved IP seam.',
        body: asinBody,
      })
    }
    ctx.tools.register(complianceRulesCheckTool)
    ctx.tools.register(complianceSimilarityCheckTool)
    ctx.tools.register(complianceIpCheckTool)
    ctx.tools.register(complianceImageAuditTool)
    ctx.tools.register(complianceSubjectiveAuditTool)
    ctx.tools.register(complianceAsinDuplicateCheckTool)
    ctx.tools.register(complianceAuditSummaryTool)
  },
})
