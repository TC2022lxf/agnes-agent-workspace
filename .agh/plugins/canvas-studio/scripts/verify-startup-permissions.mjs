#!/usr/bin/env node
/**
 * Startup-permission A/B probe — "启动服务的权限问题".
 *
 * The local App Server on Windows must pass a restricted-execution probe against a
 * PowerShell interpreter before it can serve. This script measures that directly:
 * in a brand-new private AGH_HOME it starts the real `agh serve` listener twice and
 * records whether the port ever came up.
 *
 *   Leg 1  AGNES_POWERSHELL=5.1    → expected: listener becomes ready
 *   Leg 2  AGNES_POWERSHELL unset  → records what this machine actually does
 *
 * Only the two probe homes are touched and both are removed afterwards.
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkToolchain } from '../../../../tools/toolchain/check.mjs'

checkToolchain()

const __dirname = dirname(fileURLToPath(import.meta.url))
const PLUGIN_DIR = resolve(__dirname, '..')
const REPO_ROOT = resolve(PLUGIN_DIR, '..', '..', '..')
const CLI = join(REPO_ROOT, 'packages', 'cli', 'dist', 'local', 'agnes.mjs')
const OUT_DIR = join(PLUGIN_DIR, 'verification')

function portOpen(port) {
  return new Promise((res) => {
    const socket = createConnection({ host: '127.0.0.1', port })
    const done = (value) => {
      socket.removeAllListeners()
      socket.destroy()
      res(value)
    }
    socket.setTimeout(1200)
    socket.once('connect', () => done(true))
    socket.once('timeout', () => done(false))
    socket.once('error', () => done(false))
  })
}

async function probeServe({ home, powershell, port, budgetMs }) {
  const env = { ...process.env, AGH_HOME: home }
  delete env.AGNES_POWERSHELL
  if (powershell) env.AGNES_POWERSHELL = powershell
  const started = Date.now()
  const child = spawn(process.execPath, [CLI, 'serve', '--port', String(port)], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env,
    windowsHide: true,
    cwd: REPO_ROOT,
  })
  const output = []
  child.stdout.on('data', (b) => output.push(String(b)))
  child.stderr.on('data', (b) => output.push(String(b)))
  let exitCode = null
  child.on('exit', (code) => {
    exitCode = code ?? -1
  })

  let ready = false
  while (Date.now() - started < budgetMs) {
    if (exitCode !== null) break
    if (await portOpen(port)) {
      ready = true
      break
    }
    await new Promise((r) => setTimeout(r, 1000))
  }
  const elapsedMs = Date.now() - started
  try {
    child.kill()
  } catch {}
  const text = output.join('')
  const reason = (text.match(/E_[A-Z_]+[^\r\n]*/g) || []).filter((l) => !l.startsWith('E_PACKAGE')).slice(0, 3)
  return { ready, elapsedMs, exitCode, reason, tail: text.slice(-1200) }
}

const legs = [
  { label: 'AGNES_POWERSHELL=5.1', powershell: '5.1', port: 4211, budgetMs: 150000 },
  { label: 'AGNES_POWERSHELL unset', powershell: null, port: 4212, budgetMs: 90000 },
]

// The home must be a private directory outside the temp folder: the harness rejects
// %TEMP% as an AGH home with "The AGH home is not writable".
const HOME_BASE = process.env.USERPROFILE || process.env.HOME || tmpdir()

const results = []
for (const leg of legs) {
  const home = await mkdtemp(join(HOME_BASE, '.agh-startup-ab-'))
  try {
    const result = await probeServe({ home, powershell: leg.powershell, port: leg.port, budgetMs: leg.budgetMs })
    results.push({ label: leg.label, ...result })
    console.log(
      `${leg.label.padEnd(26)} : ${result.ready ? `listener ready in ${result.elapsedMs}ms` : `NOT ready (exit ${result.exitCode ?? 'running'}) after ${result.elapsedMs}ms`}`,
    )
    for (const line of result.reason) console.log(`    | ${line.slice(0, 220)}`)
  } finally {
    await rm(home, { recursive: true, force: true, maxRetries: 3 }).catch(() => {})
  }
}

const withPs = results.find((r) => r.label === 'AGNES_POWERSHELL=5.1')
const without = results.find((r) => r.label === 'AGNES_POWERSHELL unset')
assert.ok(withPs?.ready, `AGNES_POWERSHELL=5.1 must start the listener: ${JSON.stringify(withPs)}`)

const summary = {
  node: process.version,
  execPath: process.execPath,
  machine: {
    systemPowerShell: join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    passwordStorePwshAlias: join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WindowsApps', 'pwsh.exe'),
  },
  legs: results.map(({ label, ready, elapsedMs, exitCode, reason }) => ({
    label,
    ready,
    elapsedMs,
    exitCode,
    diagnostics: reason,
  })),
  conclusion: without?.ready
    ? '本机自动探测可用；无需设置 AGNES_POWERSHELL。'
    : '本机自动探测不可用：未设置 AGNES_POWERSHELL 时 App Server 无法就绪；设置 AGNES_POWERSHELL=5.1 后可正常启动。',
}
await writeFile(join(OUT_DIR, 'startup-permissions-report.json'), `${JSON.stringify(summary, null, 2)}\n`)
console.log('')
console.log(summary.conclusion)
console.log(`Report: ${join(OUT_DIR, 'startup-permissions-report.json')}`)
console.log(`Node ${process.version}`)
