import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { generateImagesForPrompt } from '../../../../examples/packages/image-generation/lib/wire.mjs'
import { resolveVideoGenerationRuntime } from '../lib/config.mjs'
import { generateVideo, isMp4Bytes, sniffImageMime } from '../lib/wire.mjs'

const outDir = join(process.cwd(), '.agnes-tmp', 'video-acceptance')
const imagePrompt =
  'Amazon A+ lifestyle module, 16:9. A matte sage-green stainless steel water bottle with a cream lid stands on a sunlit oak table beside a small green plant. Soft morning light, photorealistic product photography, no text, no logo, no watermark.'
const videoPrompt =
  'The sage-green water bottle stays the hero on the oak table. A gentle breeze moves the plant leaves, morning light slowly shifts across the bottle, and the camera eases in. Natural motion, no text, no logo.'

const runtime = await resolveVideoGenerationRuntime()
console.log(`relay=${runtime.accountLabel ?? runtime.source} model=agnes-video-2.5 seconds=5`)
await mkdir(outDir, { recursive: true })
const imagePath = join(outDir, 'aplus.png')
let still
try {
  const bytes = await readFile(imagePath)
  still = { bytes, mimeType: sniffImageMime(bytes, imagePath) }
  console.log(`reused image bytes=${bytes.byteLength} mime=${still.mimeType}`)
} catch {
  const image = await generateImagesForPrompt({
    baseUrl: runtime.baseUrl,
    apiKey: runtime.apiKey,
    model: 'gemini-nano-banana-2.1',
    prompt: imagePrompt,
    count: 1,
    aspectRatio: '16:9',
  })
  still = image.images[0]
  if (!still?.bytes?.byteLength) throw new Error('Image generation returned no bytes')
  await writeFile(imagePath, still.bytes)
  console.log(`image bytes=${still.bytes.byteLength} mime=${still.mimeType} path=${imagePath}`)
}
if (!still?.mimeType) throw new Error('Saved A+ image is not PNG, JPEG, or WebP')

const video = await generateVideo({
  baseUrl: runtime.baseUrl,
  apiKey: runtime.apiKey,
  model: 'agnes-video-2.5',
  prompt: videoPrompt,
  mode: 'keyframe',
  seconds: 5,
  size: '720P',
  aspectRatio: '16:9',
  image: { bytes: still.bytes, mimeType: still.mimeType },
  pollIntervalMs: 5000,
  timeoutMs: 600_000,
  onProgress: (status, progress) => {
    console.log(`video status=${status}${typeof progress === 'number' ? ` progress=${progress}` : ''}`)
  },
})
if (!isMp4Bytes(video.bytes)) throw new Error('Result is not an MP4')
const videoPath = join(outDir, 'aplus-5s.mp4')
await writeFile(videoPath, video.bytes)
const page = `<!doctype html><meta charset="utf-8"><title>A+ 5s</title>
<body style="margin:0;background:#111;color:#fff;font-family:sans-serif">
<video src="./aplus-5s.mp4" controls autoplay playsinline style="width:100vw;height:100vh;background:#000"></video>
</body>`
await writeFile(join(outDir, 'play.html'), page)
console.log(
  JSON.stringify({
    mode: video.mode,
    taskId: video.taskId,
    seconds: video.seconds,
    bytes: video.bytes.byteLength,
    videoPath,
    imagePath,
  }),
)
