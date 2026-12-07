import { readFileSync } from 'node:fs'
import { defineAgnesPlugin, defineTool, readOnlyTool, toolError, writeTool } from '@agnes/plugin-runtime'
import { Type } from '@sinclair/typebox'
import { renderAmazonHtmlPreview, renderAmazonMarkdown } from './lib/renderers.mjs'
import {
  assertSafeDraftId,
  computeListingMetrics,
  DRAFTS_DIR,
  loadSharedRules,
} from './lib/rules.mjs'

const decoder = new TextDecoder()

const ImageSlotSchema = Type.Object(
  {
    slot: Type.Integer({ minimum: 1, maximum: 12 }),
    role: Type.Union([Type.Literal('main'), Type.Literal('secondary')]),
    status: Type.Optional(
      Type.Union([Type.Literal('planned'), Type.Literal('generated'), Type.Literal('uploaded')]),
    ),
    alt: Type.Optional(Type.String({ maxLength: 500 })),
    prompt: Type.Optional(Type.String({ maxLength: 4000 })),
    requirements: Type.Optional(Type.String({ maxLength: 1000 })),
    path: Type.Optional(Type.String({ maxLength: 1024 })),
    artifactUri: Type.Optional(Type.String({ maxLength: 256 })),
    width: Type.Optional(Type.Integer({ minimum: 1 })),
    height: Type.Optional(Type.Integer({ minimum: 1 })),
    whiteBg: Type.Optional(Type.Boolean()),
    notes: Type.Optional(Type.String({ maxLength: 1000 })),
  },
  { additionalProperties: false },
)

const saveDraftParams = Type.Object(
  {
    draftId: Type.String({ minLength: 1, maxLength: 64 }),
    asin: Type.Optional(Type.String({ minLength: 10, maxLength: 10 })),
    market: Type.Optional(Type.Union([Type.Literal('US')])),
    origin: Type.Optional(
      Type.Union([
        Type.Literal('new_from_zero'),
        Type.Literal('competitor_reference'),
        Type.Literal('blank_from_asin_facts'),
        Type.Literal('image_only'),
        Type.Literal('existing_asin_audit'),
      ]),
    ),
    categoryBreadcrumb: Type.Optional(Type.String({ maxLength: 500 })),
    brand: Type.Optional(Type.String({ maxLength: 200 })),
    price: Type.Optional(Type.String({ maxLength: 64 })),
    title: Type.String({ minLength: 1, maxLength: 1000 }),
    bullets: Type.Array(Type.String({ minLength: 1, maxLength: 1500 }), {
      minItems: 1,
      maxItems: 10,
    }),
    description: Type.String({ minLength: 1, maxLength: 8000 }),
    searchTerms: Type.String({ maxLength: 2000 }),
    technicalSpecs: Type.Optional(Type.Object({}, { additionalProperties: true })),
    images: Type.Optional(Type.Array(ImageSlotSchema, { maxItems: 12 })),
    referenceAsins: Type.Optional(Type.Array(Type.String({ minLength: 10, maxLength: 10 }), { maxItems: 20 })),
    fieldSources: Type.Optional(Type.Object({}, { additionalProperties: true })),
  },
  { additionalProperties: false },
)

const getDraftParams = Type.Object(
  {
    draftId: Type.String({ minLength: 1, maxLength: 64 }),
  },
  { additionalProperties: false },
)

const PatchItemSchema = Type.Object(
  {
    target: Type.String({ minLength: 1, maxLength: 128 }),
    value: Type.Union([Type.String(), ImageSlotSchema, Type.Array(Type.String())]),
    reason: Type.Optional(Type.String({ maxLength: 500 })),
  },
  { additionalProperties: false },
)

const applyPatchParams = Type.Object(
  {
    draftId: Type.String({ minLength: 1, maxLength: 64 }),
    expectedRevision: Type.Optional(Type.Integer({ minimum: 1 })),
    mode: Type.Union([Type.Literal('auto_fix'), Type.Literal('user_edit')]),
    summary: Type.Optional(Type.String({ maxLength: 500 })),
    patches: Type.Array(PatchItemSchema, { minItems: 1, maxItems: 20 }),
  },
  { additionalProperties: false },
)

const renderParams = Type.Object(
  {
    draftId: Type.String({ minLength: 1, maxLength: 64 }),
  },
  { additionalProperties: false },
)

async function readJsonIfExists(fs, path) {
  try {
    const bytes = await fs.read(path)
    return JSON.parse(decoder.decode(bytes))
  } catch {
    return null
  }
}

async function writeDraftDeliverables(fs, draft, rules, complianceReport) {
  const dir = `${DRAFTS_DIR}/${draft.draftId}`
  const metrics = computeListingMetrics(draft, rules)
  const md = renderAmazonMarkdown(draft, metrics, complianceReport)
  const html = renderAmazonHtmlPreview(draft, metrics, complianceReport)
  const draftPath = `${dir}/draft.json`
  const mdPath = `${dir}/listing-preview.md`
  const htmlPath = `${dir}/amazon-preview.html`
  await fs.write(draftPath, `${JSON.stringify(draft, null, 2)}\n`)
  await fs.write(mdPath, md)
  await fs.write(htmlPath, html)
  return { metrics, paths: { draftPath, mdPath, htmlPath } }
}

function applySinglePatch(draft, patch) {
  const target = patch.target.trim()
  if (target === 'title' || target === 'description' || target === 'searchTerms' || target === 'brand' || target === 'price' || target === 'categoryBreadcrumb') {
    if (typeof patch.value !== 'string') {
      throw new Error(`INVALID_PATCH_VALUE: target "${target}" requires a string value.`)
    }
    const before = draft[target] ?? ''
    draft[target] = patch.value
    return { target, before, after: patch.value, reason: patch.reason ?? '' }
  }
  if (target === 'bullets') {
    if (!Array.isArray(patch.value)) {
      throw new Error('INVALID_PATCH_VALUE: target "bullets" requires an array of strings.')
    }
    const before = JSON.stringify(draft.bullets ?? [])
    draft.bullets = [...patch.value]
    return { target, before, after: JSON.stringify(draft.bullets), reason: patch.reason ?? '' }
  }
  const bulletMatch = target.match(/^bullets\[(\d+)\]$/)
  if (bulletMatch) {
    const idx = Number(bulletMatch[1])
    if (!Array.isArray(draft.bullets) || idx < 0 || idx >= draft.bullets.length) {
      throw new Error(`INVALID_PATCH_TARGET: bullet index ${idx} out of range (length ${draft.bullets?.length ?? 0}).`)
    }
    if (typeof patch.value !== 'string') {
      throw new Error(`INVALID_PATCH_VALUE: target "${target}" requires a string value.`)
    }
    const before = draft.bullets[idx]
    draft.bullets[idx] = patch.value
    return { target, before, after: patch.value, reason: patch.reason ?? '' }
  }
  const imageMatch = target.match(/^images\[(\d+)\]$/)
  if (imageMatch) {
    const idx = Number(imageMatch[1])
    if (!Array.isArray(draft.images) || idx < 0 || idx >= draft.images.length) {
      throw new Error(`INVALID_PATCH_TARGET: image index ${idx} out of range (length ${draft.images?.length ?? 0}).`)
    }
    if (!patch.value || typeof patch.value !== 'object' || Array.isArray(patch.value)) {
      throw new Error(`INVALID_PATCH_VALUE: target "${target}" requires an ImageSlot object.`)
    }
    const before = JSON.stringify(draft.images[idx])
    draft.images[idx] = { ...patch.value }
    return { target, before, after: JSON.stringify(draft.images[idx]), reason: patch.reason ?? '' }
  }
  const specMatch = target.match(/^technicalSpecs\.(.+)$/)
  if (specMatch) {
    const key = specMatch[1]
    if (typeof patch.value !== 'string') {
      throw new Error(`INVALID_PATCH_VALUE: target "${target}" requires a string value.`)
    }
    draft.technicalSpecs = draft.technicalSpecs ?? {}
    const before = draft.technicalSpecs[key] ?? ''
    draft.technicalSpecs[key] = patch.value
    return { target, before, after: patch.value, reason: patch.reason ?? '' }
  }
  throw new Error(`INVALID_PATCH_TARGET: unsupported patch target "${target}".`)
}

export const listingRulesGetTool = defineTool({
  name: 'listing_rules_get',
  description:
    'Load the shared Amazon US listing rules from ecom/rules/us-listing-rules.json (single source of truth) and return rules plus SHA-256 rulesHash.',
  parameters: Type.Object(
    {
      market: Type.Optional(Type.Union([Type.Literal('US')])),
    },
    { additionalProperties: false },
  ),
  meta: {
    ...readOnlyTool,
    discoveryGroup: 'amazon-listing',
  },
  async execute(_args, ctx) {
    ctx.signal.throwIfAborted()
    const loaded = await loadSharedRules(ctx.fs)
    return {
      content: [{ type: 'text', text: JSON.stringify(loaded, null, 2) }],
      structured: loaded,
    }
  },
})

export const listingDraftSaveTool = defineTool({
  name: 'listing_draft_save',
  description:
    'Save a structured Amazon US ListingDraft to ecom/drafts/<draftId>/, compute exact objective metrics against shared rules, and render Markdown + Amazon PDP HTML previews.',
  parameters: saveDraftParams,
  meta: {
    ...writeTool,
    isDestructive: false,
    requiresApproval: 'never',
    discoveryGroup: 'amazon-listing',
  },
  async execute(args, ctx) {
    ctx.signal.throwIfAborted()
    try {
      assertSafeDraftId(args.draftId)
    } catch (err) {
      return toolError(err.message)
    }
    const { rules, rulesHash, rulesSource } = await loadSharedRules(ctx.fs)
    const now = new Date().toISOString()
    const normalizedImages = (args.images ?? []).map((img, idx) => ({
      ...img,
      slot: img.slot ?? idx + 1,
      status: img.status ?? (img.path ? 'generated' : rules.workflow?.defaultImageMode ?? 'planned'),
    }))

    const draft = {
      draftId: args.draftId,
      asin: args.asin ? args.asin.toUpperCase() : null,
      market: args.market ?? 'US',
      origin: args.origin ?? 'new_from_zero',
      revision: 1,
      autoFixRound: 0,
      auditState: 'unchecked',
      blockingCount: 0,
      canDeliverAsCompliant: false,
      categoryBreadcrumb: args.categoryBreadcrumb ?? 'Sports & Outdoors > Camping & Hiking',
      brand: args.brand ?? 'Generic',
      price: args.price ?? '$24.99',
      title: args.title,
      bullets: [...args.bullets],
      description: args.description,
      searchTerms: args.searchTerms,
      technicalSpecs: { ...(args.technicalSpecs ?? {}) },
      images: normalizedImages,
      referenceAsins: [...(args.referenceAsins ?? [])],
      fieldSources: { ...(args.fieldSources ?? {}) },
      revisionHistory: [
        {
          revision: 1,
          mode: 'initial_save',
          timestamp: now,
          summary: `Saved initial draft (${args.origin ?? 'new_from_zero'}).`,
          changes: [],
        },
      ],
      rulesHash,
      updatedAt: now,
    }

    const { metrics, paths } = await writeDraftDeliverables(ctx.fs, draft, rules, null)
    const out = {
      draftId: draft.draftId,
      revision: draft.revision,
      autoFixRound: draft.autoFixRound,
      auditState: draft.auditState,
      canDeliverAsCompliant: false,
      rulesSource,
      rulesHash,
      metrics,
      paths,
    }
    return {
      content: [{ type: 'text', text: JSON.stringify(out, null, 2) }],
      structured: out,
    }
  },
})

export const listingDraftGetTool = defineTool({
  name: 'listing_draft_get',
  description:
    'Read a saved structured ListingDraft, objective metrics, and latest compliance report from ecom/drafts/<draftId>/.',
  parameters: getDraftParams,
  meta: {
    ...readOnlyTool,
    discoveryGroup: 'amazon-listing',
  },
  async execute(args, ctx) {
    ctx.signal.throwIfAborted()
    try {
      assertSafeDraftId(args.draftId)
    } catch (err) {
      return toolError(err.message)
    }
    const dir = `${DRAFTS_DIR}/${args.draftId}`
    let draft
    try {
      const bytes = await ctx.fs.read(`${dir}/draft.json`)
      draft = JSON.parse(decoder.decode(bytes))
    } catch {
      return toolError(`DRAFT_NOT_FOUND: no draft found at ${dir}/draft.json`)
    }
    const { rules, rulesHash } = await loadSharedRules(ctx.fs)
    const metrics = computeListingMetrics(draft, rules)
    const complianceReport = await readJsonIfExists(ctx.fs, `${dir}/compliance-report.json`)
    const out = { draft, metrics, rulesHash, complianceReport }
    return {
      content: [{ type: 'text', text: JSON.stringify(out, null, 2) }],
      structured: out,
    }
  },
})

export const listingApplyPatchTool = defineTool({
  name: 'listing_apply_patch',
  description:
    'Apply targeted field patches to an existing ListingDraft, enforcing expectedRevision and the hard maxAutoFixRounds (2) cap for auto_fix mode.',
  parameters: applyPatchParams,
  meta: {
    ...writeTool,
    isDestructive: false,
    requiresApproval: 'never',
    discoveryGroup: 'amazon-listing',
  },
  async execute(args, ctx) {
    ctx.signal.throwIfAborted()
    try {
      assertSafeDraftId(args.draftId)
    } catch (err) {
      return toolError(err.message)
    }
    const dir = `${DRAFTS_DIR}/${args.draftId}`
    let draft
    try {
      const bytes = await ctx.fs.read(`${dir}/draft.json`)
      draft = JSON.parse(decoder.decode(bytes))
    } catch {
      return toolError(`DRAFT_NOT_FOUND: no draft found at ${dir}/draft.json`)
    }

    if (args.expectedRevision !== undefined && draft.revision !== args.expectedRevision) {
      return toolError(
        `REVISION_CONFLICT: expected revision ${args.expectedRevision} but current draft is revision ${draft.revision}. Re-read the draft before patching.`,
      )
    }

    const { rules, rulesHash } = await loadSharedRules(ctx.fs)
    const maxAutoFixRounds = rules?.workflow?.maxAutoFixRounds ?? 2

    if (args.mode === 'auto_fix' && (draft.autoFixRound ?? 0) >= maxAutoFixRounds) {
      return toolError(
        JSON.stringify({
          code: 'MAX_AUTO_FIX_ROUNDS_EXCEEDED',
          draftId: draft.draftId,
          revision: draft.revision,
          autoFixRound: draft.autoFixRound ?? 0,
          maxAutoFixRounds,
          canDeliverAsCompliant: false,
          nextRequiredAction: 'ESCALATE_TO_USER',
          message: `Hard stop: autoFixRound=${draft.autoFixRound ?? 0} already reached maxAutoFixRounds=${maxAutoFixRounds}. Stop auto-fixing and escalate trade-offs to the user.`,
        }),
      )
    }

    const nextDraft = structuredClone(draft)
    const changes = []
    try {
      for (const patch of args.patches) {
        changes.push(applySinglePatch(nextDraft, patch))
      }
    } catch (err) {
      return toolError(err.message)
    }

    const now = new Date().toISOString()
    nextDraft.revision = (draft.revision ?? 1) + 1
    if (args.mode === 'auto_fix') {
      nextDraft.autoFixRound = (draft.autoFixRound ?? 0) + 1
    }
    nextDraft.auditState = 'unchecked'
    nextDraft.canDeliverAsCompliant = false
    nextDraft.rulesHash = rulesHash
    nextDraft.updatedAt = now
    nextDraft.revisionHistory = [
      ...(Array.isArray(draft.revisionHistory) ? draft.revisionHistory : []),
      {
        revision: nextDraft.revision,
        mode: args.mode,
        autoFixRound: nextDraft.autoFixRound,
        timestamp: now,
        summary: args.summary ?? `Applied ${changes.length} patch(es) in ${args.mode} mode.`,
        changes,
      },
    ]

    const { metrics, paths } = await writeDraftDeliverables(ctx.fs, nextDraft, rules, null)
    const out = {
      draftId: nextDraft.draftId,
      previousRevision: draft.revision,
      revision: nextDraft.revision,
      autoFixRound: nextDraft.autoFixRound,
      maxAutoFixRounds,
      auditState: nextDraft.auditState,
      changes,
      metrics,
      paths,
    }
    return {
      content: [{ type: 'text', text: JSON.stringify(out, null, 2) }],
      structured: out,
    }
  },
})

export const listingRenderDeliverablesTool = defineTool({
  name: 'listing_render_deliverables',
  description:
    'Render or refresh dual Amazon US deliverables (listing-preview.md and amazon-preview.html) for a saved draft, embedding the latest compliance report if present.',
  parameters: renderParams,
  meta: {
    ...writeTool,
    isDestructive: false,
    requiresApproval: 'never',
    discoveryGroup: 'amazon-listing',
  },
  async execute(args, ctx) {
    ctx.signal.throwIfAborted()
    try {
      assertSafeDraftId(args.draftId)
    } catch (err) {
      return toolError(err.message)
    }
    const dir = `${DRAFTS_DIR}/${args.draftId}`
    let draft
    try {
      const bytes = await ctx.fs.read(`${dir}/draft.json`)
      draft = JSON.parse(decoder.decode(bytes))
    } catch {
      return toolError(`DRAFT_NOT_FOUND: no draft found at ${dir}/draft.json`)
    }
    const { rules, rulesHash } = await loadSharedRules(ctx.fs)
    const complianceReport = await readJsonIfExists(ctx.fs, `${dir}/compliance-report.json`)
    const { metrics, paths } = await writeDraftDeliverables(ctx.fs, draft, rules, complianceReport)
    const out = {
      draftId: draft.draftId,
      revision: draft.revision,
      rulesHash,
      hasComplianceReport: Boolean(complianceReport),
      metrics,
      paths,
    }
    return {
      content: [{ type: 'text', text: JSON.stringify(out, null, 2) }],
      structured: out,
    }
  },
})

export const main = defineAgnesPlugin({
  name: 'local-amazon-listing',
  apply(ctx) {
    if (ctx.skills && typeof ctx.skills.register === 'function') {
      const body = readFileSync(new URL('./skills/amazon-listing-ops/SKILL.md', import.meta.url), 'utf8')
      ctx.skills.register({
        name: 'amazon-listing-ops',
        description:
          'Amazon US listing generation, optimization, conservative planned image workflow, and max-2-round compliance auto-fix loop.',
        body,
      })
    }
    ctx.tools.register(listingRulesGetTool)
    ctx.tools.register(listingDraftSaveTool)
    ctx.tools.register(listingDraftGetTool)
    ctx.tools.register(listingApplyPatchTool)
    ctx.tools.register(listingRenderDeliverablesTool)
  },
})
