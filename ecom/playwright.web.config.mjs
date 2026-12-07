import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, defineConfig } from '@playwright/test'
import { checkToolchain } from '../tools/toolchain/check.mjs'

checkToolchain()

function findPlaywrightCacheChrome() {
  const localAppData = process.env.LOCALAPPDATA
  if (!localAppData) return null
  const msRoot = join(localAppData, 'ms-playwright')
  if (!existsSync(msRoot)) return null
  try {
    for (const name of readdirSync(msRoot)) {
      if (!name.startsWith('chromium')) continue
      for (const rel of ['chrome-win64/chrome.exe', 'chrome-win/chrome.exe']) {
        const candidate = join(msRoot, name, rel)
        if (existsSync(candidate)) return candidate
      }
    }
  } catch {
    return null
  }
  return null
}

function resolveBrowserExecutable() {
  const candidates = [
    process.env.AGH_CHROMIUM_PATH,
    chromium.executablePath(),
    process.env.LOCALAPPDATA
      ? join(process.env.LOCALAPPDATA, 'Agnes/browser/1243-win32-x64/chrome-win64/chrome.exe')
      : null,
    findPlaywrightCacheChrome(),
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  ].filter(Boolean)
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  return undefined
}

const executablePath = resolveBrowserExecutable()

export default defineConfig({
  testDir: './tests',
  testMatch: ['web-conversation.e2e.spec.ts'],
  workers: 1,
  forbidOnly: true,
  retries: 0,
  timeout: 240_000,
  outputDir: '../.agnes-tmp/ecom-web-e2e',
  reporter: 'list',
  use: {
    browserName: 'chromium',
    headless: true,
    viewport: { width: 1440, height: 900 },
    serviceWorkers: 'allow',
    trace: 'retain-on-failure',
    ...(executablePath ? { launchOptions: { executablePath } } : {}),
  },
})
