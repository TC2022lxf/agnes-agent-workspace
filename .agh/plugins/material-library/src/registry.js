import { remixImageToCanvas, remixVideoToAiVideo } from './adapters/remix-adapters.js'

/**
 * Extensible registry mapping material kinds (`image`, `video`, `listing`, ...)
 * to UI labels, media capabilities, and target workbench remix adapters.
 */
class MaterialKindRegistry {
  #kinds = new Map()

  register(spec) {
    if (!spec?.id) throw new Error('Material kind requires id')
    this.#kinds.set(spec.id, Object.freeze({ ...spec }))
    return () => this.#kinds.delete(spec.id)
  }

  get(id) {
    return this.#kinds.get(id)
  }

  list() {
    return [...this.#kinds.values()].sort((a, b) => (a.order ?? 99) - (b.order ?? 99))
  }
}

export const materialKindRegistry = new MaterialKindRegistry()

materialKindRegistry.register({
  id: 'image',
  order: 10,
  labelZh: '图片素材',
  labelEn: 'Images',
  badgeLabelZh: '图片',
  remixLabelZh: '画布做同款',
  remixSupported: true,
  targetWorkbenchZh: '创意画布',
  onRemix(material, options) {
    return remixImageToCanvas(material, options)
  },
})

materialKindRegistry.register({
  id: 'video',
  order: 20,
  labelZh: '视频素材',
  labelEn: 'Videos',
  badgeLabelZh: '视频',
  remixLabelZh: '视频做同款',
  remixSupported: true,
  targetWorkbenchZh: 'AI 视频',
  onRemix(material, options) {
    return remixVideoToAiVideo(material, options)
  },
})

materialKindRegistry.register({
  id: 'listing',
  order: 30,
  labelZh: 'Listing 素材',
  labelEn: 'Listings',
  badgeLabelZh: 'Listing',
  remixLabelZh: '敬请期待',
  remixSupported: false,
  deferred: true,
  deferredNoteZh: 'Listing 工作台尚未上线，当前版本已预留 materials/listings/ 规范结构与适配器接口。',
  targetWorkbenchZh: 'Listing 工作台',
  onRemix() {
    return null
  },
})

if (typeof window !== 'undefined') {
  window.__AGNES_MATERIAL_KIND_REGISTRY__ = materialKindRegistry
}
