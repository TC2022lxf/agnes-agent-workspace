import React from 'react'
import { LISTING_WORKBENCH_PANEL_ID } from './handoff.js'
import { LISTING_LOCALE_NAMESPACE, listingLocaleCatalog } from './i18n.js'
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

  const unregHome =
    typeof ctx.homeEntries?.register === 'function'
      ? ctx.homeEntries.register({
          id: 'listing-workbench',
          icon: 'file',
          titleKey: 'ecom.listing.panel.title',
          order: 35,
          placement: 'primary',
          component: ListingPanel,
        })
      : undefined

  const unregPanel = ctx.workbenchPanels?.register
    ? ctx.workbenchPanels.register({
        id: LISTING_WORKBENCH_PANEL_ID,
        order: 5,
        edge: 'right',
        titleKey: 'ecom.listing.panel.title',
        icon: 'file-text',
        count: {
          subscribe(listener) {
            countListeners.add(listener)
            return () => countListeners.delete(listener)
          },
          read() {
            return blockingCount > 0 ? blockingCount : undefined
          },
        },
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

  ctx.effect?.(() => () => {
    live = false
    unsubReady?.()
    unsubProj?.()
    unregHome?.()
    unregPanel?.()
    unregSlot?.()
    unregLocale?.()
  })
}
