import { readFileSync } from 'node:fs'
import { copyFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { Page, TestInfo } from '@playwright/test'
import { expect, test } from './fixtures.js'
import { accessible, screen, settled } from './quality.js'
import { command, complete } from './sdk.js'
import { pluginTab, preferences } from './ui.js'

async function saveShot(page: Page, info: TestInfo, name: string, fullShell = true) {
  if (process.env.AGH_WEB_BEHAVIOUR_ONLY === '1') return
  const target = info.outputPath(`${name}.png`)
  if (fullShell) await screen(page, info, name)
  else await page.screenshot({ path: target, animations: 'disabled' })
  const folder = process.env.AGH_WORKBENCH_REPORT
  if (folder) {
    await mkdir(folder, { recursive: true })
    await copyFile(target, join(folder, `${name}.png`))
  }
}

test('image-generation plugin installs, renders plugins/config page, and passes accessibility', async ({
  page,
  runtime,
}, info) => {
  test.setTimeout(150_000)
  const client = await runtime.connect()
  const source = {
    type: 'file' as const,
    ref: `file:${join(process.cwd(), 'examples/packages/image-generation').replaceAll('\\', '/')}`,
  }
  const { preview } = await complete(
    client,
    await client.packages.inspect({ ...(await command(client)), source }),
    60_000,
  )
  if (!preview?.capabilityHash) throw new Error('Inspection must return integrity and capabilities')
  expect(preview.blockers).toEqual([])
  await complete(
    client,
    await client.packages.install({
      ...(await command(client)),
      source,
      expectedIntegrity: preview.integrity,
    }),
    60_000,
  )
  await complete(
    client,
    await client.packages.trust({
      ...(await command(client)),
      id: preview.id,
      expectedIntegrity: preview.integrity,
      capabilityHash: preview.capabilityHash,
    }),
    60_000,
  )
  await complete(client, await client.packages.enable({ ...(await command(client)), id: preview.id }), 60_000)

  await preferences(page, 'zh-CN', 'light')
  await page.goto(`${runtime.url}/?page=plugins`)
  const row = page.locator('.plugin-row[data-plugin-id="@agnes-examples/image-generation"]')
  await expect(row).toBeVisible({ timeout: 30_000 })
  await row.click()

  const detail = page.locator('#plugin-detail')
  await expect(detail).toBeVisible()
  await settled(page)
  await saveShot(page, info, 'image-generation-details-light')

  await pluginTab(page, 'config').click()
  await expect(detail.getByTestId('plugin-config-save')).toBeAttached()
  await settled(page)
  await accessible(page, info, 'image-generation-plugin-config')
  await saveShot(page, info, 'image-generation-config-light')

  await page.evaluate(() => {
    localStorage.setItem('agnes-theme', 'dark')
    document.documentElement.dataset.theme = 'dark'
  })
  await page.reload()
  const darkRow = page.locator('.plugin-row[data-plugin-id="@agnes-examples/image-generation"]')
  await expect(darkRow).toBeVisible({ timeout: 30_000 })
  await darkRow.click()
  await pluginTab(page, 'config').click()
  await settled(page)
  await saveShot(page, info, 'image-generation-config-dark')
})

test('image-generation toolview card layout fits desktop and narrow viewports without overflow', async ({
  page,
}, info) => {
  const tokensCss = readFileSync(
    new URL('../../packages/web/public/styles/01-tokens.css', import.meta.url),
    'utf8',
  )
  const streamCss = readFileSync(
    new URL('../../packages/web/public/styles/27-conversation-stream.css', import.meta.url),
    'utf8',
  )
  const css = readFileSync(
    new URL('../../examples/packages/image-generation/extensions/main/client/index.css', import.meta.url),
    'utf8',
  )
  const previewSvg = (bg: string, accent: string, title: string, w: number, h: number) =>
    `data:image/svg+xml;utf8,${encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="${w}" height="${h}" fill="${bg}"/><circle cx="${Math.round(w * 0.5)}" cy="${Math.round(h * 0.45)}" r="${Math.round(Math.min(w, h) * 0.22)}" fill="${accent}" opacity="0.88"/><text x="50%" y="82%" text-anchor="middle" fill="#ffffff" font-family="sans-serif" font-size="22">${title}</text></svg>`,
    )}`
  const heroSingleImg = previewSvg('#1f2430', '#4f5bd5', 'Dark Industrial Mug', 400, 300)
  const heroBatchImg1 = previewSvg('#2c3e50', '#5cc28a', 'Studio Front 1:1', 320, 320)
  const heroBatchImg2 = previewSvg('#3a2e18', '#e0a84a', 'Cafe Scene 1:1', 320, 320)

  const buildHtml = (theme: 'light' | 'dark') => `<!doctype html>
    <html lang="zh-CN"${theme === 'dark' ? ' class="dark"' : ''}>
      <head>
        <meta charset="utf-8" />
        <title>Image generation gallery layout</title>
        <style>${tokensCss}\n${streamCss}\n${css}</style>
      </head>
      <body style="margin:0;background:var(--agnes-bg-page);color:var(--agnes-text-primary);font-family:system-ui,sans-serif;">
        <main style="padding:16px;max-width:860px;margin:0 auto;">
          <div class="turn-node-flow">
            <div class="turn-process-body turn-narration" data-node-id="n1">
              <div class="assistant"><div class="node-body"><p>第一步：已完成产品分析，先为你生成极简主图。</p></div></div>
            </div>
            <div class="turn-attention" data-node-id="img-single">
              <section class="agnes-imggen-view" data-testid="imggen-inline-gallery" data-imggen-status="completed" data-imggen-mode="text-to-image" data-imggen-response-mode="image_only" data-imggen-minimal="true" aria-label="生成图片画廊">
                <div class="agnes-imggen-grid agnes-imggen-grid--single">
                  <figure class="agnes-imggen-card agnes-imggen-card--hero" data-testid="imggen-tile" data-imggen-file="hero-single.png">
                    <div class="agnes-imggen-media">
                      <button type="button" class="agnes-imggen-thumb-btn" aria-label="放大: hero-single.png">
                        <img class="agnes-imggen-img" src="${heroSingleImg}" alt="Dark industrial coffee mug" />
                      </button>
                      <div class="agnes-imggen-overlay-actions">
                        <button type="button" class="agnes-imggen-btn agnes-imggen-overlay-btn" aria-label="下载 hero-single.png">下载</button>
                        <button type="button" class="agnes-imggen-btn agnes-imggen-overlay-btn" aria-label="编辑 hero-single.png">编辑</button>
                        <button type="button" class="agnes-imggen-btn agnes-imggen-overlay-btn" aria-label="查看 hero-single.png">查看</button>
                      </div>
                    </div>
                  </figure>
                </div>
              </section>
            </div>
            <div class="turn-process-body turn-narration" data-node-id="n2">
              <div class="assistant"><div class="node-body"><p>第二步：接下来基于主图批量生成两个场景变体。</p></div></div>
            </div>
            <div class="turn-attention" data-node-id="img-batch">
              <section class="agnes-imggen-view" data-testid="imggen-inline-gallery" data-imggen-status="completed" data-imggen-mode="batch" data-imggen-response-mode="with_text" data-imggen-minimal="true" aria-label="生成图片画廊">
                <div class="agnes-imggen-grid">
                  <figure class="agnes-imggen-card agnes-imggen-card--hero" data-testid="imggen-tile" data-imggen-file="hero-1.png">
                    <div class="agnes-imggen-media">
                      <button type="button" class="agnes-imggen-thumb-btn" aria-label="放大: hero-1.png">
                        <img class="agnes-imggen-img" src="${heroBatchImg1}" alt="hero-1" />
                      </button>
                      <div class="agnes-imggen-overlay-actions">
                        <button type="button" class="agnes-imggen-btn agnes-imggen-overlay-btn" aria-label="下载 hero-1.png">下载</button>
                        <button type="button" class="agnes-imggen-btn agnes-imggen-overlay-btn" aria-label="编辑 hero-1.png">编辑</button>
                        <button type="button" class="agnes-imggen-btn agnes-imggen-overlay-btn" aria-label="查看 hero-1.png">查看</button>
                      </div>
                    </div>
                  </figure>
                  <figure class="agnes-imggen-card agnes-imggen-card--hero" data-testid="imggen-tile" data-imggen-file="hero-2.png">
                    <div class="agnes-imggen-media">
                      <button type="button" class="agnes-imggen-thumb-btn" aria-label="放大: hero-2.png">
                        <img class="agnes-imggen-img" src="${heroBatchImg2}" alt="hero-2" />
                      </button>
                      <div class="agnes-imggen-overlay-actions">
                        <button type="button" class="agnes-imggen-btn agnes-imggen-overlay-btn" aria-label="下载 hero-2.png">下载</button>
                        <button type="button" class="agnes-imggen-btn agnes-imggen-overlay-btn" aria-label="编辑 hero-2.png">编辑</button>
                        <button type="button" class="agnes-imggen-btn agnes-imggen-overlay-btn" aria-label="查看 hero-2.png">查看</button>
                      </div>
                    </div>
                  </figure>
                </div>
              </section>
            </div>
            <div class="turn-final" data-node-id="final">
              <div class="assistant"><div class="node-body"><p>总结：以上两轮已按时间顺序呈现，右侧交付物栏可集中下载。</p></div></div>
            </div>
          </div>
        </main>
      </body>
    </html>`

  for (const [label, width, height, theme] of [
    ['desktop-light', 1280, 900, 'light'],
    ['desktop-dark', 1280, 900, 'dark'],
    ['narrow-light', 390, 812, 'light'],
  ] as const) {
    await page.setViewportSize({ width, height })
    await page.setContent(buildHtml(theme))
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    expect(overflow, `${label} viewport must not overflow horizontally`).toBeLessThanOrEqual(0)
    await expect(page.getByTestId('imggen-inline-gallery')).toHaveCount(2)
    await expect(page.getByTestId('imggen-tile')).toHaveCount(3)
    const order = await page.evaluate(() =>
      Array.from(document.querySelectorAll('.turn-node-flow > [data-node-id]')).map((el) =>
        el.getAttribute('data-node-id'),
      ),
    )
    expect(order).toEqual(['n1', 'img-single', 'n2', 'img-batch', 'final'])
    await accessible(page, info, `image-generation-toolview-${label}`)
    await saveShot(page, info, `image-generation-toolview-${label}`, false)
  }
})
