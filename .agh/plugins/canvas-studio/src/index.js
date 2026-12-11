import { createCanvasStudioPage } from './CanvasStudioPage.jsx'
import { CANVAS_LOCALE_NAMESPACE, canvasLocaleCatalog } from './i18n.js'

export function apply(ctx, config) {
  const unregLocale = ctx.locale?.register?.(CANVAS_LOCALE_NAMESPACE, canvasLocaleCatalog)

  const CanvasStudioPage = createCanvasStudioPage({
    agnes: ctx.agnes,
    profileServices: ctx.profile?.services,
    session: ctx.session,
    localeService: ctx.locale,
    publicConfig: config?.publicConfig ?? {},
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

  ctx.effect?.(() => () => {
    unregHome?.()
    unregLocale?.()
  })
}
