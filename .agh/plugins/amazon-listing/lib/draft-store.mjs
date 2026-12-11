import { lstatSync, realpathSync } from 'node:fs'
import { lstat, mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, relative, resolve } from 'node:path'
import { renderAmazonHtmlPreview, renderAmazonMarkdown } from './renderers.mjs'
import {
  assertSafeDraftId,
  computeListingMetrics,
  DRAFT_ID_REGEX,
  DRAFTS_DIR,
  loadSharedRules,
  PREFERENCES_PATH,
} from './rules.mjs'

const decoder = new TextDecoder()

export async function readJsonIfExists(fs, path) {
  try {
    const bytes = await fs.read(path)
    return JSON.parse(decoder.decode(bytes))
  } catch {
    return null
  }
}

export async function writeDraftDeliverables(fs, draft, rules, complianceReport) {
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
  return { metrics, paths: { draftPath, mdPath, htmlPath }, html }
}

export function applySinglePatch(draft, patch) {
  const target = String(patch?.target ?? '').trim()
  if (
    target === 'title' ||
    target === 'highlights' ||
    target === 'description' ||
    target === 'searchTerms' ||
    target === 'brand' ||
    target === 'price' ||
    target === 'categoryBreadcrumb'
  ) {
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
      throw new Error(
        `INVALID_PATCH_TARGET: bullet index ${idx} out of range (length ${draft.bullets?.length ?? 0}).`,
      )
    }
    if (typeof patch.value !== 'string') {
      throw new Error(`INVALID_PATCH_VALUE: target "${target}" requires a string value.`)
    }
    const before = draft.bullets[idx]
    draft.bullets[idx] = patch.value
    return { target, before, after: patch.value, reason: patch.reason ?? '' }
  }
  if (target === 'images') {
    if (!Array.isArray(patch.value)) {
      throw new Error('INVALID_PATCH_VALUE: target "images" requires an array of ImageSlot objects.')
    }
    const before = JSON.stringify(draft.images ?? [])
    draft.images = patch.value.map((img, idx) => ({ ...img, slot: img.slot ?? idx + 1 }))
    return { target, before, after: JSON.stringify(draft.images), reason: patch.reason ?? '' }
  }
  const imageMatch = target.match(/^images\[(\d+)\]$/)
  if (imageMatch) {
    const idx = Number(imageMatch[1])
    if (!Array.isArray(draft.images) || idx < 0 || idx >= draft.images.length) {
      throw new Error(
        `INVALID_PATCH_TARGET: image index ${idx} out of range (length ${draft.images?.length ?? 0}).`,
      )
    }
    if (!patch.value || typeof patch.value !== 'object' || Array.isArray(patch.value)) {
      throw new Error(`INVALID_PATCH_VALUE: target "${target}" requires an ImageSlot object.`)
    }
    const before = JSON.stringify(draft.images[idx])
    draft.images[idx] = { ...patch.value }
    return { target, before, after: JSON.stringify(draft.images[idx]), reason: patch.reason ?? '' }
  }
  if (target === 'technicalSpecs') {
    if (!patch.value || typeof patch.value !== 'object' || Array.isArray(patch.value)) {
      throw new Error('INVALID_PATCH_VALUE: target "technicalSpecs" requires a string record object.')
    }
    const normalized = {}
    for (const [k, v] of Object.entries(patch.value)) {
      if (typeof v !== 'string') {
        throw new Error(`INVALID_PATCH_VALUE: technicalSpecs["${k}"] must be a string.`)
      }
      if (k.trim()) normalized[k.trim()] = v
    }
    const before = JSON.stringify(draft.technicalSpecs ?? {})
    draft.technicalSpecs = normalized
    return { target, before, after: JSON.stringify(normalized), reason: patch.reason ?? '' }
  }
  const specMatch = target.match(/^technicalSpecs\.(.+)$/)
  if (specMatch) {
    const key = specMatch[1]
    if (patch.value === null) {
      draft.technicalSpecs = draft.technicalSpecs ?? {}
      const before = draft.technicalSpecs[key] ?? ''
      delete draft.technicalSpecs[key]
      return { target, before, after: '', reason: patch.reason ?? 'Removed spec' }
    }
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

export async function saveInitialDraft(fs, args) {
  assertSafeDraftId(args.draftId)
  const { rules, rulesHash, rulesSource } = await loadSharedRules(fs)
  const now = new Date().toISOString()
  const normalizedImages = (args.images ?? []).map((img, idx) => ({
    ...img,
    slot: img.slot ?? idx + 1,
    status: img.status ?? (img.path ? 'generated' : (rules.workflow?.defaultImageMode ?? 'planned')),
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
    ...(typeof args.highlights === 'string' && args.highlights ? { highlights: args.highlights } : {}),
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

  const { metrics, paths } = await writeDraftDeliverables(fs, draft, rules, null)
  return {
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
}

export async function readDraftBrief(fs, draftId) {
  assertSafeDraftId(draftId)
  return readJsonIfExists(fs, `${DRAFTS_DIR}/${draftId}/brief.json`)
}

export async function saveDraftBrief(fs, draftId, briefPayload) {
  assertSafeDraftId(draftId)
  const dir = `${DRAFTS_DIR}/${draftId}`
  const existing = await readJsonIfExists(fs, `${dir}/brief.json`)
  const now = new Date().toISOString()
  const merged = {
    ...(existing && typeof existing === 'object' ? existing : {}),
    ...(briefPayload && typeof briefPayload === 'object' ? briefPayload : {}),
    draftId,
    updatedAt: now,
    createdAt: existing?.createdAt ?? now,
  }
  const path = `${dir}/brief.json`
  await fs.write(path, `${JSON.stringify(merged, null, 2)}\n`)
  return { draftId, path, brief: merged }
}

export async function updatePersonalPreferences(fs, patch = {}) {
  const loaded = await loadSharedRules(fs)
  const next = structuredClone(loaded.personalPreferences)
  if (typeof patch.enabled === 'boolean') next.enabled = patch.enabled
  if (typeof patch.strict === 'boolean') next.strict = patch.strict
  if (patch.defaultSeverity === 'warning' || patch.defaultSeverity === 'blocker') {
    next.defaultSeverity = patch.defaultSeverity
  }
  next.prohibitedTerms = next.prohibitedTerms ?? { personalBannedWords: [], strict: false }
  const currentWords = Array.isArray(next.prohibitedTerms.personalBannedWords)
    ? [...next.prohibitedTerms.personalBannedWords]
    : []
  const byLower = new Map(currentWords.map((w) => [String(w).trim().toLowerCase(), String(w).trim()]))
  if (Array.isArray(patch.addBannedWords)) {
    for (const w of patch.addBannedWords) {
      const clean = String(w ?? '').trim()
      if (clean) byLower.set(clean.toLowerCase(), clean)
    }
  }
  if (Array.isArray(patch.removeBannedWords)) {
    for (const w of patch.removeBannedWords) {
      const clean = String(w ?? '')
        .trim()
        .toLowerCase()
      if (clean) byLower.delete(clean)
    }
  }
  next.prohibitedTerms.personalBannedWords = [...byLower.values()]

  if (
    patch.sectionPatches &&
    typeof patch.sectionPatches === 'object' &&
    !Array.isArray(patch.sectionPatches)
  ) {
    const allowedSections = new Set([
      'title',
      'highlights',
      'bullets',
      'description',
      'searchTerms',
      'style',
      'prohibitedTerms',
      'taskBriefEnforcement',
    ])
    for (const [sec, secVal] of Object.entries(patch.sectionPatches)) {
      if (!allowedSections.has(sec)) {
        throw new Error(`INVALID_PREFERENCE_SECTION: unsupported section "${sec}".`)
      }
      if (!secVal || typeof secVal !== 'object' || Array.isArray(secVal)) {
        throw new Error(`INVALID_PREFERENCE_VALUE: section "${sec}" must be an object.`)
      }
      next[sec] = { ...(next[sec] ?? {}), ...secVal }
    }
  }

  await fs.write(PREFERENCES_PATH, `${JSON.stringify(next, null, 2)}\n`)
  const reloaded = await loadSharedRules(fs)
  return {
    preferencesPath: PREFERENCES_PATH,
    personalPreferences: reloaded.personalPreferences,
    officialRulesHash: reloaded.officialRulesHash,
    personalRulesHash: reloaded.personalRulesHash,
    rulesHash: reloaded.rulesHash,
  }
}

export async function readDraftBundle(fs, draftId) {
  assertSafeDraftId(draftId)
  const dir = `${DRAFTS_DIR}/${draftId}`
  let draft
  try {
    const bytes = await fs.read(`${dir}/draft.json`)
    draft = JSON.parse(decoder.decode(bytes))
  } catch {
    throw new Error(`DRAFT_NOT_FOUND: no draft found at ${dir}/draft.json`)
  }
  const {
    rules,
    officialRules,
    personalPreferences,
    rulesHash,
    officialRulesHash,
    personalRulesHash,
    rulesSource,
    preferencesSource,
  } = await loadSharedRules(fs)
  const metrics = computeListingMetrics(draft, rules)
  const complianceReport = await readJsonIfExists(fs, `${dir}/compliance-report.json`)
  const brief = await readJsonIfExists(fs, `${dir}/brief.json`)
  return {
    draft,
    brief,
    metrics,
    rules,
    officialRules,
    personalPreferences,
    rulesHash,
    officialRulesHash,
    personalRulesHash,
    rulesSource,
    preferencesSource,
    complianceReport,
  }
}

export async function listDraftSummaries(fs) {
  let entries = []
  try {
    entries = await fs.list(DRAFTS_DIR)
  } catch {
    return []
  }
  const { rules } = await loadSharedRules(fs)
  const summaries = []
  for (const item of entries) {
    const name = typeof item === 'string' ? item : item?.name
    const kind = typeof item === 'string' ? 'directory' : item?.kind
    if (!name || kind === 'file' || !DRAFT_ID_REGEX.test(name)) continue
    const draft = await readJsonIfExists(fs, `${DRAFTS_DIR}/${name}/draft.json`)
    if (!draft || typeof draft !== 'object') continue
    const complianceReport = await readJsonIfExists(fs, `${DRAFTS_DIR}/${name}/compliance-report.json`)
    const metrics = computeListingMetrics(draft, rules)
    summaries.push({
      draftId: draft.draftId ?? name,
      asin: draft.asin ?? null,
      brand: draft.brand ?? '',
      title: draft.title ?? '',
      revision: draft.revision ?? 1,
      autoFixRound: draft.autoFixRound ?? 0,
      auditState: complianceReport?.auditState ?? draft.auditState ?? 'unchecked',
      blockingCount: complianceReport?.blockingCount ?? draft.blockingCount ?? 0,
      warningCount: complianceReport?.warningCount ?? 0,
      canDeliverAsCompliant: Boolean(complianceReport?.canDeliverAsCompliant ?? draft.canDeliverAsCompliant),
      updatedAt: draft.updatedAt ?? '',
      titleChars: metrics.titleChars,
      searchTermsBytesUtf8: metrics.searchTermsBytesUtf8,
    })
  }
  summaries.sort(
    (a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)) || a.draftId.localeCompare(b.draftId),
  )
  return summaries
}

export async function patchDraft(fs, args) {
  assertSafeDraftId(args.draftId)
  const dir = `${DRAFTS_DIR}/${args.draftId}`
  let draft
  try {
    const bytes = await fs.read(`${dir}/draft.json`)
    draft = JSON.parse(decoder.decode(bytes))
  } catch {
    throw new Error(`DRAFT_NOT_FOUND: no draft found at ${dir}/draft.json`)
  }

  if (args.expectedRevision !== undefined && draft.revision !== args.expectedRevision) {
    throw new Error(
      `REVISION_CONFLICT: expected revision ${args.expectedRevision} but current draft is revision ${draft.revision}. Re-read the draft before patching.`,
    )
  }

  const { rules, rulesHash } = await loadSharedRules(fs)
  const maxAutoFixRounds = rules?.workflow?.maxAutoFixRounds ?? 2

  if (args.mode === 'auto_fix' && (draft.autoFixRound ?? 0) >= maxAutoFixRounds) {
    throw new Error(
      JSON.stringify({
        code: 'MAX_AUTO_FIX_ROUNDS_EXCEEDED',
        draftId: draft.draftId,
        revision: draft.revision,
        autoFixRound: draft.autoFixRound ?? 0,
        maxAutoFixRounds,
        canDeliverAsCompliant: false,
        nextRequiredAction: 'ESCALATE_TO_USER',
        message: `已达自动修复硬上限：当前 autoFixRound=${draft.autoFixRound ?? 0}，已达到 maxAutoFixRounds=${maxAutoFixRounds}。请停止自动修复并升级交由用户决策。`,
      }),
    )
  }

  const nextDraft = structuredClone(draft)
  const changes = []
  for (const patch of args.patches) {
    changes.push(applySinglePatch(nextDraft, patch))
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

  const { metrics, paths, html } = await writeDraftDeliverables(fs, nextDraft, rules, null)
  return {
    draft: nextDraft,
    previousRevision: draft.revision,
    revision: nextDraft.revision,
    autoFixRound: nextDraft.autoFixRound,
    maxAutoFixRounds,
    auditState: nextDraft.auditState,
    rulesHash,
    changes,
    metrics,
    paths,
    previewHtml: html,
  }
}

export async function renderDraftDeliverables(fs, draftId) {
  assertSafeDraftId(draftId)
  const dir = `${DRAFTS_DIR}/${draftId}`
  let draft
  try {
    const bytes = await fs.read(`${dir}/draft.json`)
    draft = JSON.parse(decoder.decode(bytes))
  } catch {
    throw new Error(`DRAFT_NOT_FOUND: no draft found at ${dir}/draft.json`)
  }
  const { rules, rulesHash } = await loadSharedRules(fs)
  const complianceReport = await readJsonIfExists(fs, `${dir}/compliance-report.json`)
  const { metrics, paths } = await writeDraftDeliverables(fs, draft, rules, complianceReport)
  return {
    draftId: draft.draftId,
    revision: draft.revision,
    rulesHash,
    hasComplianceReport: Boolean(complianceReport),
    metrics,
    paths,
  }
}

/**
 * Strictly contained filesystem adapter used by the in-process effect service.
 * Refuses symlinks, path traversal, absolute paths, and writes outside ecom/drafts/<safeDraftId>/.
 */
export function createContainedWorkspaceFs(workspaceRoot) {
  const canonicalRoot = realpathSync(resolve(workspaceRoot))

  function resolveSafe(relPath) {
    if (typeof relPath !== 'string' || !relPath.trim()) {
      throw new Error('INVALID_PATH: path must be a non-empty string.')
    }
    const normalized = relPath.replace(/\\/g, '/')
    if (isAbsolute(normalized) || normalized.includes('\0') || /^[A-Za-z]:/.test(normalized)) {
      throw new Error(`PATH_TRAVERSAL_DENIED: "${relPath}" must be workspace-relative.`)
    }
    const target = resolve(canonicalRoot, normalized)
    const rel = relative(canonicalRoot, target)
    if (rel === '..' || rel.startsWith('..\\') || rel.startsWith('../') || isAbsolute(rel)) {
      throw new Error(`PATH_TRAVERSAL_DENIED: "${relPath}" escapes workspace root.`)
    }
    return { target, rel: rel.replace(/\\/g, '/') }
  }

  function assertNoSymlinks(target) {
    const rel = relative(canonicalRoot, target)
    if (!rel) return
    const parts = rel.split(/[\\/]/).filter(Boolean)
    let cur = canonicalRoot
    for (const part of parts) {
      cur = resolve(cur, part)
      try {
        const st = lstatSync(cur)
        if (st.isSymbolicLink()) {
          throw new Error(`SYMLINK_DENIED: symbolic links are not allowed (${part}).`)
        }
      } catch (err) {
        if (err?.code === 'ENOENT') break
        throw err
      }
    }
  }

  return {
    async read(relPath, opts = {}) {
      const { target } = resolveSafe(relPath)
      assertNoSymlinks(target)
      const st = await lstat(target)
      if (st.isSymbolicLink() || !st.isFile()) {
        throw new Error(`INVALID_FILE: "${relPath}" is not a regular file.`)
      }
      const buf = await readFile(target)
      if (opts.offset !== undefined || opts.limit !== undefined) {
        const start = opts.offset ?? 0
        const end = opts.limit !== undefined ? start + opts.limit : buf.length
        return new Uint8Array(buf.subarray(start, end))
      }
      return new Uint8Array(buf)
    },
    async write(relPath, data) {
      const { target, rel } = resolveSafe(relPath)
      const match = rel.match(
        /^ecom\/drafts\/([A-Za-z0-9][A-Za-z0-9._-]{0,63})\/(draft\.json|brief\.json|listing-preview\.md|amazon-preview\.html)$/,
      )
      if (!match) {
        throw new Error(`WRITE_OUTSIDE_DRAFTS_DENIED: "${relPath}" is not an allowed draft deliverable path.`)
      }
      assertSafeDraftId(match[1])
      assertNoSymlinks(dirname(target))
      await mkdir(dirname(target), { recursive: true })
      assertNoSymlinks(target)
      const buf = typeof data === 'string' ? Buffer.from(data, 'utf8') : Buffer.from(data)
      await writeFile(target, buf)
    },
    async list(relPath) {
      const { target } = resolveSafe(relPath)
      assertNoSymlinks(target)
      const entries = await readdir(target, { withFileTypes: true })
      return entries
        .filter((e) => !e.isSymbolicLink())
        .map((e) => ({ name: e.name, kind: e.isDirectory() ? 'directory' : 'file' }))
    },
    async stat(relPath) {
      const { target } = resolveSafe(relPath)
      assertNoSymlinks(target)
      const st = await lstat(target)
      if (st.isSymbolicLink()) throw new Error('SYMLINK_DENIED')
      return { size: st.size, kind: st.isDirectory() ? 'directory' : 'file', mtimeMs: st.mtimeMs }
    },
  }
}
