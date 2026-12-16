#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(__dirname, '..', '..', '..', '..')
const CLI = join(REPO_ROOT, 'packages', 'cli', 'dist', 'local', 'agnes.mjs')
const VERIFY = join(__dirname, 'verify-live-e2e.mjs')
const PORT = Number(process.env.AGH_E2E_PORT || 4191)

function portOpen(port) {
  return new Promise((res) => {
    const socket = createConnection({ host: '127.0.0.1', port })
    const done = (v) => {
      socket.removeAllListeners()
      socket.destroy()
      res(v)
    }
    socket.setTimeout(1000)
    socket.once('connect', () => done(true))
    socket.once('timeout', () => done(false))
    socket.once('error', () => done(false))
  })
}

async function main() {
  const home = await mkdtemp(join(homedir(), '.agh-material-e2e-'))
  const dataDir = join(home, 'data')
  const env = { ...process.env, AGH_HOME: home, AGH_PROFILE: 'local-dev', AGNES_POWERSHELL: '5.1' }
  console.log('Using isolated AGH_HOME:', home)
  console.log('Node:', process.version, process.execPath)

  // Install/trust workspace plugins in this isolated profile if needed
  const serveArgs = [CLI, 'serve', '--port', String(PORT), '--profile', 'local-dev', '--cwd', REPO_ROOT, '--data-dir', dataDir]
  const child = spawn(process.execPath, serveArgs, {
    cwd: REPO_ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })

  let out = ''
  let readyUrl = ''
  const onData = (chunk) => {
    const text = String(chunk)
    out += text
    process.stdout.write(text)
    const m = out.match(/http:\/\/127\.0\.0\.1:\d+[^\s"']*/i)
    if (m) readyUrl = m[0]
  }
  child.stdout.on('data', onData)
  child.stderr.on('data', onData)

  let exitCode = null
  child.on('exit', (code) => {
    exitCode = code ?? -1
  })

  try {
    const deadline = Date.now() + 90_000
    while (Date.now() < deadline) {
      if (exitCode !== null) throw new Error(`agnes serve exited early (${exitCode}): ${out.slice(-1000)}`)
      if (readyUrl && (await portOpen(PORT))) break
      await new Promise((r) => setTimeout(r, 800))
    }
    if (!readyUrl || !(await portOpen(PORT))) {
      throw new Error(`agnes serve did not become ready on port ${PORT} within 90s`)
    }

    // Check plugins status & install workspace plugins if not auto-enabled
    const statusRes = spawnSync(
      process.execPath,
      [CLI, 'package', '--profile', 'local-dev', 'status'],
      { cwd: REPO_ROOT, env, encoding: 'utf8', timeout: 30_000 },
    )
    console.log('\n--- package status ---\n', statusRes.stdout || statusRes.stderr)

    const targetPkgs = [
      '@local/material-library',
      '@local/canvas-studio',
      '@local/ai-video',
      '@local/video-generation',
      '@local-ecom/amazon-listing',
    ]

    for (const pkgId of targetPkgs) {
      console.log(`Trusting & enabling ${pkgId}...`)
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const trustRes = spawnSync(
          process.execPath,
          [CLI, 'package', '--profile', 'local-dev', 'trust', pkgId, '--yes'],
          { cwd: REPO_ROOT, env, encoding: 'utf8', timeout: 60_000 },
        )
        if (trustRes.stdout || trustRes.stderr) console.log((trustRes.stdout || trustRes.stderr).trim())
        const enableRes = spawnSync(
          process.execPath,
          [CLI, 'package', '--profile', 'local-dev', 'enable', pkgId, '--yes'],
          { cwd: REPO_ROOT, env, encoding: 'utf8', timeout: 60_000 },
        )
        if (enableRes.stdout || enableRes.stderr) console.log((enableRes.stdout || enableRes.stderr).trim())
        const outStr = `${trustRes.stdout || ''}\n${enableRes.stdout || ''}`
        if (trustRes.status === 0 && enableRes.status === 0 && /actual running/.test(outStr)) break
        await new Promise((r) => setTimeout(r, 1200))
      }
    }

    // Wait up to 45s for the 3 core UI plugins to reach actual=running
    const waitDeadline = Date.now() + 45_000
    let finalStatus = ''
    let allRunning = false
    while (Date.now() < waitDeadline) {
      const check = spawnSync(
        process.execPath,
        [CLI, 'package', '--profile', 'local-dev', 'status'],
        { cwd: REPO_ROOT, env, encoding: 'utf8', timeout: 20_000 },
      )
      finalStatus = check.stdout || ''
      allRunning = ['@local/material-library', '@local/canvas-studio', '@local/ai-video'].every((id) =>
        new RegExp(`${id.replace('/', '\\/')}@[^\\n]*actual=running`).test(finalStatus),
      )
      if (allRunning) break
      await new Promise((r) => setTimeout(r, 1200))
    }
    console.log('\n--- package status (after enable) ---\n', finalStatus)
    if (!allRunning) {
      throw new Error('Core plugins did not reach actual=running within 45s')
    }

    console.log('Adopting @local/canvas-studio#canvas-studio-app for native presentation...')
    const adoptRes = spawnSync(
      process.execPath,
      [CLI, 'app', 'adopt', '@local/canvas-studio#canvas-studio-app', '--yes'],
      { cwd: REPO_ROOT, env, encoding: 'utf8', timeout: 30_000 },
    )
    console.log((adoptRes.stdout || adoptRes.stderr || '').trim())
    await new Promise((r) => setTimeout(r, 1500))

    console.log('\nRunning Playwright live E2E against:', readyUrl)
    const e2e = spawnSync(process.execPath, [VERIFY], {
      cwd: REPO_ROOT,
      env: { ...env, AGH_ACCEPTANCE_URL: readyUrl },
      stdio: 'inherit',
      timeout: 360_000,
    })
    if (e2e.status !== 0) {
      process.exitCode = e2e.status || 1
    }
  } finally {
    try {
      spawnSync(
        process.execPath,
        [CLI, 'daemon', 'stop', '--profile', 'local-dev', '--workspace', REPO_ROOT, '--data-dir', dataDir],
        { cwd: REPO_ROOT, env, timeout: 15_000 },
      )
    } catch {}
    try {
      child.kill('SIGTERM')
    } catch {}
    await new Promise((r) => setTimeout(r, 800))
    await rm(home, { recursive: true, force: true, maxRetries: 3 }).catch(() => {})
  }
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
