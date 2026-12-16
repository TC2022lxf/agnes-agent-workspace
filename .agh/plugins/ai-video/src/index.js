import { createAiVideoPage } from './AiVideoPage.jsx'

export function apply(ctx) {
  const unregLocale = ctx.locale?.register?.('ai-video', {
    en: { 'ai.video.title': 'AI Video' },
    'zh-CN': { 'ai.video.title': 'AI视频' },
  })
  const Page = createAiVideoPage({
    agnes: ctx.agnes,
    profileServices: ctx.profile?.services,
  })
  const unregHome = ctx.homeEntries?.register?.({
    id: 'ai-video',
    icon: 'video',
    titleKey: 'ai.video.title',
    order: 45,
    placement: 'primary',
    component: Page,
  })
  ctx.effect?.(() => () => {
    unregHome?.()
    unregLocale?.()
  })
}
