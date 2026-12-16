import { createRoot } from 'react-dom/client'
import { createAiVideoPage } from './AiVideoPage.jsx'
import { listVideoModels } from '../../video-generation/lib/models.mjs'

const shot = new URLSearchParams(location.search).get('shot') || 'guide'
const models = listVideoModels()
const poster = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="960" height="540"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#f0b429"/><stop offset=".45" stop-color="#d4542c"/><stop offset="1" stop-color="#3d6b4f"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#g)"/><circle cx="620" cy="250" r="70" fill="#f6e7cf"/><path d="M180 360c80-90 180-40 260 10 70 40 140-20 220-30" fill="none" stroke="#fff" stroke-width="8"/></svg>')}`
const version = {
  id: 'ver-2',
  createdAt: new Date().toISOString(),
  status: 'succeeded',
  prompt: '一只小狐狸跃过铺满红叶的浅溪，镜头轻轻前推，水声和风声同步。',
  model: models[0].id,
  modelLabel: models[0].label,
  mode: 'reference',
  duration: 5,
  resolution: '480p',
  ratio: '16:9',
  generateAudio: true,
  outputFormat: 'mp4',
  watermark: false,
  bytes: 1195375,
  path: null,
  previewUrl: window.__AV_VIDEO__ || poster,
  posterUrl: poster,
  references: [{ name: '红叶', role: 'reference', path: '.agh/ai-video/uploads/leaf.jpg' }],
}
const previous = { ...version, id: 'ver-1', createdAt: new Date(Date.now() - 3600_000).toISOString(), resolution: '720p', prompt: '狐狸站在溪边。' }
const asset = {
  id: 'asset-fox',
  name: '溪边的狐狸',
  createdAt: version.createdAt,
  favorite: false,
  trashed: false,
  currentVersionId: 'ver-2',
  versions: [previous, version],
}
const base = {
  project: { id: 'default', name: '未命名项目' },
  draft: {
    prompt: '镜头环绕角色，夜雨停在城市上空。',
    mode: 'reference',
    model: models[0].id,
    duration: 5,
    resolution: '480p',
    ratio: '16:9',
    generateAudio: true,
    outputFormat: 'mp4',
    watermark: false,
    returnLastFrame: true,
    seed: '',
    count: 1,
    references: [{ name: '城市夜景', role: 'reference', path: 'generated-images/city.png', previewUrl: poster }],
  },
  assets: shot === 'guide' ? [] : [asset],
  models,
  focus: shot === 'detail' ? { assetId: asset.id, versionId: asset.currentVersionId } : null,
}

const profileServices = {
  async query() {
    return structuredClone(base)
  },
  async effect(_name, input) {
    if (input?.draft) base.draft = { ...base.draft, ...input.draft }
    if (input?.projectName) base.project.name = input.projectName
    return structuredClone(base)
  },
}

const Page = createAiVideoPage({ profileServices })
createRoot(document.getElementById('root')).render(<Page />)
