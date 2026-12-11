import { readFileSync } from 'node:fs'
import { defineAgnesPlugin, defineTool, readOnlyTool, toolError, writeTool } from '@agnes/plugin-runtime'
import { Type } from '@sinclair/typebox'
import {
  createContainedWorkspaceFs,
  listDraftSummaries,
  patchDraft,
  readDraftBrief,
  readDraftBundle,
  renderDraftDeliverables,
  saveDraftBrief,
  saveInitialDraft,
  updatePersonalPreferences,
} from './lib/draft-store.mjs'
import { runQuickCheck } from './lib/quick-check.mjs'
import { assertSafeDraftId, loadSharedRules } from './lib/rules.mjs'

const ImageSlotSchema = Type.Object(
  {
    slot: Type.Integer({ minimum: 1, maximum: 12 }),
    role: Type.Union([Type.Literal('main'), Type.Literal('secondary'), Type.Literal('a_plus')]),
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
    highlights: Type.Optional(Type.String({ maxLength: 500 })),
    bullets: Type.Array(Type.String({ minLength: 1, maxLength: 1500 }), {
      minItems: 1,
      maxItems: 10,
    }),
    description: Type.String({ minLength: 1, maxLength: 8000 }),
    searchTerms: Type.String({ maxLength: 2000 }),
    technicalSpecs: Type.Optional(Type.Record(Type.String(), Type.String())),
    images: Type.Optional(Type.Array(ImageSlotSchema, { maxItems: 12 })),
    referenceAsins: Type.Optional(
      Type.Array(Type.String({ minLength: 10, maxLength: 10 }), { maxItems: 20 }),
    ),
    fieldSources: Type.Optional(
      Type.Record(
        Type.String(),
        Type.Union([Type.Literal('user'), Type.Literal('scraped'), Type.Literal('inferred')]),
      ),
    ),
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
    value: Type.Union([
      Type.String(),
      Type.Null(),
      ImageSlotSchema,
      Type.Array(Type.String()),
      Type.Array(ImageSlotSchema),
      Type.Record(Type.String(), Type.String()),
    ]),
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
      const out = await saveInitialDraft(ctx.fs, args)
      return {
        content: [{ type: 'text', text: JSON.stringify(out, null, 2) }],
        structured: out,
      }
    } catch (err) {
      return toolError(err.message)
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
      const { draft, metrics, rulesHash, complianceReport } = await readDraftBundle(ctx.fs, args.draftId)
      const out = { draft, metrics, rulesHash, complianceReport }
      return {
        content: [{ type: 'text', text: JSON.stringify(out, null, 2) }],
        structured: out,
      }
    } catch (err) {
      return toolError(err.message)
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
      const res = await patchDraft(ctx.fs, args)
      const out = {
        draftId: res.draft.draftId,
        previousRevision: res.previousRevision,
        revision: res.revision,
        autoFixRound: res.autoFixRound,
        maxAutoFixRounds: res.maxAutoFixRounds,
        auditState: res.auditState,
        changes: res.changes,
        metrics: res.metrics,
        paths: res.paths,
      }
      return {
        content: [{ type: 'text', text: JSON.stringify(out, null, 2) }],
        structured: out,
      }
    } catch (err) {
      return toolError(err.message)
    }
  },
})

export const listingBriefSaveTool = defineTool({
  name: 'listing_brief_save',
  description:
    'Persist structured user input context (product facts, designated keywords, competitor ASINs, Alexa Q&A insights, ad-hoc sessionPreferences, missingDataPolicy, and Step 1 SOP artifacts) to ecom/drafts/<draftId>/brief.json so both creation and compliance auditing share the exact user brief.',
  parameters: Type.Object(
    {
      draftId: Type.String({ minLength: 1, maxLength: 64 }),
      market: Type.Optional(Type.Union([Type.Literal('US')])),
      productFacts: Type.Optional(Type.Object({}, { additionalProperties: true })),
      designatedKeywords: Type.Optional(
        Type.Object(
          {
            title: Type.Optional(Type.String({ maxLength: 200 })),
            highlights: Type.Optional(Type.String({ maxLength: 200 })),
            bullets: Type.Optional(Type.Array(Type.String({ maxLength: 200 }), { maxItems: 20 })),
            supplementaryPool: Type.Optional(Type.Array(Type.String({ maxLength: 200 }), { maxItems: 200 })),
          },
          { additionalProperties: true },
        ),
      ),
      competitorAsins: Type.Optional(Type.Array(Type.String({ maxLength: 32 }), { maxItems: 20 })),
      customerInsights: Type.Optional(Type.Object({}, { additionalProperties: true })),
      sessionPreferences: Type.Optional(Type.Array(Type.String({ maxLength: 500 }), { maxItems: 30 })),
      missingDataPolicy: Type.Optional(Type.Object({}, { additionalProperties: true })),
      sopStageArtifacts: Type.Optional(Type.Object({}, { additionalProperties: true })),
    },
    { additionalProperties: false },
  ),
  meta: {
    ...writeTool,
    isDestructive: false,
    requiresApproval: 'never',
    discoveryGroup: 'amazon-listing',
  },
  async execute(args, ctx) {
    ctx.signal.throwIfAborted()
    try {
      const { draftId, ...payload } = args
      const out = await saveDraftBrief(ctx.fs, draftId, payload)
      return {
        content: [{ type: 'text', text: JSON.stringify(out, null, 2) }],
        structured: out,
      }
    } catch (err) {
      return toolError(err.message)
    }
  },
})

export const listingPreferencesUpdateTool = defineTool({
  name: 'listing_preferences_update',
  description:
    'Update Tier-2 personal listing preferences and personal banned words in ecom/rules/personal-preferences.json.',
  parameters: Type.Object(
    {
      enabled: Type.Optional(Type.Boolean()),
      strict: Type.Optional(Type.Boolean()),
      defaultSeverity: Type.Optional(Type.Union([Type.Literal('warning'), Type.Literal('blocker')])),
      addBannedWords: Type.Optional(Type.Array(Type.String({ maxLength: 200 }), { maxItems: 100 })),
      removeBannedWords: Type.Optional(Type.Array(Type.String({ maxLength: 200 }), { maxItems: 100 })),
      sectionPatches: Type.Optional(
        Type.Record(Type.String(), Type.Object({}, { additionalProperties: true })),
      ),
    },
    { additionalProperties: false },
  ),
  meta: {
    ...writeTool,
    isDestructive: false,
    requiresApproval: 'never',
    discoveryGroup: 'amazon-listing',
  },
  async execute(args, ctx) {
    ctx.signal.throwIfAborted()
    try {
      const out = await updatePersonalPreferences(ctx.fs, args)
      return {
        content: [{ type: 'text', text: JSON.stringify(out, null, 2) }],
        structured: out,
      }
    } catch (err) {
      return toolError(err.message)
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
      const out = await renderDraftDeliverables(ctx.fs, args.draftId)
      return {
        content: [{ type: 'text', text: JSON.stringify(out, null, 2) }],
        structured: out,
      }
    } catch (err) {
      return toolError(err.message)
    }
  },
})

const MAX_PREVIEW_IMAGE_BYTES = 2 * 1024 * 1024

async function loadSafeImagePreviews(fs, paths) {
  const previews = {}
  for (const relPath of paths) {
    if (typeof relPath !== 'string' || !relPath.trim()) continue
    const clean = relPath.trim()
    if (previews[clean]) continue
    try {
      const st = await fs.stat(clean)
      if (st.size > MAX_PREVIEW_IMAGE_BYTES) continue
      const bytes = await fs.read(clean)
      const buf = Buffer.from(bytes)
      let mime = null
      if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
        mime = 'image/png'
      } else if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
        mime = 'image/jpeg'
      }
      if (mime) {
        previews[clean] = `data:${mime};base64,${buf.toString('base64')}`
      }
    } catch {
      // Missing or unreadable image stays omitted; quickCheck reports structured finding
    }
  }
  return previews
}

export const LISTING_SERVICE_CAPABILITIES = [
  {
    name: 'listing.draft.list',
    kind: 'query',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    outputSchema: {},
    timeoutMs: 10000,
    maxResultBytes: 262144,
  },
  {
    name: 'listing.draft.read',
    kind: 'query',
    inputSchema: {
      type: 'object',
      properties: {
        draftId: { type: 'string', minLength: 1, maxLength: 64 },
      },
      required: ['draftId'],
      additionalProperties: false,
    },
    outputSchema: {},
    timeoutMs: 10000,
    maxResultBytes: 1048576,
  },
  {
    name: 'listing.draft.check',
    kind: 'query',
    inputSchema: {
      type: 'object',
      properties: {
        draftId: { type: 'string', minLength: 1, maxLength: 64 },
        listing: { type: 'object', additionalProperties: true },
        candidateImages: {
          type: 'array',
          maxItems: 12,
          items: { type: 'object', additionalProperties: true },
        },
      },
      additionalProperties: false,
    },
    outputSchema: {},
    timeoutMs: 10000,
    maxResultBytes: 262144,
  },
  {
    name: 'listing.draft.patch',
    kind: 'effect',
    inputSchema: {
      type: 'object',
      properties: {
        draftId: { type: 'string', minLength: 1, maxLength: 64 },
        expectedRevision: { type: 'integer', minimum: 1 },
        summary: { type: 'string', maxLength: 500 },
        patches: {
          type: 'array',
          minItems: 1,
          maxItems: 20,
          items: {
            type: 'object',
            properties: {
              target: { type: 'string', minLength: 1, maxLength: 128 },
              value: {},
              reason: { type: 'string', maxLength: 500 },
            },
            required: ['target', 'value'],
            additionalProperties: false,
          },
        },
      },
      required: ['draftId', 'patches'],
      additionalProperties: false,
    },
    outputSchema: {},
    timeoutMs: 10000,
    maxResultBytes: 524288,
    effectPolicy: {
      isDestructive: false,
      isOpenWorld: false,
      replay: 'idempotent',
      requiresApproval: 'never',
      approvalScopes: [],
    },
  },
]

function registerWorkbenchServices(ctx) {
  if (!ctx.services || typeof ctx.services.register !== 'function') return []
  const idempotencyCache = new Map()
  const capByName = Object.fromEntries(LISTING_SERVICE_CAPABILITIES.map((c) => [c.name, c]))
  const disposers = []

  disposers.push(
    ctx.services.register({
      ...capByName['listing.draft.list'],
      async handler(_input, sctx) {
        sctx.signal.throwIfAborted()
        const drafts = await listDraftSummaries(sctx.fs)
        return { drafts }
      },
    }),
  )

  disposers.push(
    ctx.services.register({
      ...capByName['listing.draft.read'],
      async handler(input, sctx) {
        sctx.signal.throwIfAborted()
        assertSafeDraftId(input.draftId)
        const bundle = await readDraftBundle(sctx.fs, input.draftId)
        const quickCheck = await runQuickCheck(sctx.fs, bundle.draft, bundle.rules, {
          personalPreferences: bundle.personalPreferences,
          brief: bundle.brief,
        })
        const previewHtml = await sctx.fs
          .read(`ecom/drafts/${bundle.draft.draftId}/amazon-preview.html`)
          .then((b) => new TextDecoder().decode(b))
          .catch(() => null)
        const imagePaths = (bundle.draft.images ?? []).map((img) => img?.path).filter(Boolean)
        const imagePreviews = await loadSafeImagePreviews(sctx.fs, imagePaths)
        return {
          ...bundle,
          quickCheck,
          previewHtml,
          imagePreviews,
        }
      },
    }),
  )

  disposers.push(
    ctx.services.register({
      ...capByName['listing.draft.check'],
      async handler(input, sctx) {
        sctx.signal.throwIfAborted()
        const { rules, personalPreferences, officialRulesHash, personalRulesHash, rulesHash } =
          await loadSharedRules(sctx.fs)
        let targetListing = input.listing ?? null
        let brief = null
        let imagesOnly = false
        if (input.draftId) {
          assertSafeDraftId(input.draftId)
          brief = await readDraftBrief(sctx.fs, input.draftId)
        }
        if (!targetListing && input.draftId) {
          const bundle = await readDraftBundle(sctx.fs, input.draftId)
          targetListing = bundle.draft
          brief = bundle.brief
        }
        if (Array.isArray(input.candidateImages)) {
          if (!targetListing) imagesOnly = true
          targetListing = {
            ...(targetListing ?? {}),
            images: input.candidateImages,
          }
        }
        if (!targetListing) {
          throw new Error('MISSING_INPUT: provide draftId, listing, or candidateImages.')
        }
        const quick = await runQuickCheck(sctx.fs, targetListing, rules, {
          personalPreferences,
          brief,
          imagesOnly,
        })
        const paths = (targetListing.images ?? []).map((i) => i?.path).filter(Boolean)
        const imagePreviews = await loadSafeImagePreviews(sctx.fs, paths)
        return { ...quick, rulesHash, officialRulesHash, personalRulesHash, imagePreviews }
      },
    }),
  )

  disposers.push(
    ctx.services.register({
      ...capByName['listing.draft.patch'],
      async handler(input, sctx) {
        sctx.signal.throwIfAborted()
        const opId = sctx.admission?.operationId
        if (opId && idempotencyCache.has(opId)) {
          return idempotencyCache.get(opId)
        }
        const workspaceRoot = sctx.session?.workspaceRoot ?? sctx.cwd
        if (!workspaceRoot) {
          throw new Error('E_WORKSPACE_REQUIRED: session workspaceRoot is unavailable.')
        }
        const writeFs = createContainedWorkspaceFs(workspaceRoot)
        const patched = await patchDraft(writeFs, {
          draftId: input.draftId,
          expectedRevision: input.expectedRevision,
          mode: 'user_edit',
          summary: input.summary ?? 'Updated from Listing Product Workbench',
          patches: input.patches,
        })
        const { rules, personalPreferences } = await loadSharedRules(writeFs)
        const brief = await readDraftBrief(writeFs, input.draftId)
        const quickCheck = await runQuickCheck(writeFs, patched.draft, rules, {
          personalPreferences,
          brief,
        })
        const imagePaths = (patched.draft.images ?? []).map((img) => img?.path).filter(Boolean)
        const imagePreviews = await loadSafeImagePreviews(writeFs, imagePaths)
        const result = {
          draft: patched.draft,
          brief,
          previousRevision: patched.previousRevision,
          revision: patched.revision,
          autoFixRound: patched.autoFixRound,
          rulesHash: patched.rulesHash,
          changes: patched.changes,
          metrics: patched.metrics,
          paths: patched.paths,
          previewHtml: patched.previewHtml,
          quickCheck,
          imagePreviews,
        }
        if (opId) {
          if (idempotencyCache.size >= 128) {
            const firstKey = idempotencyCache.keys().next().value
            idempotencyCache.delete(firstKey)
          }
          idempotencyCache.set(opId, result)
        }
        return result
      },
    }),
  )

  return disposers
}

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
    ctx.tools.register(listingBriefSaveTool)
    ctx.tools.register(listingPreferencesUpdateTool)
    ctx.tools.register(listingRenderDeliverablesTool)
    registerWorkbenchServices(ctx)
  },
})
