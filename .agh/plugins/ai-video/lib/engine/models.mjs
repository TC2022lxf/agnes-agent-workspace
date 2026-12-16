/** Seedance models on the configured DMXAPI relay. Constraints follow the public model docs. */
export const VIDEO_MODELS = Object.freeze([
  Object.freeze({
    id: 'doubao-seedance-2-5-260628',
    label: 'Seedance 2.5',
    queryModel: 'seedance-2-5-get',
    transport: 'responses',
    duration: Object.freeze({ min: 4, max: 30, default: 5, allowAuto: true }),
    resolutions: Object.freeze(['480p', '720p', '1080p', '4k']),
    defaultResolution: '720p',
    ratios: Object.freeze(['adaptive', '16:9', '4:3', '1:1', '3:4', '9:16', '21:9']),
    defaultRatio: '16:9',
    frameRatio: 'adaptive',
    audio: true,
    defaultAudio: true,
    formats: Object.freeze(['mp4', 'mov']),
    defaultFormat: 'mp4',
    modes: Object.freeze(['text', 'reference', 'frames']),
    endFrame: true,
    maxReferenceImages: 4,
  }),
  Object.freeze({
    id: 'doubao-seedance-2-0-260128',
    label: 'Seedance 2.0',
    queryModel: 'seedance-2-0-get',
    transport: 'responses',
    duration: Object.freeze({ min: 4, max: 15, default: 5, allowAuto: true }),
    resolutions: Object.freeze(['480p', '720p', '1080p', '4k']),
    defaultResolution: '720p',
    ratios: Object.freeze(['adaptive', '16:9', '4:3', '1:1', '3:4', '9:16', '21:9']),
    defaultRatio: '16:9',
    frameRatio: null,
    audio: true,
    defaultAudio: true,
    formats: Object.freeze(['mp4', 'mov']),
    defaultFormat: 'mp4',
    modes: Object.freeze(['text', 'reference', 'frames']),
    endFrame: true,
    maxReferenceImages: 4,
  }),
  Object.freeze({
    id: 'doubao-seedance-2-0-fast-260128',
    label: 'Seedance 2.0 Fast',
    queryModel: 'seedance-2-0-fast-get',
    transport: 'responses',
    duration: Object.freeze({ min: 4, max: 15, default: 5, allowAuto: true }),
    resolutions: Object.freeze(['480p', '720p']),
    defaultResolution: '720p',
    ratios: Object.freeze(['adaptive', '16:9', '4:3', '1:1', '3:4', '9:16', '21:9']),
    defaultRatio: '16:9',
    frameRatio: null,
    audio: true,
    defaultAudio: true,
    formats: Object.freeze(['mp4']),
    defaultFormat: 'mp4',
    modes: Object.freeze(['text', 'reference', 'frames']),
    endFrame: true,
    maxReferenceImages: 4,
  }),
  Object.freeze({
    id: 'doubao-seedance-2-5-flash-261115',
    label: 'Seedance 2.5 Flash',
    queryModel: null,
    transport: 'ark',
    duration: Object.freeze({ min: 4, max: 30, default: 5, allowAuto: true }),
    resolutions: Object.freeze(['480p', '720p']),
    defaultResolution: '720p',
    ratios: Object.freeze(['adaptive', '16:9', '4:3', '1:1', '3:4', '9:16', '21:9']),
    defaultRatio: '16:9',
    frameRatio: 'adaptive',
    audio: true,
    defaultAudio: true,
    formats: Object.freeze(['mp4', 'mov']),
    defaultFormat: 'mp4',
    modes: Object.freeze(['text', 'reference', 'frames']),
    endFrame: true,
    maxReferenceImages: 4,
  }),
])

export const DEFAULT_VIDEO_MODEL = VIDEO_MODELS[0].id

export function listVideoModels() {
  return VIDEO_MODELS.map((model) => ({
    id: model.id,
    label: model.label,
    transport: model.transport,
    duration: model.duration,
    resolutions: model.resolutions,
    defaultResolution: model.defaultResolution,
    ratios: model.ratios,
    defaultRatio: model.defaultRatio,
    frameRatio: model.frameRatio,
    audio: model.audio,
    defaultAudio: model.defaultAudio,
    formats: model.formats,
    defaultFormat: model.defaultFormat,
    modes: model.modes,
    endFrame: model.endFrame,
    maxReferenceImages: model.maxReferenceImages,
  }))
}

export function findVideoModel(id) {
  const found = VIDEO_MODELS.find((model) => model.id === id)
  if (!found) {
    throw new Error(`Unknown video model "${id}". Choose one of: ${VIDEO_MODELS.map((model) => model.id).join(', ')}`)
  }
  return found
}
