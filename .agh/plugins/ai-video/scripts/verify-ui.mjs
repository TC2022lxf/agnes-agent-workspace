import { createServer } from 'node:http'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'

const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const repoRoot = resolve(pluginRoot, '..', '..', '..')
const outDir = join(pluginRoot, 'verification')
mkdirSync(outDir, { recursive: true })
function loadEsbuild() {
  const requireFromRoot = createRequire(join(repoRoot, 'package.json'))
  try {
    return requireFromRoot('esbuild')
  } catch {
    return createRequire(import.meta.url)(join(repoRoot, 'node_modules', '.pnpm', 'esbuild@0.28.2', 'node_modules', 'esbuild'))
  }
}
const esbuild = loadEsbuild()
const bundlePath = join(outDir, 'preview.js')
await esbuild.build({
  entryPoints: [join(pluginRoot, 'src', 'preview.js')],
  outfile: bundlePath,
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: ['es2022'],
  jsx: 'automatic',
  loader: { '.js': 'jsx' },
  define: { 'process.env.NODE_ENV': '"development"' },
  nodePaths: [join(repoRoot, 'node_modules', '.pnpm', 'react-dom@18.3.1_react@18.3.1', 'node_modules')],
})

const sampleCandidates = [
  join(repoRoot, '.agnes-tmp', 'video-acceptance', 'aplus-5s.mp4'),
  join(pluginRoot, 'verification', 'sample.mp4'),
]
const sample = sampleCandidates.find((path) => existsSync(path))
const bundle = readFileSync(bundlePath)

const server = createServer((req, res) => {
  const url = new URL(req.url || '/', 'http://127.0.0.1')
  if (url.pathname === '/preview.js') {
    res.setHeader('content-type', 'text/javascript')
    res.end(bundle)
    return
  }
  if (url.pathname === '/sample.mp4' && sample) {
    res.setHeader('content-type', 'video/mp4')
    res.end(readFileSync(sample))
    return
  }
  if (url.pathname === '/styles.css') {
    res.setHeader('content-type', 'text/css')
    res.end(readFileSync(join(pluginRoot, 'src', 'styles.css')))
    return
  }
  const shot = url.searchParams.get('shot') || 'guide'
  res.setHeader('content-type', 'text/html; charset=utf-8')
  res.end(`<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/styles.css"></head><body style="margin:0"><script>window.__AV_VIDEO__=${sample ? "'/sample.mp4'" : "''"}</script><div id="root"></div><script src="/preview.js?shot=${shot}"></script></body></html>`)
})

await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen))
const port = server.address().port
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.AGH_CHROMIUM_PATH || join(process.env.LOCALAPPDATA || '', 'ms-playwright', 'chromium-1255', 'chrome-win64', 'chrome.exe'),
})
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
const shots = [
  ['guide', '01-before-guide.png', 'av-guide'],
  ['library', '02-after-library.png', 'av-library'],
  ['detail', '03-asset-detail.png', 'av-detail'],
]
try {
  await page.goto(`http://127.0.0.1:${port}/?shot=guide`, { waitUntil: 'networkidle' })
  await page.getByTestId('av-mode-frames').click()
  await page.getByTestId('av-frames').waitFor()
  await page.getByRole('button', { name: '添加首帧' }).waitFor()
  await page.getByTestId('av-mode-reference').click()
  await page.getByTestId('av-recreate').click()
  await page.waitForFunction(() => document.querySelector('[data-testid="av-prompt"]').value.includes('霓虹'))
  await page.getByRole('button', { name: '更多参数' }).click()
  await page.getByTestId('av-advanced').waitFor()
  await page.getByTestId('av-last-frame').waitFor()
  const resolutions = await page.getByTestId('av-resolution').innerText()
  for (const label of ['480p', '720p', '1080p', '4k']) {
    if (!resolutions.includes(label)) throw new Error(`missing resolution ${label}`)
  }
  for (const [shot, file, testId] of shots) {
    await page.goto(`http://127.0.0.1:${port}/?shot=${shot}`, { waitUntil: 'networkidle' })
    await page.getByTestId(testId).waitFor()
    if (shot === 'detail') {
      await page.getByTestId('av-version-history').waitFor()
      await page.getByRole('button', { name: '用作首帧' }).waitFor()
      await page.getByRole('button', { name: '从尾帧继续' }).waitFor()
    }
    await page.screenshot({ path: join(outDir, file) })
    console.log(file)
  }
} finally {
  await browser.close()
  server.close()
}
