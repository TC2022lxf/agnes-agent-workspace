import { workbenchNavigation } from '@agnes/web-client'
import { Banner, Button, EmptyState, Icon, MetaText, Segmented, Tag } from '@agnes/web-ui'
import React from 'react'
import {
  createImageEditHandoff,
  DEFAULT_VISUAL_WORKBENCH_PANEL_ID,
  isSafeWorkspaceRelativePath,
  openVisualWorkbench,
  parseImageResultHandoff,
} from './handoff.js'
import { createFallbackTranslator } from './i18n.js'

const h = React.createElement
const encoder = new TextEncoder()

function utf8Bytes(text) {
  return encoder.encode(String(text ?? '')).length
}

function makeOpId(prefix = 'op') {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID()}`
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

/**
 * Simple word-level LCS diff returning [{ kind: 'same' | 'del' | 'add', text }]
 * for compact inline review after Agent edits.
 */
function computeWordDiff(beforeText, afterText) {
  const a = String(beforeText ?? '').split(/(\s+)/)
  const b = String(afterText ?? '').split(/(\s+)/)
  if (a.length * b.length > 12000) {
    return [
      { kind: 'del', text: String(beforeText ?? '') },
      { kind: 'add', text: String(afterText ?? '') },
    ]
  }
  const dp = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0))
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
    }
  }
  const out = []
  let i = 0
  let j = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      out.push({ kind: 'same', text: a[i] })
      i += 1
      j += 1
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push({ kind: 'del', text: a[i] })
      i += 1
    } else {
      out.push({ kind: 'add', text: b[j] })
      j += 1
    }
  }
  while (i < a.length) out.push({ kind: 'del', text: a[i++] })
  while (j < b.length) out.push({ kind: 'add', text: b[j++] })
  return out
}

function buildPatches(serverDraft, localForm) {
  const patches = []
  if (!serverDraft || !localForm) return patches
  const scalars = [
    'brand',
    'price',
    'categoryBreadcrumb',
    'title',
    'highlights',
    'description',
    'searchTerms',
  ]
  for (const field of scalars) {
    if ((localForm[field] ?? '') !== (serverDraft[field] ?? '')) {
      patches.push({
        target: field,
        value: localForm[field] ?? '',
        reason: `User edited ${field} in Listing Workbench`,
      })
    }
  }
  const sBullets = serverDraft.bullets ?? []
  const lBullets = localForm.bullets ?? []
  if (JSON.stringify(sBullets) !== JSON.stringify(lBullets)) {
    if (sBullets.length === lBullets.length) {
      for (let i = 0; i < lBullets.length; i += 1) {
        if (lBullets[i] !== sBullets[i]) {
          patches.push({
            target: `bullets[${i}]`,
            value: lBullets[i],
            reason: `User edited bullet ${i + 1} in Listing Workbench`,
          })
        }
      }
    } else {
      patches.push({
        target: 'bullets',
        value: lBullets,
        reason: 'User updated bullet points in Listing Workbench',
      })
    }
  }
  if (JSON.stringify(serverDraft.technicalSpecs ?? {}) !== JSON.stringify(localForm.technicalSpecs ?? {})) {
    patches.push({
      target: 'technicalSpecs',
      value: localForm.technicalSpecs ?? {},
      reason: 'User updated technical specs in Listing Workbench',
    })
  }
  if (JSON.stringify(serverDraft.images ?? []) !== JSON.stringify(localForm.images ?? [])) {
    patches.push({
      target: 'images',
      value: localForm.images ?? [],
      reason: 'User updated image slots in Listing Workbench',
    })
  }
  return patches
}

function formFromDraft(draft) {
  return {
    brand: draft.brand ?? '',
    price: draft.price ?? '',
    categoryBreadcrumb: draft.categoryBreadcrumb ?? '',
    title: draft.title ?? '',
    highlights: draft.highlights ?? '',
    bullets: Array.isArray(draft.bullets) ? [...draft.bullets] : [],
    description: draft.description ?? '',
    searchTerms: draft.searchTerms ?? '',
    technicalSpecs: { ...(draft.technicalSpecs ?? {}) },
    images: Array.isArray(draft.images) ? draft.images.map((img) => ({ ...img })) : [],
  }
}

function dataUriToBlobEntry(dataUri) {
  if (typeof dataUri !== 'string' || !dataUri.startsWith('data:image/')) {
    return null
  }
  if (
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function' ||
    typeof atob !== 'function' ||
    typeof Blob === 'undefined'
  ) {
    return { url: dataUri, revoke: null }
  }
  const match = /^data:(image\/[a-zA-Z0-9.+-]+);base64,([\s\S]+)$/.exec(dataUri)
  if (!match) {
    return { url: dataUri, revoke: null }
  }
  try {
    const bin = atob(match[2])
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i += 1) {
      bytes[i] = bin.charCodeAt(i)
    }
    const url = URL.createObjectURL(new Blob([bytes], { type: match[1] }))
    return { url, revoke: () => URL.revokeObjectURL(url) }
  } catch {
    return { url: dataUri, revoke: null }
  }
}

function useBlobPreviewMap(rawPreviews) {
  const [mapped, setMapped] = React.useState({})
  React.useEffect(() => {
    if (!rawPreviews || typeof rawPreviews !== 'object') {
      setMapped({})
      return undefined
    }
    const next = {}
    const revokers = []
    for (const [relPath, dataUri] of Object.entries(rawPreviews)) {
      const entry = dataUriToBlobEntry(dataUri)
      if (!entry) continue
      next[relPath] = entry.url
      if (entry.revoke) revokers.push(entry.revoke)
    }
    setMapped(next)
    return () => {
      for (const revoke of revokers) {
        try {
          revoke()
        } catch {}
      }
    }
  }, [rawPreviews])
  return mapped
}

function resolvePreviewHtmlImages(html, draftId, imagePreviews) {
  if (!html) return ''
  let resolved = html
  if (imagePreviews && typeof imagePreviews === 'object') {
    for (const [relPath, srcUri] of Object.entries(imagePreviews)) {
      if (typeof srcUri !== 'string' || (!srcUri.startsWith('data:image/') && !srcUri.startsWith('blob:'))) {
        continue
      }
      const shortName = relPath.startsWith(`ecom/drafts/${draftId}/`)
        ? relPath.slice(`ecom/drafts/${draftId}/`.length)
        : relPath
      resolved = resolved.split(`src="${shortName}"`).join(`src="${srcUri}"`)
      resolved = resolved.split(`src="${relPath}"`).join(`src="${srcUri}"`)
    }
  }
  return resolved
}

function extractPreviewBodyHtml(html, draftId, imagePreviews) {
  const withImages = resolvePreviewHtmlImages(html, draftId, imagePreviews)
  if (!withImages) return ''
  const bodyMatch = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(withImages)
  const rawBody = bodyMatch ? bodyMatch[1] : withImages
  return rawBody
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/\s+style\s*=\s*(?:"[^"]*"|'[^']*')/gi, '')
    .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*')/gi, '')
}

function liveFieldWarnings(form, rules) {
  const warnings = {}
  const add = (target, item) => {
    if (!warnings[target]) warnings[target] = []
    warnings[target].push(item)
  }
  if (!form || !rules) return warnings
  const titleMax = rules.title?.maxChars ?? 200
  const forbidChars = rules.title?.forbidChars ?? ['!', '$', '?', '_', '{', '}', '^']
  const badChars = forbidChars.filter((c) => (form.title ?? '').includes(c))
  if ((form.title ?? '').length > titleMax) {
    add('title', {
      ruleId: 'LIVE_TITLE_MAX',
      severity: 'blocker',
      message: `标题当前 ${form.title.length}/${titleMax} 字符，已超过官方上限。`,
    })
  }
  if (badChars.length > 0) {
    add('title', {
      ruleId: 'LIVE_TITLE_FORBIDDEN_CHARS',
      severity: 'blocker',
      message: `标题包含官方禁用字符：${badChars.join(' ')}`,
    })
  }
  const promo = rules.prohibitedTerms?.promotional ?? []
  const scanTerms = (target, text) => {
    const lower = String(text ?? '').toLowerCase()
    for (const t of promo) {
      const clean = String(t).toLowerCase()
      if (clean && lower.includes(clean)) {
        add(target, {
          ruleId: 'LIVE_PROHIBITED_TERM',
          severity: 'blocker',
          message: `检测到官方促销违禁词 "${t}"。`,
        })
      }
    }
  }
  scanTerms('title', form.title)
  ;(form.bullets ?? []).forEach((b, idx) => {
    const maxB = rules.bullets?.maxCharsPerBullet ?? 500
    if ((b ?? '').length > maxB) {
      add(`bullets[${idx}]`, {
        ruleId: 'LIVE_BULLET_MAX',
        severity: 'blocker',
        message: `第 ${idx + 1} 条卖点超过 ${maxB} 字符上限。`,
      })
    }
    scanTerms(`bullets[${idx}]`, b)
  })
  const maxBytes = rules.searchTerms?.maxBytesUtf8 ?? 250
  const stBytes = utf8Bytes(form.searchTerms)
  if (stBytes > maxBytes) {
    add('searchTerms', {
      ruleId: 'LIVE_SEARCH_TERMS_BYTES',
      severity: 'blocker',
      message: `后台搜索词当前 ${stBytes}/${maxBytes} UTF-8 字节，已超限。`,
    })
  }
  if (/[,;:.!?]/.test(form.searchTerms ?? '')) {
    add('searchTerms', {
      ruleId: 'LIVE_SEARCH_TERMS_PUNCT',
      severity: 'warning',
      message: '后台搜索词建议仅用空格分隔，不要包含标点符号。',
    })
  }
  return warnings
}

export function createListingPanel({ agnes, profileServices, session, localeService, publicConfig }) {
  const visualPanelId =
    typeof publicConfig?.visualWorkbenchPanelId === 'string' && publicConfig.visualWorkbenchPanelId.trim()
      ? publicConfig.visualWorkbenchPanelId.trim()
      : DEFAULT_VISUAL_WORKBENCH_PANEL_ID

  const callQuery = async (name, input) => {
    try {
      return await agnes.services.call(name, input)
    } catch (err) {
      if (profileServices?.query) {
        return await profileServices.query(name, input)
      }
      throw err
    }
  }

  const callEffect = async (name, input, operationId) => {
    try {
      return await agnes.services.effect(name, input, { operationId })
    } catch (err) {
      if (profileServices?.effect) {
        return await profileServices.effect(name, input, { operationId })
      }
      throw err
    }
  }

  let rememberedDraftId = ''
  let rememberedTab = 'edit'

  return function ListingWorkbenchPanel({ context }) {
    const contextTRef = React.useRef(context?.t)
    contextTRef.current = context?.t

    const [activeLocale, setActiveLocale] = React.useState(() => localeService?.locale ?? 'en')
    React.useEffect(() => {
      if (!localeService?.subscribe) return undefined
      return localeService.subscribe(() => setActiveLocale(localeService.locale))
    }, [])

    const t = React.useCallback(
      (key, vars) => {
        const res = contextTRef.current ? contextTRef.current(key, vars) : key
        if (res && res !== key) return res
        const currentLoc =
          localeService?.locale ?? (typeof document !== 'undefined' ? document.documentElement.lang : 'en')
        return createFallbackTranslator(currentLoc)(key, vars)
      },
      [activeLocale],
    )

    const subscribeReady = React.useCallback(
      (listener) => (session?.readiness?.subscribe ? session.readiness.subscribe(listener) : () => {}),
      [],
    )
    const getReadySnap = React.useCallback(
      () =>
        session?.readiness?.getSnapshot ? session.readiness.getSnapshot() : { status: 'ready', epoch: 1 },
      [],
    )
    const readiness = React.useSyncExternalStore(subscribeReady, getReadySnap)

    const [drafts, setDrafts] = React.useState([])
    const [selectedDraftId, setSelectedDraftId] = React.useState(() => rememberedDraftId)
    const [bundle, setBundle] = React.useState(null)
    const [form, setForm] = React.useState(null)
    const [loading, setLoading] = React.useState(true)
    const [saving, setSaving] = React.useState(false)
    const [error, setError] = React.useState('')
    const [activeTab, setActiveTab] = React.useState(() => rememberedTab)
    const [pdpMode, setPdpMode] = React.useState('desktop')
    const [metaOpen, setMetaOpen] = React.useState(false)
    const [conflictState, setConflictState] = React.useState(null)
    const [agentTarget, setAgentTarget] = React.useState(null)
    const [agentInstruction, setAgentInstruction] = React.useState('')
    const [agentToast, setAgentToast] = React.useState('')
    const [recentAgentDiffs, setRecentAgentDiffs] = React.useState({})
    const [incomingHandoff, setIncomingHandoff] = React.useState(null)
    const [incomingCheck, setIncomingCheck] = React.useState(null)
    const [l0Notice, setL0Notice] = React.useState(false)
    const [manualPaths, setManualPaths] = React.useState({})
    const [newSpecKey, setNewSpecKey] = React.useState('')
    const [newSpecVal, setNewSpecVal] = React.useState('')
    const [complianceFilter, setComplianceFilter] = React.useState('all')
    const [briefOpen, setBriefOpen] = React.useState(true)
    const [dismissedSoft, setDismissedSoft] = React.useState({})
    const [checkingQuick, setCheckingQuick] = React.useState(false)
    const [showHighlights, setShowHighlights] = React.useState(false)

    const epochRef = React.useRef(0)
    const userSwitchRef = React.useRef(false)
    const projTimerRef = React.useRef(null)
    const refreshInFlightRef = React.useRef(null)
    const refreshAllRef = React.useRef(null)
    const loadDraftDetailRef = React.useRef(null)
    const formRef = React.useRef(form)
    formRef.current = form
    const bundleRef = React.useRef(bundle)
    bundleRef.current = bundle
    const selectedIdRef = React.useRef(selectedDraftId)
    React.useEffect(() => {
      if (selectedDraftId) rememberedDraftId = selectedDraftId
    }, [selectedDraftId])
    React.useEffect(() => {
      rememberedTab = activeTab
    }, [activeTab])
    const blobPreviews = useBlobPreviewMap(bundle?.imagePreviews)
    const incomingBlobPreviews = useBlobPreviewMap(incomingCheck?.imagePreviews)

    const loadDraftDetail = React.useCallback(
      async (draftId, { preserveDirty = false, userInitiated = false } = {}) => {
        if (!draftId) return
        const myEpoch = ++epochRef.current
        if (userInitiated) {
          userSwitchRef.current = true
          selectedIdRef.current = draftId
          if (projTimerRef.current) {
            clearTimeout(projTimerRef.current)
            projTimerRef.current = null
          }
        }
        try {
          const nextBundle = await callQuery('listing.draft.read', { draftId })
          if (myEpoch !== epochRef.current) return
          if (selectedIdRef.current && selectedIdRef.current !== draftId) return
          const prevBundle = bundleRef.current
          const prevDirty =
            prevBundle?.draft && formRef.current
              ? buildPatches(prevBundle.draft, formRef.current).length > 0
              : false

          if (
            preserveDirty &&
            prevDirty &&
            prevBundle?.draft?.draftId === nextBundle.draft?.draftId &&
            nextBundle.draft?.revision !== prevBundle.draft?.revision
          ) {
            setConflictState({
              serverBundle: nextBundle,
              serverRev: nextBundle.draft.revision,
            })
            return
          }

          // Detect external Agent changes between same-draft revisions
          if (
            prevBundle?.draft?.draftId === nextBundle.draft?.draftId &&
            nextBundle.draft?.revision > prevBundle.draft?.revision
          ) {
            const latestHist = nextBundle.draft.revisionHistory?.at(-1)
            if (latestHist && Array.isArray(latestHist.changes) && latestHist.changes.length > 0) {
              const diffMap = {}
              for (const ch of latestHist.changes) {
                diffMap[ch.target] = {
                  prevRev: prevBundle.draft.revision,
                  currRev: nextBundle.draft.revision,
                  before: ch.before,
                  after: ch.after,
                  mode: latestHist.mode,
                }
              }
              setRecentAgentDiffs(diffMap)
            }
          }

          setBundle(nextBundle)
          setForm(formFromDraft(nextBundle.draft))
          setConflictState(null)
          setError('')
        } catch (err) {
          if (myEpoch !== epochRef.current) return
          setError(err?.message || t('ecom.listing.error.load'))
        } finally {
          if (userInitiated && myEpoch === epochRef.current) {
            userSwitchRef.current = false
          }
        }
      },
      [t],
    )

    loadDraftDetailRef.current = loadDraftDetail

    const refreshAll = React.useCallback(
      async ({ preserveDirty = false, preferredDraftId } = {}) => {
        const readinessSnap = session?.readiness?.getSnapshot?.()
        if (readinessSnap && readinessSnap.status !== 'ready') return
        if (refreshInFlightRef.current && !preferredDraftId) {
          return refreshInFlightRef.current
        }
        const run = (async () => {
          setLoading((prev) => (bundleRef.current ? prev : true))
          try {
            const res = await callQuery('listing.draft.list', {})
            const list = Array.isArray(res?.drafts) ? res.drafts : []
            setDrafts(list)
            const pick =
              preferredDraftId && list.some((d) => d.draftId === preferredDraftId)
                ? preferredDraftId
                : selectedIdRef.current && list.some((d) => d.draftId === selectedIdRef.current)
                  ? selectedIdRef.current
                  : (list[0]?.draftId ?? '')
            selectedIdRef.current = pick
            if (pick) rememberedDraftId = pick
            setSelectedDraftId(pick)
            const listed = list.find((row) => row.draftId === pick)
            const loaded = bundleRef.current?.draft
            const unchanged =
              preserveDirty &&
              listed &&
              loaded?.draftId === pick &&
              listed.revision === loaded.revision
            if (unchanged) return
            if (pick && !userSwitchRef.current) {
              await loadDraftDetail(pick, { preserveDirty })
            } else if (!pick) {
              setBundle(null)
              setForm(null)
            }
            setError('')
          } catch (err) {
            setError(err?.message || t('ecom.listing.error.load'))
          } finally {
            setLoading(false)
            if (refreshInFlightRef.current === run) {
              refreshInFlightRef.current = null
            }
          }
        })()
        refreshInFlightRef.current = run
        return run
      },
      [loadDraftDetail, t],
    )
    refreshAllRef.current = refreshAll

    // Initial load & session readiness subscription (do NOT depend on unstable context/refreshAll identity)
    React.useEffect(() => {
      if (readiness?.status !== 'ready') {
        setBundle(null)
        setForm(null)
        setLoading(false)
        return undefined
      }
      void refreshAllRef.current?.({ preserveDirty: false })
      const unsubProj = session?.projection?.subscribe?.(() => {
        if (projTimerRef.current) clearTimeout(projTimerRef.current)
        projTimerRef.current = setTimeout(() => {
          projTimerRef.current = null
          if (!userSwitchRef.current) {
            void refreshAllRef.current?.({ preserveDirty: true })
          }
        }, 1200)
      })
      return () => {
        if (projTimerRef.current) {
          clearTimeout(projTimerRef.current)
          projTimerRef.current = null
        }
        unsubProj?.()
      }
    }, [readiness?.status, readiness?.sessionId, readiness?.epoch])

    React.useEffect(() => {
      const openDraft = (draftId) => {
        const cleanId = String(draftId || '').trim()
        if (!cleanId) return
        selectedIdRef.current = cleanId
        rememberedDraftId = cleanId
        setSelectedDraftId(cleanId)
        void loadDraftDetailRef.current?.(cleanId, { preserveDirty: false })
      }
      const fromStore = () => {
        try {
          const pending = sessionStorage.getItem('listing:pending-draft')
          if (!pending) return
          sessionStorage.removeItem('listing:pending-draft')
          openDraft(pending)
        } catch {
          /* session storage is optional */
        }
      }
      fromStore()
      const onOpen = (event) => openDraft(event?.detail?.draftId)
      window.addEventListener('listing:open-draft', onOpen)
      return () => window.removeEventListener('listing:open-draft', onOpen)
    }, [])

    // Watch incoming context.selection (e.g. agnes.handoff.image-result.v1 or explicit draftId) once per selection
    const lastSelectionRef = React.useRef(null)
    React.useEffect(() => {
      const sel = context?.selection
      if (!sel || typeof sel !== 'object' || sel === lastSelectionRef.current) return
      lastSelectionRef.current = sel
      const handoffResult = parseImageResultHandoff(sel)
      if (handoffResult) {
        setIncomingHandoff(handoffResult)
        rememberedTab = 'images'
        setActiveTab('images')
        if (handoffResult.context.draftId && handoffResult.context.draftId !== selectedIdRef.current) {
          selectedIdRef.current = handoffResult.context.draftId
          rememberedDraftId = handoffResult.context.draftId
          setSelectedDraftId(handoffResult.context.draftId)
          void loadDraftDetailRef.current?.(handoffResult.context.draftId, { preserveDirty: true })
        }
        const slotIdx = handoffResult.context.slotIndex
        const existingSlot = bundleRef.current?.draft?.images?.[slotIdx]
        void callQuery('listing.draft.check', {
          candidateImages: [
            {
              slot: existingSlot?.slot ?? slotIdx + 1,
              role: existingSlot?.role ?? (slotIdx === 0 ? 'main' : 'secondary'),
              status: handoffResult.result.status,
              path: handoffResult.result.path,
            },
          ],
        })
          .then((checkRes) => setIncomingCheck(checkRes))
          .catch(() => setIncomingCheck(null))
        return
      }
      if (typeof sel.draftId === 'string' && sel.draftId.trim()) {
        const cleanId = sel.draftId.trim()
        selectedIdRef.current = cleanId
        rememberedDraftId = cleanId
        setSelectedDraftId(cleanId)
        void loadDraftDetailRef.current?.(cleanId, { preserveDirty: false })
      }
    }, [context?.selection])

    const serverDraft = bundle?.draft ?? null
    const dirtyPatches = React.useMemo(() => buildPatches(serverDraft, form), [serverDraft, form])
    const isDirty = dirtyPatches.length > 0

    const applyPatchEffect = React.useCallback(
      async (patches, summary, expectedRevisionOverride) => {
        if (!serverDraft || patches.length === 0) return null
        setSaving(true)
        setError('')
        const opId = makeOpId('listing-edit')
        try {
          const res = await callEffect(
            'listing.draft.patch',
            {
              draftId: serverDraft.draftId,
              expectedRevision: expectedRevisionOverride ?? serverDraft.revision,
              summary,
              patches,
            },
            opId,
          )
          setBundle((prev) => ({
            ...(prev ?? {}),
            draft: res.draft,
            metrics: res.metrics,
            quickCheck: res.quickCheck,
            previewHtml: res.previewHtml,
            imagePreviews: res.imagePreviews ?? prev?.imagePreviews ?? {},
          }))
          setForm(formFromDraft(res.draft))
          setConflictState(null)
          setDrafts((prev) =>
            prev.map((item) =>
              item.draftId === res.draft.draftId
                ? {
                    ...item,
                    revision: res.draft.revision,
                    auditState: res.draft.auditState,
                    blockingCount: res.quickCheck?.blockingCount ?? 0,
                    updatedAt: res.draft.updatedAt,
                  }
                : item,
            ),
          )
          return res
        } catch (err) {
          const msg = String(err?.message ?? '')
          if (msg.includes('REVISION_CONFLICT')) {
            await refreshAll({ preserveDirty: true })
          } else {
            setError(msg || 'Save failed')
          }
          return null
        } finally {
          setSaving(false)
        }
      },
      [serverDraft, refreshAll],
    )

    const sendAgentDirective = React.useCallback(
      async (target, instruction, extra = {}) => {
        if (!serverDraft || !instruction.trim()) return
        const snippet = extra.selectedText ? `\nSelected snippet: "${extra.selectedText}"` : ''
        const ruleNote = extra.ruleId ? `\nCompliance ruleId to resolve: ${extra.ruleId}` : ''
        const promptText = [
          `[Listing Workbench Edit Directive]`,
          `Target draftId: "${serverDraft.draftId}"`,
          `Target field: "${target}"`,
          `Locked expectedRevision: ${serverDraft.revision}${snippet}${ruleNote}`,
          `User instruction: ${instruction.trim()}`,
          `Constraint: Only modify "${target}" using listing_apply_patch({ draftId: "${serverDraft.draftId}", expectedRevision: ${serverDraft.revision}, mode: "user_edit", patches: [...] }) and obey Amazon US rules.`,
        ].join('\n')

        try {
          const blocks = [{ type: 'text', text: promptText }]
          let pending = null
          if (session?.commands?.prompt) {
            pending = session.commands.prompt(blocks)
          } else if (session?.commands?.steer) {
            pending = session.commands.steer(blocks)
          }
          setAgentTarget(null)
          setAgentInstruction('')
          setAgentToast(t('ecom.listing.agent.sent'))
          setTimeout(() => setAgentToast(''), 3500)
          if (pending && typeof pending.catch === 'function') {
            pending.catch((err) => {
              setError(err?.message || 'Failed to send directive to session')
            })
          }
        } catch (err) {
          setError(err?.message || 'Failed to send directive to session')
        }
      },
      [serverDraft, t],
    )

    const openAgentDirective = (target, opts = {}) => {
      let selectedText = opts.selectedText ?? ''
      if (!selectedText && typeof window !== 'undefined' && window.getSelection) {
        const rawSel = String(window.getSelection()?.toString() ?? '').trim()
        if (rawSel && rawSel.length <= 240) selectedText = rawSel
      }
      setAgentTarget({ target, selectedText, ruleId: opts.ruleId ?? '' })
      setAgentInstruction(opts.presetInstruction ?? '')
    }

    const runManualQuickCheck = React.useCallback(async () => {
      if (!serverDraft || !form) return
      setCheckingQuick(true)
      try {
        const quick = await callQuery('listing.draft.check', {
          draftId: serverDraft.draftId,
          listing: form,
        })
        setBundle((prev) => ({ ...(prev ?? {}), quickCheck: quick }))
      } catch (err) {
        setError(err?.message || 'Quick check failed')
      } finally {
        setCheckingQuick(false)
      }
    }, [serverDraft, form])

    const requestSubjectiveAudit = React.useCallback(async () => {
      if (!serverDraft) return
      const promptText = [
        `[Listing Compliance Subjective Audit Request]`,
        `Target draftId: "${serverDraft.draftId}"`,
        `Locked revision: ${serverDraft.revision}`,
        `Action: Run compliance_rules_check({ draftId: "${serverDraft.draftId}" }) and compliance_subjective_audit({ draftId: "${serverDraft.draftId}" }) using shared rules + brief.json context, then persist via compliance_audit_summary({ draftId: "${serverDraft.draftId}", subjectiveReport }). Do NOT mutate draft.json unless asked.`,
      ].join('\n')
      try {
        const blocks = [{ type: 'text', text: promptText }]
        if (session?.commands?.prompt) {
          void session.commands.prompt(blocks)
        } else if (session?.commands?.steer) {
          void session.commands.steer(blocks)
        }
        setAgentToast(t('ecom.listing.compliance.auditRequested'))
        setTimeout(() => setAgentToast(''), 3500)
      } catch (err) {
        setError(err?.message || 'Failed to request subjective audit')
      }
    }, [serverDraft, t])

    const locateField = (target) => {
      rememberedTab = 'edit'
      setActiveTab('edit')
      if (target === 'highlights') setShowHighlights(true)
      if (typeof document !== 'undefined') {
        const base = String(target ?? '').startsWith('bullets')
          ? 'bullets'
          : String(target ?? '').startsWith('images')
            ? 'images'
            : String(target ?? 'title')
        const doScroll = () => {
          const el =
            document.querySelector(`[data-testid="card-${base}"]`) ??
            document.querySelector(`[data-testid="input-${base}"]`)
          if (el && typeof el.scrollIntoView === 'function') {
            el.scrollIntoView({ behavior: 'smooth', block: 'center' })
          }
        }
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(doScroll)
        else setTimeout(doScroll, 20)
      }
    }

    const rules = bundle?.rules ?? {}
    const quickFindings = bundle?.quickCheck?.findings ?? []
    const reportIsCurrent = bundle?.complianceReport?.revision === bundle?.draft?.revision
    const reportFindings = reportIsCurrent ? (bundle?.complianceReport?.findings ?? []) : []
    const mergedFindings = React.useMemo(() => {
      const byKey = new Map()
      for (const f of [...reportFindings, ...quickFindings]) {
        const key = `${f.ruleId ?? ''}::${f.target ?? ''}`
        byKey.set(key, f)
      }
      return [...byKey.values()]
    }, [reportFindings, quickFindings])

    const liveWarnings = React.useMemo(() => liveFieldWarnings(form, rules), [form, rules])

    const findingsForTarget = (target) => {
      const list = mergedFindings.filter((f) => f.target === target)
      const live = liveWarnings[target] ?? []
      return { server: list, live }
    }

    const renderFieldFindings = (target) => {
      const { server, live } = findingsForTarget(target)
      if (server.length === 0 && live.length === 0) return null
      return h(
        'div',
        { className: 'lw-findings', 'data-testid': `findings-${target}` },
        ...server.map((f, idx) =>
          h(
            'div',
            {
              key: f.id ?? `${f.ruleId}-${idx}`,
              className: `lw-finding lw-finding--${f.severity === 'blocker' ? 'blocker' : 'warning'}`,
              'data-testid': `finding-${f.ruleId}`,
            },
            h(
              'div',
              { className: 'lw-finding-head' },
              h(Tag, { tone: f.severity === 'blocker' ? 'bad' : 'warn' }, f.ruleId),
              h('span', { className: 'lw-finding-msg' }, f.message),
            ),
            h(
              'div',
              { className: 'lw-finding-actions' },
              f.suggestedPatch
                ? h(
                    Button,
                    {
                      size: 'small',
                      appearance: 'primary',
                      disabled: saving,
                      'data-testid': `apply-fix-${f.ruleId}`,
                      onClick: () =>
                        void applyPatchEffect([f.suggestedPatch], `Apply compliance fix (${f.ruleId})`),
                    },
                    t('ecom.listing.action.applyFix'),
                  )
                : null,
              h(
                Button,
                {
                  size: 'small',
                  appearance: 'ghost',
                  'data-testid': `ask-fix-${f.ruleId}`,
                  onClick: () =>
                    openAgentDirective(target, {
                      ruleId: f.ruleId,
                      presetInstruction: `Fix ${f.ruleId}: ${f.message}`,
                    }),
                },
                t('ecom.listing.action.askAgentFix'),
              ),
            ),
          ),
        ),
        ...live.map((lf, idx) =>
          h(
            'div',
            {
              key: `live-${lf.ruleId}-${idx}`,
              className: `lw-finding lw-finding--${lf.severity === 'blocker' ? 'blocker' : 'warning'}`,
              'data-testid': `live-finding-${lf.ruleId}`,
            },
            h(
              'div',
              { className: 'lw-finding-head' },
              h(Tag, { tone: lf.severity === 'blocker' ? 'bad' : 'warn' }, lf.ruleId),
              h('span', { className: 'lw-finding-msg' }, lf.message),
            ),
          ),
        ),
      )
    }

    const renderRecentDiff = (target) => {
      const diff = recentAgentDiffs[target]
      if (!diff) return null
      const tokens = computeWordDiff(diff.before, diff.after)
      return h(
        'div',
        { className: 'lw-agent-diff', 'data-testid': `agent-diff-${target}` },
        h(
          'div',
          { className: 'lw-agent-diff-head' },
          h(MetaText, null, t('ecom.listing.diff.agentUpdated', { prev: diff.prevRev, curr: diff.currRev })),
          h(
            'div',
            { className: 'lw-row-gap' },
            h(
              Button,
              {
                size: 'small',
                appearance: 'ghost',
                'data-testid': `undo-agent-${target}`,
                onClick: async () => {
                  const res = await applyPatchEffect(
                    [{ target, value: diff.before, reason: `Undo Agent edit on ${target}` }],
                    `Undo edit on ${target}`,
                  )
                  if (res) {
                    setRecentAgentDiffs((prev) => {
                      const next = { ...prev }
                      delete next[target]
                      return next
                    })
                  }
                },
              },
              t('ecom.listing.action.undoAgent'),
            ),
            h(
              Button,
              {
                size: 'small',
                appearance: 'ghost',
                onClick: () =>
                  setRecentAgentDiffs((prev) => {
                    const next = { ...prev }
                    delete next[target]
                    return next
                  }),
              },
              '×',
            ),
          ),
        ),
        h(
          'div',
          { className: 'lw-diff-body' },
          ...tokens.map((tok, i) =>
            h(
              'span',
              {
                key: i,
                className:
                  tok.kind === 'del' ? 'lw-diff-del' : tok.kind === 'add' ? 'lw-diff-add' : 'lw-diff-same',
              },
              tok.text,
            ),
          ),
        ),
      )
    }

    const renderAgentPopover = (target) => {
      if (!agentTarget || agentTarget.target !== target) return null
      return h(
        'div',
        { className: 'lw-agent-popover', 'data-testid': 'agent-directive-popover' },
        h(
          'div',
          { className: 'lw-agent-popover-head' },
          h('strong', null, t('ecom.listing.agent.title', { target })),
          h(
            Tag,
            { tone: 'info', 'data-testid': 'agent-locked-anchor' },
            t('ecom.listing.agent.lockedAnchor', {
              draftId: serverDraft.draftId,
              target,
              rev: serverDraft.revision,
            }),
          ),
        ),
        agentTarget.selectedText
          ? h(
              'div',
              { className: 'lw-agent-chip' },
              t('ecom.listing.agent.selection', { text: agentTarget.selectedText }),
            )
          : null,
        agentTarget.ruleId
          ? h(
              'div',
              { className: 'lw-agent-chip' },
              t('ecom.listing.agent.rule', { ruleId: agentTarget.ruleId }),
            )
          : null,
        h(
          'div',
          { className: 'lw-preset-row' },
          h(
            'button',
            {
              type: 'button',
              className: 'agh-btn agh-btn--ghost agh-btn--sm',
              onClick: () =>
                setAgentInstruction(
                  'Tighten copy cleanly within the Amazon US character/byte limit while keeping primary keywords.',
                ),
            },
            t('ecom.listing.agent.preset.tighten'),
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'agh-btn agh-btn--ghost agh-btn--sm',
              onClick: () =>
                setAgentInstruction(
                  'Remove any prohibited promotional terms or trademark risks while keeping key selling points.',
                ),
            },
            t('ecom.listing.agent.preset.compliance'),
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'agh-btn agh-btn--ghost agh-btn--sm',
              onClick: () =>
                setAgentInstruction(
                  'Sharpen buyer benefits and lead with strongest outcome in the opening words.',
                ),
            },
            t('ecom.listing.agent.preset.conversion'),
          ),
        ),
        h('textarea', {
          className: 'lw-textarea',
          rows: 3,
          value: agentInstruction,
          'aria-label': t('ecom.listing.agent.placeholder'),
          placeholder: t('ecom.listing.agent.placeholder'),
          'data-testid': 'agent-directive-input',
          onChange: (e) => setAgentInstruction(e.target.value),
        }),
        h(
          'div',
          { className: 'lw-agent-popover-foot' },
          h(
            Button,
            {
              size: 'small',
              appearance: 'ghost',
              onClick: () => setAgentTarget(null),
            },
            t('ecom.listing.agent.cancel'),
          ),
          h(
            Button,
            {
              size: 'small',
              appearance: 'primary',
              disabled: !agentInstruction.trim(),
              'data-testid': 'agent-directive-send',
              onClick: () => void sendAgentDirective(target, agentInstruction, agentTarget),
            },
            t('ecom.listing.agent.send'),
          ),
        ),
      )
    }

    if (loading && !form) {
      return h(
        'div',
        { className: 'lw-root lw-center', 'data-testid': 'listing-workbench-loading' },
        h(MetaText, null, t('ecom.listing.loading')),
      )
    }

    if (!loading && drafts.length === 0) {
      return h(
        'div',
        { className: 'lw-root', 'data-testid': 'listing-workbench-empty' },
        h(EmptyState, {
          icon: h(Icon, { name: 'file-text', size: 24 }),
          title: t('ecom.listing.empty.title'),
          description: t('ecom.listing.empty.desc'),
          actions: h(
            Button,
            { size: 'small', appearance: 'secondary', onClick: () => void refreshAll() },
            t('ecom.listing.refresh'),
          ),
        }),
      )
    }

    const totalBlockers = bundle?.quickCheck?.blockingCount ?? bundle?.complianceReport?.blockingCount ?? 0
    const statusTone = isDirty
      ? 'warn'
      : totalBlockers > 0
        ? 'bad'
        : (bundle?.complianceReport?.auditState === 'passed' || totalBlockers === 0) &&
            bundle?.draft?.auditState !== 'unchecked'
          ? 'info'
          : 'warn'
    const statusText = isDirty
      ? t('ecom.listing.status.edited')
      : totalBlockers > 0
        ? t('ecom.listing.status.blocked', { count: totalBlockers })
        : bundle?.draft?.auditState === 'passed'
          ? t('ecom.listing.status.passed')
          : t('ecom.listing.status.unchecked')

    const titleMax = rules.title?.maxChars ?? 200
    const titleChars = (form?.title ?? '').length
    const titleRatio = Math.min(100, Math.round((titleChars / titleMax) * 100))
    const searchBytes = utf8Bytes(form?.searchTerms)
    const searchMaxBytes = rules.searchTerms?.maxBytesUtf8 ?? 250
    const searchRatio = Math.min(100, Math.round((searchBytes / searchMaxBytes) * 100))

    return h(
      'div',
      {
        className: 'lw-root',
        'data-testid': 'listing-workbench-root',
        'data-locale': activeLocale,
      },
      // Top header bar
      h(
        'header',
        { className: 'lw-topbar' },
        h(
          'div',
          { className: 'lw-topbar-row' },
          h('label', { className: 'lw-sr-only', htmlFor: 'lw-draft-select' }, t('ecom.listing.draftSelect')),
          h(
            'select',
            {
              id: 'lw-draft-select',
              className: 'lw-select',
              value: selectedDraftId,
              'data-testid': 'listing-draft-select',
              onChange: (e) => {
                const nextId = e.target.value
                if (projTimerRef.current) {
                  clearTimeout(projTimerRef.current)
                  projTimerRef.current = null
                }
                selectedIdRef.current = nextId
                rememberedDraftId = nextId
                setSelectedDraftId(nextId)
                setRecentAgentDiffs({})
                void loadDraftDetail(nextId, { preserveDirty: false, userInitiated: true })
              },
            },
            ...drafts.map((d) =>
              h(
                'option',
                { key: d.draftId, value: d.draftId },
                `${d.draftId}${d.asin ? ` (${d.asin})` : ''}`,
              ),
            ),
          ),
          h(
            Tag,
            { tone: 'info', 'data-testid': 'listing-rev-badge' },
            t('ecom.listing.revBadge', { rev: serverDraft?.revision ?? 1 }),
          ),
          h(Tag, { tone: statusTone, 'data-testid': 'listing-status-pill' }, statusText),
          h(
            'button',
            {
              type: 'button',
              className: 'agh-btn agh-btn--ghost agh-btn--sm',
              title: t('ecom.listing.refresh'),
              'aria-label': t('ecom.listing.refresh'),
              'data-testid': 'listing-refresh-btn',
              onClick: () => void refreshAll({ preserveDirty: true }),
            },
            h(Icon, { name: 'refresh-cw', size: 14 }),
          ),
        ),
        h(Segmented, {
          label: t('ecom.listing.tabs.label'),
          value: activeTab,
          navigation: 'tabs',
          testId: 'listing-tabs',
          onChange: (val) => {
            rememberedTab = val
            setActiveTab(val)
          },
          options: [
            { value: 'edit', label: t('ecom.listing.tabs.edit'), testId: 'tab-edit' },
            { value: 'compliance', label: t('ecom.listing.tabs.compliance'), testId: 'tab-compliance' },
            { value: 'preview', label: t('ecom.listing.tabs.preview'), testId: 'tab-preview' },
            { value: 'images', label: t('ecom.listing.tabs.images'), testId: 'tab-images' },
            { value: 'history', label: t('ecom.listing.tabs.history'), testId: 'tab-history' },
          ],
        }),
      ),

      // Conflict / Error / Toast Banners
      conflictState
        ? h(
            Banner,
            {
              tone: 'warning',
              'data-testid': 'listing-conflict-banner',
              action: h(
                'div',
                { className: 'lw-row-gap' },
                h(
                  Button,
                  {
                    size: 'small',
                    appearance: 'secondary',
                    'data-testid': 'conflict-use-server',
                    onClick: () => {
                      setBundle(conflictState.serverBundle)
                      setForm(formFromDraft(conflictState.serverBundle.draft))
                      setConflictState(null)
                    },
                  },
                  t('ecom.listing.conflict.reload'),
                ),
                h(
                  Button,
                  {
                    size: 'small',
                    appearance: 'primary',
                    'data-testid': 'conflict-overwrite',
                    onClick: () =>
                      void applyPatchEffect(
                        dirtyPatches,
                        'Overwrite external revision with user edits',
                        conflictState.serverRev,
                      ),
                  },
                  t('ecom.listing.conflict.overwrite'),
                ),
              ),
            },
            t('ecom.listing.conflict.banner', { serverRev: conflictState.serverRev }),
          )
        : null,

      error
        ? h(
            Banner,
            {
              tone: 'error',
              'data-testid': 'listing-error-banner',
              action: h(
                Button,
                { size: 'small', appearance: 'secondary', onClick: () => void refreshAll() },
                t('ecom.listing.retry'),
              ),
            },
            error,
          )
        : null,

      agentToast
        ? h(
            Banner,
            {
              tone: 'info',
              'data-testid': 'listing-agent-toast',
              onDismiss: () => setAgentToast(''),
            },
            agentToast,
          )
        : null,

      // Main scrollable body
      h(
        'div',
        { className: 'lw-body' },
        activeTab === 'edit' && form
          ? h(
              'div',
              { className: 'lw-stack', 'data-testid': 'listing-edit-view' },
              // Metadata disclosure
              h(
                'div',
                { className: 'lw-card' },
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'lw-collapse-trigger',
                    'aria-expanded': metaOpen,
                    'data-testid': 'meta-toggle-btn',
                    onClick: () => setMetaOpen((v) => !v),
                  },
                  h(
                    'span',
                    null,
                    `${t('ecom.listing.meta.title')} · ${form.brand || '-'} · ${form.price || '-'}`,
                  ),
                  h(Icon, { name: metaOpen ? 'chevron-up' : 'chevron-down', size: 14 }),
                ),
                metaOpen
                  ? h(
                      'div',
                      { className: 'lw-meta-grid' },
                      h(
                        'label',
                        { className: 'lw-label' },
                        t('ecom.listing.meta.brand'),
                        h('input', {
                          className: 'lw-input',
                          value: form.brand,
                          'data-testid': 'input-brand',
                          onChange: (e) => setForm((f) => ({ ...f, brand: e.target.value })),
                        }),
                      ),
                      h(
                        'label',
                        { className: 'lw-label' },
                        t('ecom.listing.meta.price'),
                        h('input', {
                          className: 'lw-input',
                          value: form.price,
                          'data-testid': 'input-price',
                          onChange: (e) => setForm((f) => ({ ...f, price: e.target.value })),
                        }),
                      ),
                      h(
                        'label',
                        { className: 'lw-label lw-span-2' },
                        t('ecom.listing.meta.category'),
                        h('input', {
                          className: 'lw-input',
                          value: form.categoryBreadcrumb,
                          'data-testid': 'input-category',
                          onChange: (e) => setForm((f) => ({ ...f, categoryBreadcrumb: e.target.value })),
                        }),
                      ),
                    )
                  : null,
              ),

              // Title Card
              h(
                'section',
                { className: 'lw-card', 'data-testid': 'card-title' },
                h(
                  'div',
                  { className: 'lw-card-head' },
                  h('strong', null, t('ecom.listing.field.title')),
                  h(
                    'div',
                    { className: 'lw-row-gap' },
                    h(
                      'span',
                      {
                        className: `lw-counter ${titleChars > titleMax ? 'lw-counter--bad' : ''}`,
                        'data-testid': 'counter-title',
                      },
                      t('ecom.listing.counter.chars', { count: titleChars, max: titleMax }),
                    ),
                    h(
                      Button,
                      {
                        size: 'small',
                        appearance: 'ghost',
                        'data-testid': 'ask-agent-title',
                        onClick: () => openAgentDirective('title'),
                      },
                      h(Icon, { name: 'sparkles', size: 13 }),
                      ' ',
                      t('ecom.listing.action.askAgent'),
                    ),
                    !form.highlights && !showHighlights
                      ? h(
                          Button,
                          {
                            size: 'small',
                            appearance: 'ghost',
                            'data-testid': 'add-highlights-btn',
                            onClick: () => setShowHighlights(true),
                          },
                          t('ecom.listing.field.addHighlights'),
                        )
                      : null,
                  ),
                ),
                h('textarea', {
                  className: 'lw-textarea',
                  rows: 3,
                  value: form.title,
                  'aria-label': t('ecom.listing.field.title'),
                  'data-testid': 'input-title',
                  onChange: (e) => setForm((f) => ({ ...f, title: e.target.value })),
                }),
                // 80-char mobile fold bar
                h(
                  'div',
                  { className: 'lw-meter-wrap' },
                  h(
                    'div',
                    { className: 'lw-meter' },
                    h('div', {
                      className: `lw-meter-fill ${titleChars > titleMax ? 'is-bad' : 'is-ok'}`,
                      style: { width: `${titleRatio}%` },
                    }),
                    h('div', {
                      className: 'lw-meter-fold',
                      style: { left: `${Math.round((80 / titleMax) * 100)}%` },
                      title: t('ecom.listing.counter.mobileFold'),
                    }),
                  ),
                  h(MetaText, null, t('ecom.listing.counter.mobileFold')),
                ),
                renderRecentDiff('title'),
                renderAgentPopover('title'),
                renderFieldFindings('title'),
              ),

              // Optional Highlights Card (SOP Split Title)
              form.highlights || showHighlights
                ? h(
                    'section',
                    { className: 'lw-card', 'data-testid': 'card-highlights' },
                    h(
                      'div',
                      { className: 'lw-card-head' },
                      h('strong', null, t('ecom.listing.field.highlights')),
                      h(
                        'div',
                        { className: 'lw-row-gap' },
                        h(
                          'span',
                          {
                            className: `lw-counter ${(form.highlights ?? '').length > 125 ? 'lw-counter--warn' : ''}`,
                            'data-testid': 'counter-highlights',
                          },
                          t('ecom.listing.counter.chars', {
                            count: (form.highlights ?? '').length,
                            max: 125,
                          }),
                        ),
                        h(
                          Button,
                          {
                            size: 'small',
                            appearance: 'ghost',
                            'data-testid': 'ask-agent-highlights',
                            onClick: () => openAgentDirective('highlights'),
                          },
                          h(Icon, { name: 'sparkles', size: 13 }),
                          ' ',
                          t('ecom.listing.action.askAgent'),
                        ),
                      ),
                    ),
                    h('textarea', {
                      className: 'lw-textarea',
                      rows: 2,
                      value: form.highlights ?? '',
                      'aria-label': t('ecom.listing.field.highlights'),
                      'data-testid': 'input-highlights',
                      onChange: (e) => setForm((f) => ({ ...f, highlights: e.target.value })),
                    }),
                    renderRecentDiff('highlights'),
                    renderAgentPopover('highlights'),
                    renderFieldFindings('highlights'),
                  )
                : null,

              // Bullets Cards
              h(
                'section',
                { className: 'lw-card', 'data-testid': 'card-bullets' },
                h(
                  'div',
                  { className: 'lw-card-head' },
                  h('strong', null, t('ecom.listing.field.bullets')),
                  h(MetaText, null, `${form.bullets.length} / ${rules.bullets?.maxCount ?? 5}`),
                ),
                renderFieldFindings('bullets'),
                ...form.bullets.map((bullet, idx) => {
                  const target = `bullets[${idx}]`
                  const rec = rules.bullets?.recommendedMaxChars ?? 250
                  const maxB = rules.bullets?.maxCharsPerBullet ?? 500
                  return h(
                    'div',
                    { key: target, className: 'lw-subcard', 'data-testid': `bullet-row-${idx}` },
                    h(
                      'div',
                      { className: 'lw-card-head' },
                      h(
                        'span',
                        { className: 'lw-subtitle' },
                        t('ecom.listing.field.bulletN', { n: idx + 1 }),
                      ),
                      h(
                        'div',
                        { className: 'lw-row-gap' },
                        h(
                          'span',
                          {
                            className: `lw-counter ${bullet.length > maxB ? 'lw-counter--bad' : bullet.length > rec ? 'lw-counter--warn' : ''}`,
                            'data-testid': `counter-bullet-${idx}`,
                          },
                          t('ecom.listing.counter.bullet', { count: bullet.length, rec, max: maxB }),
                        ),
                        h(
                          'button',
                          {
                            type: 'button',
                            className: 'agh-btn agh-btn--ghost agh-btn--sm',
                            disabled: idx === 0,
                            'aria-label': t('ecom.listing.action.moveUp'),
                            onClick: () =>
                              setForm((f) => {
                                const next = [...f.bullets]
                                const tmp = next[idx - 1]
                                next[idx - 1] = next[idx]
                                next[idx] = tmp
                                return { ...f, bullets: next }
                              }),
                          },
                          h(Icon, { name: 'arrow-up', size: 13 }),
                        ),
                        h(
                          'button',
                          {
                            type: 'button',
                            className: 'agh-btn agh-btn--ghost agh-btn--sm',
                            disabled: idx === form.bullets.length - 1,
                            'aria-label': t('ecom.listing.action.moveDown'),
                            onClick: () =>
                              setForm((f) => {
                                const next = [...f.bullets]
                                const tmp = next[idx + 1]
                                next[idx + 1] = next[idx]
                                next[idx] = tmp
                                return { ...f, bullets: next }
                              }),
                          },
                          h(Icon, { name: 'arrow-down', size: 13 }),
                        ),
                        h(
                          Button,
                          {
                            size: 'small',
                            appearance: 'ghost',
                            'data-testid': `ask-agent-bullets-${idx}`,
                            onClick: () => openAgentDirective(target),
                          },
                          h(Icon, { name: 'sparkles', size: 13 }),
                          ' ',
                          t('ecom.listing.action.askAgent'),
                        ),
                      ),
                    ),
                    h('textarea', {
                      className: 'lw-textarea',
                      rows: 3,
                      value: bullet,
                      'aria-label': t('ecom.listing.field.bulletN', { n: idx + 1 }),
                      'data-testid': `input-bullet-${idx}`,
                      onChange: (e) => {
                        const val = e.target.value
                        setForm((f) => {
                          const next = [...f.bullets]
                          next[idx] = val
                          return { ...f, bullets: next }
                        })
                      },
                    }),
                    renderRecentDiff(target),
                    renderAgentPopover(target),
                    renderFieldFindings(target),
                  )
                }),
              ),

              // Description Card
              h(
                'section',
                { className: 'lw-card', 'data-testid': 'card-description' },
                h(
                  'div',
                  { className: 'lw-card-head' },
                  h('strong', null, t('ecom.listing.field.description')),
                  h(
                    'div',
                    { className: 'lw-row-gap' },
                    h(
                      'span',
                      {
                        className: `lw-counter ${form.description.length > (rules.description?.maxChars ?? 2000) ? 'lw-counter--bad' : ''}`,
                        'data-testid': 'counter-description',
                      },
                      t('ecom.listing.counter.chars', {
                        count: form.description.length,
                        max: rules.description?.maxChars ?? 2000,
                      }),
                    ),
                    h(
                      Button,
                      {
                        size: 'small',
                        appearance: 'ghost',
                        'data-testid': 'ask-agent-description',
                        onClick: () => openAgentDirective('description'),
                      },
                      h(Icon, { name: 'sparkles', size: 13 }),
                      ' ',
                      t('ecom.listing.action.askAgent'),
                    ),
                  ),
                ),
                h('textarea', {
                  className: 'lw-textarea',
                  rows: 4,
                  value: form.description,
                  'aria-label': t('ecom.listing.field.description'),
                  'data-testid': 'input-description',
                  onChange: (e) => setForm((f) => ({ ...f, description: e.target.value })),
                }),
                renderRecentDiff('description'),
                renderAgentPopover('description'),
                renderFieldFindings('description'),
              ),

              // Backend Search Terms Card (exact UTF-8 byte progress)
              h(
                'section',
                { className: 'lw-card', 'data-testid': 'card-searchTerms' },
                h(
                  'div',
                  { className: 'lw-card-head' },
                  h('strong', null, t('ecom.listing.field.searchTerms')),
                  h(
                    'div',
                    { className: 'lw-row-gap' },
                    h(
                      'span',
                      {
                        className: `lw-counter ${searchBytes > searchMaxBytes ? 'lw-counter--bad' : ''}`,
                        'data-testid': 'counter-searchTerms',
                      },
                      t('ecom.listing.counter.bytes', { bytes: searchBytes, max: searchMaxBytes }),
                    ),
                    h(
                      Button,
                      {
                        size: 'small',
                        appearance: 'ghost',
                        'data-testid': 'ask-agent-searchTerms',
                        onClick: () => openAgentDirective('searchTerms'),
                      },
                      h(Icon, { name: 'sparkles', size: 13 }),
                      ' ',
                      t('ecom.listing.action.askAgent'),
                    ),
                  ),
                ),
                h('textarea', {
                  className: 'lw-textarea',
                  rows: 3,
                  value: form.searchTerms,
                  'aria-label': t('ecom.listing.field.searchTerms'),
                  'data-testid': 'input-searchTerms',
                  onChange: (e) => setForm((f) => ({ ...f, searchTerms: e.target.value })),
                }),
                h(
                  'div',
                  { className: 'lw-meter' },
                  h('div', {
                    className: `lw-meter-fill ${searchBytes > searchMaxBytes ? 'is-bad' : 'is-ok'}`,
                    style: { width: `${searchRatio}%` },
                  }),
                ),
                renderRecentDiff('searchTerms'),
                renderAgentPopover('searchTerms'),
                renderFieldFindings('searchTerms'),
              ),

              // Technical Specs Editor
              h(
                'section',
                { className: 'lw-card', 'data-testid': 'card-specs' },
                h('div', { className: 'lw-card-head' }, h('strong', null, t('ecom.listing.field.specs'))),
                h(
                  'div',
                  { className: 'lw-specs-list' },
                  ...Object.entries(form.technicalSpecs ?? {}).map(([k, v]) =>
                    h(
                      'div',
                      { key: k, className: 'lw-spec-row' },
                      h('span', { className: 'lw-spec-key' }, k),
                      h('input', {
                        className: 'lw-input',
                        'aria-label': k,
                        value: v,
                        onChange: (e) => {
                          const nextVal = e.target.value
                          setForm((f) => ({
                            ...f,
                            technicalSpecs: { ...f.technicalSpecs, [k]: nextVal },
                          }))
                        },
                      }),
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'agh-btn agh-btn--ghost agh-btn--sm',
                          'aria-label': `${t('ecom.listing.specs.remove')} ${k}`,
                          onClick: () =>
                            setForm((f) => {
                              const next = { ...f.technicalSpecs }
                              delete next[k]
                              return { ...f, technicalSpecs: next }
                            }),
                        },
                        h(Icon, { name: 'trash-2', size: 13 }),
                      ),
                    ),
                  ),
                  h(
                    'div',
                    { className: 'lw-spec-row lw-spec-add' },
                    h('input', {
                      className: 'lw-input',
                      'aria-label': t('ecom.listing.specs.key'),
                      placeholder: t('ecom.listing.specs.key'),
                      value: newSpecKey,
                      onChange: (e) => setNewSpecKey(e.target.value),
                    }),
                    h('input', {
                      className: 'lw-input',
                      'aria-label': t('ecom.listing.specs.val'),
                      placeholder: t('ecom.listing.specs.val'),
                      value: newSpecVal,
                      onChange: (e) => setNewSpecVal(e.target.value),
                    }),
                    h(
                      Button,
                      {
                        size: 'small',
                        appearance: 'secondary',
                        disabled: !newSpecKey.trim(),
                        onClick: () => {
                          if (!newSpecKey.trim()) return
                          setForm((f) => ({
                            ...f,
                            technicalSpecs: { ...f.technicalSpecs, [newSpecKey.trim()]: newSpecVal },
                          }))
                          setNewSpecKey('')
                          setNewSpecVal('')
                        },
                      },
                      t('ecom.listing.specs.add'),
                    ),
                  ),
                ),
              ),
            )
          : null,

        // Compliance Audit View (Two-Tier Rules + Task Brief + Subjective L2)
        activeTab === 'compliance' && serverDraft
          ? (() => {
              const tierSum = bundle?.quickCheck?.tierSummary ??
                bundle?.complianceReport?.tierSummary ?? {
                  official: { blockingCount: totalBlockers, warningCount: 0 },
                  personal: { blockingCount: 0, warningCount: 0 },
                  taskBrief: { blockingCount: 0, warningCount: 0 },
                }
              const kwCov = bundle?.quickCheck?.keywordCoverage?.length
                ? bundle.quickCheck.keywordCoverage
                : (bundle?.complianceReport?.keywordCoverage ?? [])
              const briefObj = bundle?.brief ?? null
              const visibleFindings = mergedFindings.filter((f, idx) => {
                const dismissKey = `${f.ruleId ?? ''}::${f.target ?? ''}::${idx}`
                if (dismissedSoft[dismissKey]) return false
                if (complianceFilter === 'official') return (f.ruleOrigin ?? 'official') === 'official'
                if (complianceFilter === 'personal') return f.ruleOrigin === 'personal'
                if (complianceFilter === 'task_brief') return f.ruleOrigin === 'task_brief'
                if (complianceFilter === 'subjective') return f.checkLayer === 'subjective'
                return true
              })
              return h(
                'div',
                { className: 'lw-stack', 'data-testid': 'listing-compliance-tab' },
                // Summary Card
                h(
                  'section',
                  { className: 'lw-card', 'data-testid': 'compliance-summary-bar' },
                  h(
                    'div',
                    { className: 'lw-card-head' },
                    h('strong', null, t('ecom.listing.tabs.compliance')),
                    h(
                      'div',
                      { className: 'lw-row-gap lw-wrap' },
                      h(
                        Button,
                        {
                          size: 'small',
                          appearance: 'secondary',
                          loading: checkingQuick,
                          'data-testid': 'compliance-run-quick',
                          onClick: () => void runManualQuickCheck(),
                        },
                        h(Icon, { name: 'shield-check', size: 13 }),
                        ' ',
                        t('ecom.listing.compliance.runQuick'),
                      ),
                      h(
                        Button,
                        {
                          size: 'small',
                          appearance: 'primary',
                          'data-testid': 'compliance-run-subjective',
                          onClick: () => void requestSubjectiveAudit(),
                        },
                        h(Icon, { name: 'sparkles', size: 13 }),
                        ' ',
                        t('ecom.listing.compliance.runSubjective'),
                      ),
                    ),
                  ),
                  h(
                    'div',
                    { className: 'lw-tier-grid' },
                    h(
                      'div',
                      { className: 'lw-tier-box' },
                      h('span', { className: 'lw-subtitle' }, t('ecom.listing.compliance.tier1')),
                      h(
                        Tag,
                        { tone: (tierSum.official?.blockingCount ?? 0) > 0 ? 'bad' : 'info' },
                        `${tierSum.official?.blockingCount ?? 0} B · ${tierSum.official?.warningCount ?? 0} W`,
                      ),
                    ),
                    h(
                      'div',
                      { className: 'lw-tier-box' },
                      h('span', { className: 'lw-subtitle' }, t('ecom.listing.compliance.tier2')),
                      h(
                        Tag,
                        { tone: (tierSum.personal?.warningCount ?? 0) > 0 ? 'warn' : 'info' },
                        `${tierSum.personal?.blockingCount ?? 0} B · ${tierSum.personal?.warningCount ?? 0} W`,
                      ),
                    ),
                    h(
                      'div',
                      { className: 'lw-tier-box' },
                      h('span', { className: 'lw-subtitle' }, t('ecom.listing.compliance.brief')),
                      h(
                        Tag,
                        { tone: (tierSum.taskBrief?.blockingCount ?? 0) > 0 ? 'bad' : 'info' },
                        `${tierSum.taskBrief?.blockingCount ?? 0} B · ${tierSum.taskBrief?.warningCount ?? 0} W`,
                      ),
                    ),
                  ),
                  h(
                    'div',
                    { className: 'lw-filter-row', 'data-testid': 'compliance-filters' },
                    ...[
                      ['all', t('ecom.listing.compliance.filterAll')],
                      ['official', t('ecom.listing.compliance.tier1')],
                      ['personal', t('ecom.listing.compliance.tier2')],
                      ['task_brief', t('ecom.listing.compliance.brief')],
                      ['subjective', t('ecom.listing.compliance.subjective')],
                    ].map(([val, label]) =>
                      h(
                        Button,
                        {
                          key: val,
                          size: 'small',
                          appearance: complianceFilter === val ? 'primary' : 'ghost',
                          'data-testid': `compliance-filter-${val}`,
                          onClick: () => setComplianceFilter(val),
                        },
                        label,
                      ),
                    ),
                  ),
                ),

                // Collapsible Task Brief Inspector
                h(
                  'section',
                  { className: 'lw-card', 'data-testid': 'compliance-brief-inspector' },
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'lw-collapse-trigger',
                      'aria-expanded': briefOpen,
                      'data-testid': 'brief-toggle-btn',
                      onClick: () => setBriefOpen((v) => !v),
                    },
                    h('span', null, t('ecom.listing.compliance.briefTitle')),
                    h(Icon, { name: briefOpen ? 'chevron-up' : 'chevron-down', size: 14 }),
                  ),
                  briefOpen
                    ? !briefObj
                      ? h(MetaText, null, t('ecom.listing.compliance.briefEmpty'))
                      : h(
                          'div',
                          { className: 'lw-stack' },
                          kwCov.length > 0
                            ? h(
                                'div',
                                { className: 'lw-stack' },
                                h(MetaText, null, t('ecom.listing.compliance.keywords')),
                                h(
                                  'div',
                                  { className: 'lw-brief-kv' },
                                  ...kwCov.map((k, kIdx) =>
                                    h(
                                      Tag,
                                      {
                                        key: `${k.role}-${kIdx}`,
                                        tone: k.epaConflict ? 'bad' : k.embedded ? 'info' : 'warn',
                                      },
                                      `${k.embedded ? '✓' : '✗'} [${k.role}] ${k.keyword}`,
                                    ),
                                  ),
                                ),
                              )
                            : null,
                          Array.isArray(briefObj.sessionPreferences) && briefObj.sessionPreferences.length > 0
                            ? h(
                                'div',
                                { className: 'lw-stack' },
                                h(MetaText, null, t('ecom.listing.compliance.sessionPrefs')),
                                h(
                                  'div',
                                  { className: 'lw-brief-kv' },
                                  ...briefObj.sessionPreferences.map((sp, sIdx) =>
                                    h(Tag, { key: sIdx, tone: 'info' }, String(sp)),
                                  ),
                                ),
                              )
                            : null,
                        )
                    : null,
                ),

                // Findings List
                h(
                  'div',
                  { className: 'lw-stack', 'data-testid': 'compliance-findings-list' },
                  visibleFindings.length === 0
                    ? h(
                        MetaText,
                        { 'data-testid': 'compliance-empty-msg' },
                        t('ecom.listing.compliance.empty'),
                      )
                    : visibleFindings.map((f, idx) => {
                        const dismissKey = `${f.ruleId ?? ''}::${f.target ?? ''}::${idx}`
                        const isSoft = f.ruleTier === 2 && f.severity !== 'blocker'
                        return h(
                          'section',
                          {
                            key: f.id ?? dismissKey,
                            className: `lw-finding lw-finding--${f.severity === 'blocker' ? 'blocker' : 'warning'}`,
                            'data-testid': `compliance-card-${f.ruleId}`,
                          },
                          h(
                            'div',
                            { className: 'lw-finding-head' },
                            h(Tag, { tone: f.severity === 'blocker' ? 'bad' : 'warn' }, f.ruleId),
                            h(
                              Tag,
                              { tone: 'info' },
                              f.ruleOrigin === 'personal'
                                ? t('ecom.listing.compliance.tier2')
                                : f.ruleOrigin === 'task_brief'
                                  ? t('ecom.listing.compliance.brief')
                                  : t('ecom.listing.compliance.tier1'),
                            ),
                            h('code', null, f.target),
                          ),
                          h('div', { className: 'lw-finding-msg' }, f.message),
                          f.replacementGuidance
                            ? h(
                                'div',
                                { className: 'lw-guide-box' },
                                `${t('ecom.listing.compliance.g3Guide')}: ${f.replacementGuidance}`,
                              )
                            : null,
                          h(
                            'div',
                            { className: 'lw-finding-actions' },
                            h(
                              Button,
                              {
                                size: 'small',
                                appearance: 'ghost',
                                onClick: () => locateField(f.target),
                              },
                              t('ecom.listing.compliance.locate'),
                            ),
                            f.suggestedPatch
                              ? h(
                                  Button,
                                  {
                                    size: 'small',
                                    appearance: 'primary',
                                    disabled: saving,
                                    onClick: () =>
                                      void applyPatchEffect(
                                        [f.suggestedPatch],
                                        `Apply compliance fix (${f.ruleId})`,
                                      ),
                                  },
                                  t('ecom.listing.action.applyFix'),
                                )
                              : null,
                            h(
                              Button,
                              {
                                size: 'small',
                                appearance: 'secondary',
                                onClick: () => {
                                  const guide = f.replacementGuidance || f.rewriteGuidance || ''
                                  locateField(f.target)
                                  openAgentDirective(f.target, {
                                    ruleId: f.ruleId,
                                    presetInstruction: `Fix ${f.ruleId}: ${f.message}${guide ? ` (${guide})` : ''}`,
                                  })
                                },
                              },
                              t('ecom.listing.action.askAgentFix'),
                            ),
                            isSoft
                              ? h(
                                  Button,
                                  {
                                    size: 'small',
                                    appearance: 'ghost',
                                    onClick: () =>
                                      setDismissedSoft((prev) => ({ ...prev, [dismissKey]: true })),
                                  },
                                  t('ecom.listing.compliance.dismissSoft'),
                                )
                              : null,
                          ),
                        )
                      }),
                ),
              )
            })()
          : null,

        // PDP Preview View
        activeTab === 'preview' && serverDraft
          ? h(
              'div',
              { className: 'lw-stack', 'data-testid': 'listing-pdp-preview' },
              h(
                'div',
                { className: 'lw-card-head' },
                h(Segmented, {
                  label: 'Viewport',
                  value: pdpMode,
                  onChange: (v) => setPdpMode(v),
                  options: [
                    {
                      value: 'desktop',
                      label: t('ecom.listing.preview.desktop'),
                      testId: 'pdp-mode-desktop',
                    },
                    { value: 'mobile', label: t('ecom.listing.preview.mobile'), testId: 'pdp-mode-mobile' },
                  ],
                }),
              ),
              bundle?.previewHtml
                ? h(
                    'div',
                    { className: `lw-pdp-frame-wrap ${pdpMode === 'mobile' ? 'is-mobile' : ''}` },
                    h('div', {
                      className: 'lw-pdp-surface',
                      role: 'region',
                      'aria-label': `Amazon PDP Preview - ${serverDraft.draftId}`,
                      'data-testid': 'pdp-preview-iframe',
                      dangerouslySetInnerHTML: {
                        __html: extractPreviewBodyHtml(bundle.previewHtml, serverDraft.draftId, blobPreviews),
                      },
                    }),
                  )
                : h(MetaText, null, t('ecom.listing.preview.empty')),
            )
          : null,

        // Image Slots View (Thin Handoff Layer)
        activeTab === 'images' && form
          ? h(
              'div',
              { className: 'lw-stack', 'data-testid': 'listing-images-tab' },
              h(Banner, { tone: 'info' }, t('ecom.listing.images.hint')),
              l0Notice
                ? h(
                    Banner,
                    {
                      tone: 'warning',
                      'data-testid': 'handoff-l0-notice',
                    },
                    t('ecom.listing.images.l0Notice', { panelId: visualPanelId }),
                  )
                : null,
              incomingHandoff
                ? h(
                    'div',
                    { className: 'lw-card lw-incoming-handoff', 'data-testid': 'incoming-handoff-banner' },
                    h(
                      'div',
                      { className: 'lw-card-head' },
                      h(
                        'strong',
                        null,
                        t('ecom.listing.images.incomingTitle', {
                          slot: incomingHandoff.context.slotIndex + 1,
                        }),
                      ),
                      h(Tag, { tone: 'info' }, incomingHandoff.result.path),
                    ),
                    incomingBlobPreviews?.[incomingHandoff.result.path]
                      ? h('img', {
                          className: 'lw-thumb',
                          src: incomingBlobPreviews[incomingHandoff.result.path],
                          alt: incomingHandoff.result.path,
                        })
                      : null,
                    incomingCheck
                      ? incomingCheck.blockingCount === 0
                        ? h(
                            Tag,
                            { tone: 'info', 'data-testid': 'incoming-pixel-status' },
                            incomingCheck.inspectedImages?.[0]?.whiteBorderRatio != null
                              ? t('ecom.listing.images.pixelPass', {
                                  w: incomingCheck.inspectedImages[0].width,
                                  h: incomingCheck.inspectedImages[0].height,
                                  ratio: Math.round(incomingCheck.inspectedImages[0].whiteBorderRatio * 100),
                                })
                              : t('ecom.listing.images.pixelPassNoWhite', {
                                  w: incomingCheck.inspectedImages?.[0]?.width ?? 0,
                                  h: incomingCheck.inspectedImages?.[0]?.height ?? 0,
                                }),
                          )
                        : h(
                            'div',
                            { className: 'lw-stack' },
                            h(
                              Tag,
                              { tone: 'bad', 'data-testid': 'incoming-pixel-status' },
                              t('ecom.listing.images.pixelFail', { count: incomingCheck.blockingCount }),
                            ),
                            ...incomingCheck.findings.map((f, idx) =>
                              h(
                                'div',
                                { key: idx, className: 'lw-finding lw-finding--blocker' },
                                h('span', { className: 'lw-finding-msg' }, `${f.ruleId}: ${f.message}`),
                              ),
                            ),
                          )
                      : null,
                    h(
                      'div',
                      { className: 'lw-row-gap' },
                      h(
                        Button,
                        {
                          size: 'small',
                          appearance: 'ghost',
                          onClick: () => {
                            setIncomingHandoff(null)
                            setIncomingCheck(null)
                          },
                        },
                        t('ecom.listing.images.incomingDismiss'),
                      ),
                      h(
                        Button,
                        {
                          size: 'small',
                          appearance: 'primary',
                          'data-testid': 'incoming-handoff-accept',
                          onClick: async () => {
                            const idx = incomingHandoff.context.slotIndex
                            const existing = form.images[idx] ?? {
                              slot: idx + 1,
                              role: idx === 0 ? 'main' : 'secondary',
                            }
                            const nextSlot = {
                              ...existing,
                              status: incomingHandoff.result.status,
                              path: incomingHandoff.result.path,
                              ...(incomingHandoff.result.width
                                ? { width: incomingHandoff.result.width }
                                : {}),
                              ...(incomingHandoff.result.height
                                ? { height: incomingHandoff.result.height }
                                : {}),
                              ...(incomingHandoff.result.prompt
                                ? { prompt: incomingHandoff.result.prompt }
                                : {}),
                            }
                            const res = await applyPatchEffect(
                              [
                                {
                                  target: `images[${idx}]`,
                                  value: nextSlot,
                                  reason: `Bound visual workbench result ${incomingHandoff.result.path}`,
                                },
                              ],
                              `Bind image slot #${idx + 1} from Visual Workbench`,
                            )
                            if (res) {
                              setIncomingHandoff(null)
                              setIncomingCheck(null)
                            }
                          },
                        },
                        t('ecom.listing.images.incomingAccept'),
                      ),
                    ),
                  )
                : null,

              ...form.images.map((img, idx) => {
                const slotNum = img.slot ?? idx + 1
                const role = img.role ?? (slotNum === 1 ? 'main' : 'secondary')
                const isMain = role === 'main'
                const isAPlus = role === 'a_plus'
                const previewSrc = img.path ? blobPreviews?.[img.path] : null
                const target = `images[${idx}]`
                return h(
                  'section',
                  { key: slotNum, className: 'lw-card', 'data-testid': `image-slot-${idx}` },
                  h(
                    'div',
                    { className: 'lw-card-head' },
                    h(
                      'strong',
                      null,
                      isMain
                        ? t('ecom.listing.images.mainRole', { slot: slotNum })
                        : isAPlus
                          ? t('ecom.listing.images.aPlusRole', { slot: slotNum })
                          : t('ecom.listing.images.secondaryRole', { slot: slotNum }),
                    ),
                    h(Tag, { tone: img.status === 'planned' ? 'warn' : 'info' }, img.status ?? 'planned'),
                  ),
                  img.requirements ? h(MetaText, null, img.requirements) : null,
                  previewSrc
                    ? h('img', {
                        className: 'lw-thumb',
                        src: previewSrc,
                        alt: img.alt || img.path,
                        'data-testid': `image-thumb-${idx}`,
                      })
                    : null,
                  img.path ? h(MetaText, { 'data-testid': `image-path-${idx}` }, img.path) : null,
                  h(
                    'label',
                    { className: 'lw-label' },
                    t('ecom.listing.images.prompt'),
                    h('textarea', {
                      className: 'lw-textarea',
                      rows: 2,
                      value: img.prompt ?? '',
                      'data-testid': `input-image-prompt-${idx}`,
                      onChange: (e) => {
                        const val = e.target.value
                        setForm((f) => {
                          const next = f.images.map((item, j) =>
                            j === idx ? { ...item, prompt: val } : item,
                          )
                          return { ...f, images: next }
                        })
                      },
                    }),
                  ),
                  h(
                    'label',
                    { className: 'lw-label' },
                    t('ecom.listing.images.alt'),
                    h('input', {
                      className: 'lw-input',
                      value: img.alt ?? '',
                      onChange: (e) => {
                        const val = e.target.value
                        setForm((f) => {
                          const next = f.images.map((item, j) => (j === idx ? { ...item, alt: val } : item))
                          return { ...f, images: next }
                        })
                      },
                    }),
                  ),
                  h(
                    'div',
                    { className: 'lw-row-gap lw-wrap' },
                    h(
                      Button,
                      {
                        size: 'small',
                        appearance: 'primary',
                        'data-testid': `handoff-visual-${idx}`,
                        onClick: () => {
                          const payload = createImageEditHandoff({
                            draftId: serverDraft.draftId,
                            slotIndex: idx,
                            expectedRevision: serverDraft.revision,
                            imageSlot: img,
                            returnPanelId: context?.selection?.applicationPanel
                              ? 'application.listing-workbench'
                              : undefined,
                          })
                          const outcome = openVisualWorkbench(context, visualPanelId, payload, (id, sel) =>
                            workbenchNavigation.open(id, sel),
                          )
                          setL0Notice(!outcome.opened)
                        },
                      },
                      h(Icon, { name: 'external-link', size: 13 }),
                      ' ',
                      t('ecom.listing.images.editVisual'),
                    ),
                    h(
                      Button,
                      {
                        size: 'small',
                        appearance: 'secondary',
                        'data-testid': `ask-generate-image-${idx}`,
                        onClick: () =>
                          void sendAgentDirective(
                            target,
                            `Explicit user request: generate image for slot #${slotNum} (${isMain ? 'main pure #FFFFFF white background' : 'secondary'}) using image_generate with prompt: "${img.prompt ?? ''}" and bind its path to images[${idx}] via listing_apply_patch.`,
                          ),
                      },
                      t('ecom.listing.images.generateAgent'),
                    ),
                  ),
                  h(
                    'div',
                    { className: 'lw-manual-bind' },
                    h('input', {
                      className: 'lw-input',
                      'aria-label': t('ecom.listing.images.manualPath'),
                      placeholder: t('ecom.listing.images.manualPath'),
                      value: manualPaths[idx] ?? '',
                      'data-testid': `manual-bind-input-${idx}`,
                      onChange: (e) => setManualPaths((m) => ({ ...m, [idx]: e.target.value })),
                    }),
                    h(
                      Button,
                      {
                        size: 'small',
                        appearance: 'ghost',
                        disabled: !isSafeWorkspaceRelativePath(manualPaths[idx] ?? ''),
                        'data-testid': `manual-bind-btn-${idx}`,
                        onClick: async () => {
                          const p = (manualPaths[idx] ?? '').trim()
                          if (!isSafeWorkspaceRelativePath(p)) return
                          const res = await applyPatchEffect(
                            [
                              {
                                target,
                                value: { ...img, status: 'uploaded', path: p },
                                reason: `Manual L1 bind path ${p}`,
                              },
                            ],
                            `Bind workspace image to slot #${slotNum}`,
                          )
                          if (res) setManualPaths((m) => ({ ...m, [idx]: '' }))
                        },
                      },
                      t('ecom.listing.images.bindPath'),
                    ),
                  ),
                  renderFieldFindings(target),
                )
              }),
            )
          : null,

        // History & Rollback View
        activeTab === 'history' && serverDraft
          ? h(
              'div',
              { className: 'lw-stack', 'data-testid': 'listing-history-tab' },
              !serverDraft.revisionHistory || serverDraft.revisionHistory.length === 0
                ? h(MetaText, null, t('ecom.listing.history.empty'))
                : [...serverDraft.revisionHistory].reverse().map((entry) =>
                    h(
                      'section',
                      {
                        key: entry.revision,
                        className: 'lw-card',
                        'data-testid': `history-rev-${entry.revision}`,
                      },
                      h(
                        'div',
                        { className: 'lw-card-head' },
                        h(
                          'div',
                          { className: 'lw-row-gap' },
                          h('strong', null, `rev ${entry.revision}`),
                          h(
                            Tag,
                            { tone: entry.mode === 'auto_fix' ? 'warn' : 'info' },
                            t(`ecom.listing.history.mode.${entry.mode}`),
                          ),
                        ),
                        h(MetaText, null, entry.timestamp ? new Date(entry.timestamp).toLocaleString() : ''),
                      ),
                      h('p', { className: 'lw-history-summary' }, entry.summary),
                      ...(entry.changes ?? []).map((ch, cIdx) =>
                        h(
                          'div',
                          { key: `${entry.revision}-${cIdx}`, className: 'lw-history-change' },
                          h(
                            'div',
                            { className: 'lw-card-head' },
                            h('code', null, ch.target),
                            h(
                              Button,
                              {
                                size: 'small',
                                appearance: 'ghost',
                                disabled: saving,
                                'data-testid': `restore-rev-${entry.revision}-${cIdx}`,
                                onClick: () => {
                                  let restoreVal = ch.before
                                  if (
                                    ch.target === 'bullets' ||
                                    ch.target === 'images' ||
                                    ch.target === 'technicalSpecs' ||
                                    ch.target.startsWith('images[')
                                  ) {
                                    try {
                                      restoreVal = JSON.parse(ch.before)
                                    } catch {
                                      restoreVal = ch.before
                                    }
                                  }
                                  void applyPatchEffect(
                                    [
                                      {
                                        target: ch.target,
                                        value: restoreVal,
                                        reason: `Restore ${ch.target} to pre-rev-${entry.revision} value`,
                                      },
                                    ],
                                    `Restore ${ch.target} from rev ${entry.revision}`,
                                  )
                                },
                              },
                              t('ecom.listing.history.restore'),
                            ),
                          ),
                          h('div', { className: 'lw-diff-del-line' }, `- ${String(ch.before ?? '')}`),
                          h('div', { className: 'lw-diff-add-line' }, `+ ${String(ch.after ?? '')}`),
                        ),
                      ),
                    ),
                  ),
            )
          : null,
      ),

      // Sticky Bottom Save Bar when dirty
      isDirty
        ? h(
            'footer',
            { className: 'lw-savebar', 'data-testid': 'listing-save-bar' },
            h(
              Button,
              {
                size: 'small',
                appearance: 'ghost',
                disabled: saving,
                'data-testid': 'listing-discard-btn',
                onClick: () => {
                  setForm(formFromDraft(serverDraft))
                  setConflictState(null)
                },
              },
              t('ecom.listing.action.discard'),
            ),
            h(
              Button,
              {
                size: 'small',
                appearance: 'primary',
                loading: saving,
                'data-testid': 'listing-save-btn',
                onClick: () =>
                  void applyPatchEffect(
                    dirtyPatches,
                    `Manual edit (${dirtyPatches.length} field(s)) in Listing Workbench`,
                  ),
              },
              t('ecom.listing.action.save', {
                count: dirtyPatches.length,
                rev: serverDraft.revision,
                next: serverDraft.revision + 1,
              }),
            ),
          )
        : null,
    )
  }
}
