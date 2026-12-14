import React from 'react'
import { LISTING_LOCALE_NAMESPACE, listingLocaleCatalog } from './i18n.js'
import { registerListingTurnCard } from './listing-card.js'
import { createListingPanel } from './panel.js'

export function apply(ctx, config) {
  const unregLocale = ctx.locale?.register?.(LISTING_LOCALE_NAMESPACE, listingLocaleCatalog)
  const ListingPanel = createListingPanel({
    agnes: ctx.agnes,
    profileServices: ctx.profile?.services,
    session: ctx.session,
    localeService: ctx.locale,
    publicConfig: config?.publicConfig ?? {},
  })

  let visible = false
  let blockingCount = 0
  const countListeners = new Set()
  const notifyCount = () => {
    for (const fn of countListeners) fn()
  }

  let live = true
  const refreshVisibility = () => {
    const snap = ctx.session?.readiness?.getSnapshot?.()
    if (snap?.status !== 'ready') {
      visible = false
      blockingCount = 0
      notifyCount()
      return
    }
    const callList = () =>
      ctx.agnes.services.call('listing.draft.list', {}).catch((err) => {
        if (ctx.profile?.services?.query) {
          return ctx.profile.services.query('listing.draft.list', {})
        }
        throw err
      })
    void callList()
      .then((res) => {
        const cur = ctx.session?.readiness?.getSnapshot?.()
        if (
          !live ||
          cur?.status !== 'ready' ||
          cur?.epoch !== snap.epoch ||
          cur?.sessionId !== snap.sessionId
        )
          return
        const drafts = Array.isArray(res?.drafts) ? res.drafts : []
        visible = drafts.length > 0
        blockingCount = drafts.reduce((sum, d) => sum + (Number(d.blockingCount) || 0), 0)
        notifyCount()
      })
      .catch(() => {
        if (!live) return
        visible = false
        notifyCount()
      })
  }

  const unsubReady = ctx.session?.readiness?.subscribe?.(refreshVisibility)
  const unsubProj = ctx.session?.projection?.subscribe?.(refreshVisibility)
  refreshVisibility()

  const unregHome = ctx.homeEntries?.register
    ? ctx.homeEntries.register({
        id: 'product-view',
        icon: 'file-text',
        titleKey: 'ecom.listing.panel.title',
        order: 66,
        placement: 'secondary',
        component: ListingPanel,
      })
    : undefined

  // Compatibility fallback for older hosts that only mount workbench.panel slot
  const unregSlot =
    !ctx.workbenchPanels && ctx.slots
      ? ctx.slots.register('workbench.panel', function LegacyListingSlot(props) {
          return React.createElement(ListingPanel, props)
        })
      : undefined

  const unregCard = registerListingTurnCard(ctx)

  ctx.effect?.(() => () => {
    live = false
    unsubReady?.()
    unsubProj?.()
    unregHome?.()
    unregSlot?.()
    unregLocale?.()
    unregCard?.()
  })
}
