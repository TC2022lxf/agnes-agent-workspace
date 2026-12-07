import { spawn } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkToolchain, pnpmInvocation } from '../toolchain/check.mjs'

const require = createRequire(import.meta.url)

const here = fileURLToPath(new URL('.', import.meta.url))
const repoRoot = resolve(here, '../..')
const mapPath = join(here, 'feature-map.json')

function loadFeatureMap() {
  return JSON.parse(readFileSync(mapPath, 'utf8'))
}

function parseArgs(argv) {
  const opts = {
    list: false,
    find: '',
    feature: '',
    full: false,
    rebuild: false,
    dryRun: false,
    reportDir: '',
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--list') opts.list = true
    else if (arg === '--full') opts.full = true
    else if (arg === '--rebuild') opts.rebuild = true
    else if (arg === '--dry-run') opts.dryRun = true
    else if (arg === '--find' && argv[i + 1]) opts.find = argv[++i]
    else if (arg === '--feature' && argv[i + 1]) opts.feature = argv[++i]
    else if (arg === '--report-dir' && argv[i + 1]) opts.reportDir = argv[++i]
    else if (arg === '--help' || arg === '-h') return { ...opts, help: true }
    else throw new Error(`Unknown argument: ${arg}. Run with --help for usage.`)
  }
  return opts
}

function printUsage() {
  console.log(
    [
      'Usage: node tools/e2e-web/verify-feature.mjs [options]',
      '  --list                 List registered features in feature-map.json',
      '  --find <keyword>       Match features by id, name, or alias (zh/en)',
      '  --feature <id>         Run verification for a registered feature id',
      '  --full                 Run all specs listed for the feature (no grep filter)',
      '  --rebuild              Force @agnes/cli build:local instead of --reuse-build',
      '  --report-dir <dir>     Directory for verification artifacts and screenshots',
      '  --dry-run              Print resolved plan and command without running Playwright',
    ].join('\n'),
  )
}

function printList(features) {
  for (const item of features) {
    console.log(`${item.id}\t${item.name}\t[${item.aliases.slice(0, 4).join(', ')}]`)
  }
}

function matchFeatures(features, keyword) {
  const needle = keyword.trim().toLowerCase()
  return features.filter((item) => {
    const haystack = [item.id, item.name, ...item.aliases, ...item.anchors].join(' ').toLowerCase()
    return haystack.includes(needle)
  })
}

function collectScreenshots(dir) {
  if (!existsSync(dir)) return []
  const out = []
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.name.endsWith('.png')) out.push(full)
    }
  }
  walk(dir)
  return out.sort()
}

function readJsonSummary(resultsFile) {
  if (!existsSync(resultsFile)) return null
  try {
    const data = JSON.parse(readFileSync(resultsFile, 'utf8'))
    const stats = data.stats ?? {}
    return {
      expected: stats.expected ?? 0,
      unexpected: stats.unexpected ?? 0,
      skipped: stats.skipped ?? 0,
      flaky: stats.flaky ?? 0,
      durationMs: Math.round(stats.duration ?? 0),
    }
  } catch {
    return null
  }
}

function resolveChromiumOverride() {
  if (process.env.AGH_CHROMIUM_PATH) return process.env.AGH_CHROMIUM_PATH
  try {
    const { chromium } = require('@playwright/test')
    if (existsSync(chromium.executablePath())) return undefined
  } catch {
    return undefined
  }
  const cacheRoot =
    process.platform === 'win32'
      ? join(process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'ms-playwright')
      : join(homedir(), '.cache', 'ms-playwright')
  if (existsSync(cacheRoot)) {
    const dirs = readdirSync(cacheRoot)
      .filter((name) => /^chromium-\d+$/.test(name))
      .sort()
      .reverse()
    for (const dir of dirs) {
      const candidate =
        process.platform === 'win32'
          ? join(cacheRoot, dir, 'chrome-win64', 'chrome.exe')
          : process.platform === 'darwin'
            ? join(
                cacheRoot,
                dir,
                'chrome-mac-arm64',
                'Google Chrome for Testing.app',
                'Contents',
                'MacOS',
                'Google Chrome for Testing',
              )
            : join(cacheRoot, dir, 'chrome-linux64', 'chrome')
      if (existsSync(candidate)) return candidate
    }
  }
  const systemCandidates =
    process.platform === 'win32'
      ? [
          'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
          'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
        ]
      : []
  return systemCandidates.find((candidate) => existsSync(candidate))
}

function runChild(command, argv, env) {
  return new Promise((done, reject) => {
    const child = spawn(command, argv, { stdio: 'inherit', env, cwd: repoRoot })
    child.once('error', reject)
    child.once('exit', (code) => done(code ?? 1))
  })
}

async function runVerification(item, opts) {
  const safeId = item.id.replace(/[^a-zA-Z0-9._-]+/g, '-')
  const outDir = resolve(repoRoot, opts.reportDir || join('.agnes-tmp/verify-feature', safeId))
  const screenshotsDir = join(outDir, 'screenshots')
  const targetSpecs = opts.full ? item.specs : [item.defaultSpec]
  const runArgs = [join(here, 'run.mjs')]
  if (!opts.rebuild) runArgs.push('--reuse-build')
  for (const spec of targetSpecs) runArgs.push(basename(spec))
  if (!opts.full && item.testGrep) runArgs.push('--grep', item.testGrep)

  const unitTests = Array.isArray(item.unitTests) ? item.unitTests : []

  console.log(`[verify-feature] id=${item.id} name=${item.name}`)
  console.log(`[verify-feature] codePaths=${item.codePaths.join(', ')}`)
  console.log(`[verify-feature] styles=${item.styles.join(', ')}`)
  if (unitTests.length > 0) {
    console.log(`[verify-feature] unitTests=pnpm exec vitest run ${unitTests.join(' ')} --maxWorkers=1`)
  }
  console.log(
    `[verify-feature] command=node ${runArgs.map((a) => (a.includes(' ') ? JSON.stringify(a) : a)).join(' ')}`,
  )
  console.log(`[verify-feature] outputDir=${outDir}`)
  if (opts.dryRun) return 0

  if (unitTests.length > 0) {
    const unitCode = await runChild(
      process.execPath,
      [...pnpmInvocation(), 'exec', 'vitest', 'run', ...unitTests, '--maxWorkers=1'],
      process.env,
    )
    if (unitCode !== 0) {
      console.error(`[verify] unitTests failed with exitCode=${unitCode}`)
      return unitCode
    }
  }

  const chromiumOverride = resolveChromiumOverride()
  if (chromiumOverride && !process.env.AGH_CHROMIUM_PATH) {
    console.log(`[verify-feature] AGH_CHROMIUM_PATH=${chromiumOverride}`)
  }

  await mkdir(screenshotsDir, { recursive: true })
  const started = Date.now()
  const code = await runChild(process.execPath, runArgs, {
    ...process.env,
    ...(chromiumOverride ? { AGH_CHROMIUM_PATH: chromiumOverride } : {}),
    AGH_WEB_TEST_OUTPUT: outDir,
    AGH_WORKBENCH_REPORT: screenshotsDir,
  })
  const elapsedSec = ((Date.now() - started) / 1000).toFixed(1)
  const summary = readJsonSummary(join(outDir, 'results.json'))
  const screenshots = [...collectScreenshots(screenshotsDir), ...collectScreenshots(join(outDir, 'results'))]
  const uniqueShots = [...new Set(screenshots)]

  console.log('--- VERIFICATION ARTIFACT SUMMARY ---')
  console.log(
    `[verify] feature=${item.id} status=${code === 0 ? 'PASS' : 'FAIL'} exitCode=${code} elapsed=${elapsedSec}s`,
  )
  if (summary) {
    console.log(
      `[verify] tests expected=${summary.expected} unexpected=${summary.unexpected} skipped=${summary.skipped} flaky=${summary.flaky}`,
    )
  }
  console.log(`[verify] checks=${item.checks.join(', ')}`)
  console.log(`[verify] report=${join(outDir, 'report', 'index.html')}`)
  if (uniqueShots.length > 0) {
    console.log(`[verify] screenshots (${uniqueShots.length}):`)
    for (const shot of uniqueShots.slice(0, 12)) console.log(`  - ${shot}`)
    if (uniqueShots.length > 12) console.log(`  ... and ${uniqueShots.length - 12} more`)
  } else {
    console.log(
      code === 0
        ? '[verify] screenshots: none captured (spec passed without image attachments)'
        : '[verify] screenshots: none captured',
    )
  }
  return code
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (opts.help || (!opts.list && !opts.find && !opts.feature)) {
    printUsage()
    return
  }
  const map = loadFeatureMap()
  if (opts.list) {
    printList(map.features)
    return
  }
  if (opts.find) {
    const matches = matchFeatures(map.features, opts.find)
    if (matches.length === 0) {
      console.error(`No feature matched "${opts.find}". Run --list to see registered features.`)
      process.exitCode = 1
      return
    }
    console.log(JSON.stringify(matches, null, 2))
    return
  }
  checkToolchain()
  const item = map.features.find((f) => f.id === opts.feature)
  if (!item) {
    console.error(`Unknown feature id "${opts.feature}". Run --list or --find <keyword> to locate it.`)
    process.exitCode = 1
    return
  }
  process.exitCode = await runVerification(item, opts)
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
