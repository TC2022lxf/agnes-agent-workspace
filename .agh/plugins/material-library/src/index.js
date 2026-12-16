import { createMaterialLibraryPage } from './MaterialLibraryPage.jsx'

export function apply(ctx) {
  const unregLocale = ctx.locale?.register?.('material-library', {
    en: { 'material.library.title': 'Material Library' },
    'zh-CN': { 'material.library.title': '素材库' },
  })
  const Page = createMaterialLibraryPage({
    agnes: ctx.agnes,
    profileServices: ctx.profile?.services,
  })
  const unregHome = ctx.homeEntries?.register?.({
    id: 'material-library',
    icon: 'sparkles',
    titleKey: 'material.library.title',
    order: 35,
    placement: 'primary',
    component: Page,
  })
  ctx.effect?.(() => () => {
    unregHome?.()
    unregLocale?.()
  })
}
