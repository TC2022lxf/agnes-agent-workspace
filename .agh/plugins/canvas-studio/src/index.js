import { createCanvasStudioPage } from './CanvasStudioPage.jsx'
import { CANVAS_LOCALE_NAMESPACE, canvasLocaleCatalog } from './i18n.js'
import { createSessionCanvasReturnAction } from './session-canvas-binding.jsx'

export function apply(ctx, config) {
  const unregLocale = ctx.locale?.register?.(CANVAS_LOCALE_NAMESPACE, canvasLocaleCatalog)

  const CanvasStudioPage = createCanvasStudioPage({
    agnes: ctx.agnes,
    profileServices: ctx.profile?.services,
    session: ctx.session,
    localeService: ctx.locale,
    publicConfig: config?.publicConfig ?? {},
  })

  const SessionCanvasReturnAction = createSessionCanvasReturnAction({
    agnes: ctx.agnes,
    session: ctx.session,
    localeService: ctx.locale,
  })

  const unregHome =
    typeof ctx.homeEntries?.register === 'function'
      ? ctx.homeEntries.register({
          id: 'canvas-studio',
          icon: 'layers',
          titleKey: 'canvas.studio.title',
          order: 40,
          placement: 'primary',
          component: CanvasStudioPage,
        })
      : undefined

  const unregHeaderAction =
    typeof ctx.slots?.register === 'function'
      ? ctx.slots.register(
          {
            name: 'conversation.session.header.actions',
            id: 'canvas-studio-open-canvas',
            priority: 20,
          },
          SessionCanvasReturnAction,
        )
      : undefined

  ctx.effect?.(() => () => {
    unregHeaderAction?.()
    unregHome?.()
    unregLocale?.()
  })
}
