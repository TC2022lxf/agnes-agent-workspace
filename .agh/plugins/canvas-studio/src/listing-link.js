import { workbenchNavigation } from '@agnes/web-client'

const DRAFT_RE = /ecom\/drafts\/([A-Za-z0-9][A-Za-z0-9._-]{0,63})(?:\/|$)/

export function listingDraftIdFromPath(path) {
  const match = String(path || '').replace(/\\/g, '/').match(DRAFT_RE)
  return match?.[1] || ''
}

export function openListingView(path) {
  const draftId = listingDraftIdFromPath(path)
  if (!draftId) return false
  try {
    sessionStorage.setItem('listing:pending-draft', draftId)
  } catch {
    /* the product view also listens for the event */
  }
  window.dispatchEvent(new CustomEvent('listing:open-draft', { detail: { draftId } }))
  return workbenchNavigation.open('application.product-view', { draftId, ts: Date.now() })
}
