export const HANDOFF_IMAGE_EDIT_SCHEMA = 'agnes.handoff.image-edit.v1'
export const HANDOFF_IMAGE_RESULT_SCHEMA = 'agnes.handoff.image-result.v1'
export const LISTING_WORKBENCH_PANEL_ID = 'ecom.listing-workbench'
export const DEFAULT_VISUAL_WORKBENCH_PANEL_ID = 'design-view'

export function isSafeWorkspaceRelativePath(rawPath) {
  if (typeof rawPath !== 'string') return false
  const trimmed = rawPath.trim()
  if (!trimmed || trimmed.length > 1024) return false
  if (trimmed.startsWith('/') || trimmed.startsWith('\\') || /^[A-Za-z]:/.test(trimmed)) return false
  if (trimmed.includes('\0') || trimmed.includes('\\')) return false
  const segments = trimmed.split('/')
  return !segments.some((seg) => seg === '' || seg === '.' || seg === '..')
}

export function createRequestId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `req-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

export function createImageEditHandoff({
  draftId,
  slotIndex,
  expectedRevision,
  imageSlot,
  returnLabel,
  returnPanelId = LISTING_WORKBENCH_PANEL_ID,
  requestId = createRequestId(),
}) {
  const role = imageSlot?.role === 'main' ? 'main' : 'secondary'
  const slotNum = Number.isInteger(imageSlot?.slot) ? imageSlot.slot : slotIndex + 1
  const path = isSafeWorkspaceRelativePath(imageSlot?.path) ? imageSlot.path.trim() : undefined
  const prompt =
    typeof imageSlot?.prompt === 'string' && imageSlot.prompt.trim() ? imageSlot.prompt.trim() : undefined

  return {
    schema: HANDOFF_IMAGE_EDIT_SCHEMA,
    requestId,
    ts: Date.now(),
    ...(path ? { savedPath: path, name: path.split('/').pop() || `slot-${slotNum}.png` } : {}),
    returnTo: {
      panelId: returnPanelId || LISTING_WORKBENCH_PANEL_ID,
      label: returnLabel || `Listing Workbench · #${slotNum}`,
      context: {
        draftId,
        slotIndex,
        expectedRevision,
      },
    },
    asset: {
      ...(path ? { path } : {}),
      ...(prompt ? { prompt } : {}),
      role,
    },
    hints: {
      minLongestSidePx: role === 'main' ? 1600 : 1000,
      ...(role === 'main'
        ? {
            aspectRatioRange: [0.8, 1.25],
            requirePureWhiteBg: true,
            notes: [
              'Pure solid white #FFFFFF background',
              'No promotional badges, text overlays, or watermarks',
              'Recommended >= 1600x1600px (1:1)',
            ],
          }
        : {
            notes: ['Recommended >= 1000px longest side, consistent product look'],
          }),
    },
  }
}

export function parseImageResultHandoff(selection) {
  if (!selection || typeof selection !== 'object' || Array.isArray(selection)) return null
  if (selection.schema !== HANDOFF_IMAGE_RESULT_SCHEMA) return null
  const result = selection.result
  const ctx = selection.context
  if (!result || typeof result !== 'object' || !ctx || typeof ctx !== 'object') return null
  if (!isSafeWorkspaceRelativePath(result.path)) return null
  const draftId = typeof ctx.draftId === 'string' && ctx.draftId.trim() ? ctx.draftId.trim() : null
  const slotIndex = Number.isInteger(ctx.slotIndex) && ctx.slotIndex >= 0 ? ctx.slotIndex : null
  if (!draftId || slotIndex === null) return null
  const status = result.status === 'uploaded' ? 'uploaded' : 'generated'
  return {
    schema: HANDOFF_IMAGE_RESULT_SCHEMA,
    requestId: typeof selection.requestId === 'string' ? selection.requestId : '',
    context: {
      draftId,
      slotIndex,
      ...(Number.isInteger(ctx.expectedRevision) ? { expectedRevision: ctx.expectedRevision } : {}),
    },
    result: {
      path: result.path.trim(),
      status,
      ...(Number.isInteger(result.width) && result.width > 0 ? { width: result.width } : {}),
      ...(Number.isInteger(result.height) && result.height > 0 ? { height: result.height } : {}),
      ...(typeof result.prompt === 'string' && result.prompt.trim() ? { prompt: result.prompt.trim() } : {}),
    },
  }
}

export function openVisualWorkbench(context, visualPanelId, payload, fallbackOpener) {
  const targetId =
    typeof visualPanelId === 'string' && visualPanelId.trim()
      ? visualPanelId.trim()
      : DEFAULT_VISUAL_WORKBENCH_PANEL_ID
  if (context && typeof context.openPanel === 'function') {
    const res = context.openPanel(targetId, payload)
    // Some hosts return void/undefined or boolean; only treat explicit `false` as missing.
    if (res === false) {
      return { opened: false, mode: 'L0', targetPanelId: targetId }
    }
    return { opened: true, mode: 'L2', targetPanelId: targetId }
  }
  if (typeof fallbackOpener === 'function') {
    const opened = Boolean(fallbackOpener(targetId, payload))
    return { opened, mode: opened ? 'L2' : 'L0', targetPanelId: targetId }
  }
  return { opened: false, mode: 'L0', targetPanelId: targetId }
}
