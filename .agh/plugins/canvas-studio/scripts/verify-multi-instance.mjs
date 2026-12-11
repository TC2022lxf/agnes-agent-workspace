#!/usr/bin/env node
/**
 * Multi-instance data isolation + concurrent-write semantics for Canvas Studio.
 *
 * The user asked three questions; this script answers two of them with real data:
 *   1. 多实例数据的问题 (multi-instance data): where does canvas data live, and do
 *      two workspaces / two daemons leak into each other?
 *   2. 启动服务的权限问题 (service startup permissions): see verify-startup-permissions.mjs
 *
 * Everything runs against the plugin's own store module; nothing outside the plugin
 * directory is written. Every temp workspace is removed afterwards.
 */
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkToolchain } from '../../../../tools/toolchain/check.mjs'
import {
  CANVAS_ROOT_DIR,
  canvasFilePath,
  createContainedWorkspaceFs,
  createEmptyCanvas,
  hydrateCanvasPreviews,
  listCanvases,
  readCanvas,
  saveUploadedFileToCanvas,
  writeCanvas,
} from '../lib/canvas-store.mjs'

checkToolchain()

const __dirname = dirname(fileURLToPath(import.meta.url))
const PLUGIN_DIR = resolve(__dirname, '..')
const REPO_ROOT = resolve(PLUGIN_DIR, '..', '..', '..')
const OUT_DIR = join(PLUGIN_DIR, 'verification')

const results = []
function record(name, detail) {
  results.push({ name, status: 'passed', detail })
  console.log(`  PASS  ${name}  ${detail ? `— ${detail}` : ''}`)
}

/**
 * Pull the real service handlers out of the plugin so the isolation test exercises
 * the same code path the Web UI uses (canvas.create / canvas.save / canvas.asset).
 */
async function loadServiceRegistry() {
  const hostExtRequire = createRequire(join(REPO_ROOT, 'packages', 'host-extensions', 'package.json'))
  const hostRequire = createRequire(join(REPO_ROOT, 'packages', 'host', 'package.json'))
  const { createJiti } = hostExtRequire('jiti')
  const bootstrap = createJiti(join(REPO_ROOT, 'packages', 'host', 'package.json'), {
    moduleCache: false,
    tryNative: false,
  })
  const pluginRuntimeNs = await bootstrap.import(hostRequire.resolve('@agnes/plugin-runtime'))
  const typeboxNs = hostRequire('@sinclair/typebox')
  const jiti = createJiti(join(REPO_ROOT, 'packages', 'host', 'package.json'), {
    moduleCache: false,
    tryNative: false,
    virtualModules: {
      '@agnes/plugin-runtime': pluginRuntimeNs,
      '@sinclair/typebox': typeboxNs,
    },
  })
  const { createPluginTestHost, createPluginTestRegistration } = await jiti.import(
    join(REPO_ROOT, 'packages', 'host', 'testkit', 'author', 'index.ts'),
  )
  const { main } = await jiti.import(join(PLUGIN_DIR, 'index.mjs'))
  const pkg = JSON.parse(await readFile(join(PLUGIN_DIR, 'package.json'), 'utf8'))

  async function hostFor(workspaceDir) {
    const bridge = createPluginTestRegistration({
      describePackage: () => ({
        version: pkg.version,
        integrity: 'sha256-canvas-multi-instance',
        declaredCapabilities: pkg.agnes.plugins[0].capabilities,
      }),
    })
    const fs = createContainedWorkspaceFs(workspaceDir)
    const host = await createPluginTestHost(main, {
      packageDir: PLUGIN_DIR,
      registration: bridge,
      services: { skills: { register: () => () => {} } },
      context: { fs, cwd: workspaceDir },
    })
    const sctx = {
      signal: new AbortController().signal,
      cwd: workspaceDir,
      session: { workspaceRoot: workspaceDir },
      fs,
    }
    const call = async (name, input) => {
      const binding = bridge.serviceRegistry.binding([name])
      assert.ok(binding, `service ${name} must be registered`)
      const entry = bridge.serviceRegistry.resolve(binding.extension, name)
      return entry.handler(input, sctx)
    }
    return { host, call, fs }
  }

  return { hostFor }
}

async function main() {
  await mkdir(OUT_DIR, { recursive: true })
  const rootA = await mkdtemp(join(tmpdir(), 'agnes-canvas-instance-a-'))
  const rootB = await mkdtemp(join(tmpdir(), 'agnes-canvas-instance-b-'))
  const hosts = []
  const report = {
    node: process.version,
    execPath: process.execPath,
    workspaces: { a: rootA, b: rootB },
    findings: [],
    checks: [],
  }

  try {
    console.log('\n[1/4] 两个工作区、同一个 canvasId：数据必须完全隔离')
    {
      const fsA = createContainedWorkspaceFs(rootA)
      const fsB = createContainedWorkspaceFs(rootB)
      const sharedId = 'canvas-shared-id'

      await writeCanvas(fsA, {
        ...createEmptyCanvas(sharedId, '工作区 A 的画布'),
        items: [{ id: 'a-only', kind: 'note', title: '只属于 A', content: 'A', x: 0, y: 0 }],
      })
      await writeCanvas(fsB, {
        ...createEmptyCanvas(sharedId, '工作区 B 的画布'),
        items: [
          { id: 'b-only-1', kind: 'note', title: '只属于 B #1', content: 'B1', x: 0, y: 0 },
          { id: 'b-only-2', kind: 'note', title: '只属于 B #2', content: 'B2', x: 360, y: 0 },
        ],
      })

      const readA = await readCanvas(fsA, sharedId)
      const readB = await readCanvas(fsB, sharedId)
      assert.equal(readA.title, '工作区 A 的画布')
      assert.equal(readB.title, '工作区 B 的画布')
      assert.deepEqual(readA.items.map((i) => i.id), ['a-only'])
      assert.deepEqual(readB.items.map((i) => i.id), ['b-only-1', 'b-only-2'])
      assert.equal(readA.revision, 1)
      assert.equal(readB.revision, 1)

      const listA = await listCanvases(fsA)
      const listB = await listCanvases(fsB)
      assert.equal(listA.length, 1)
      assert.equal(listB.length, 1)
      assert.equal(listA[0].title, '工作区 A 的画布')
      assert.equal(listB[0].title, '工作区 B 的画布')

      // 落盘位置必须各自在自己的工作区里，绝不能落到仓库根目录
      assert.ok(
        !rootA.startsWith(REPO_ROOT) && !rootB.startsWith(REPO_ROOT),
        '临时工作区不应位于仓库内',
      )
      const diskA = await readdir(join(rootA, CANVAS_ROOT_DIR))
      const diskB = await readdir(join(rootB, CANVAS_ROOT_DIR))
      assert.deepEqual(diskA, [`${sharedId}.json`])
      assert.deepEqual(diskB, [`${sharedId}.json`])

      record(
        '同 canvasId 双工作区隔离',
        `A:${readA.items.length} 项 / B:${readB.items.length} 项，落盘 ${CANVAS_ROOT_DIR}/<id>.json`,
      )
      report.checks.push({
        name: 'workspace-isolation-same-canvas-id',
        status: 'passed',
        detail: { aItems: readA.items.length, bItems: readB.items.length },
      })
    }

    console.log('[2/4] 上传资产必须落在各自工作区的 .agh/canvases/<canvasId>/uploads/')
    {
      const fsA = createContainedWorkspaceFs(rootA)
      const fsB = createContainedWorkspaceFs(rootB)
      const sharedId = 'canvas-shared-id'
      // 1x1 PNG
      const pngB64 =
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg=='

      const canvasA = await readCanvas(fsA, sharedId)
      const savedA = await saveUploadedFileToCanvas(fsA, canvasA, {
        fileName: 'same-name.png',
        mimeType: 'image/png',
        base64: pngB64,
      })
      await writeCanvas(fsA, { ...savedA.canvas, revision: savedA.canvas.revision + 1 })

      const canvasB = await readCanvas(fsB, sharedId)
      const savedB = await saveUploadedFileToCanvas(fsB, canvasB, {
        fileName: 'same-name.png',
        mimeType: 'image/png',
        base64: pngB64,
      })
      await writeCanvas(fsB, { ...savedB.canvas, revision: savedB.canvas.revision + 1 })

      const uploadsA = await readdir(join(rootA, CANVAS_ROOT_DIR, sharedId, 'uploads'))
      const uploadsB = await readdir(join(rootB, CANVAS_ROOT_DIR, sharedId, 'uploads'))
      assert.equal(uploadsA.length, 1, 'A 应只有自己的 1 个上传文件')
      assert.equal(uploadsB.length, 1, 'B 应只有自己的 1 个上传文件')
      // Uploads are stored with a uniqueness suffix, so the two uploads stay
      // distinct names even when both workspaces receive "same-name.png".
      assert.match(uploadsA[0], /^same-name-[a-z0-9]+\.png$/)
      assert.match(uploadsB[0], /^same-name-[a-z0-9]+\.png$/)

      const afterA = await readCanvas(fsA, sharedId)
      const afterB = await readCanvas(fsB, sharedId)
      assert.equal(afterA.items.length, 2, 'A 画布应为原有 1 项 + 自己的 1 个上传')
      assert.equal(afterB.items.length, 3, 'B 画布应有原有 2 项 + 1 个上传')
      const idsAfterA = afterA.items.map((i) => i.id)
      const idsAfterB = afterB.items.map((i) => i.id)
      assert.ok(idsAfterA.includes('a-only'), 'A 画布应保留自己的原始节点')
      assert.ok(!idsAfterA.includes('b-only-1'), 'A 画布不得出现 B 的节点')
      assert.ok(!idsAfterB.includes('a-only'), 'B 画布不得出现 A 的节点')

      record(
        '上传目录按工作区隔离',
        `A:${uploadsA.length} 文件 / B:${uploadsB.length} 文件，同名不互相覆盖`,
      )
      report.checks.push({ name: 'upload-isolation', status: 'passed', detail: { uploadsA, uploadsB } })
    }

    console.log('[3/4] 同一工作区内并发写入：expectedRevision 冲突必须被拒绝')
    {
      const { hostFor } = await loadServiceRegistry()
      const inst = await hostFor(rootA)
      hosts.push(inst.host)

      const created = await inst.call('canvas.create', {
        canvasId: 'canvas-conflict',
        title: '并发写入测试',
      })
      assert.equal(created.canvas.revision, 1)

      const firstWrite = await inst.call('canvas.save', {
        canvasId: 'canvas-conflict',
        expectedRevision: 1,
        items: [{ id: 'n1', kind: 'note', title: '第一个写入者', content: 'w1', x: 0, y: 0 }],
      })
      assert.equal(firstWrite.canvas.revision, 2)

      // 第二个实例仍持有 revision=1 的旧快照 → 必须被拒绝，不能静默覆盖
      let conflictCode = null
      try {
        await inst.call('canvas.save', {
          canvasId: 'canvas-conflict',
          expectedRevision: 1,
          items: [{ id: 'n2', kind: 'note', title: '过期的写入者', content: 'w2', x: 0, y: 0 }],
        })
      } catch (err) {
        conflictCode = String(err?.message || err)
      }
      assert.ok(conflictCode?.includes('REVISION_CONFLICT'), `期望 REVISION_CONFLICT，实际：${conflictCode}`)

      const current = await inst.call('canvas.read', { canvasId: 'canvas-conflict' })
      assert.equal(current.canvas.revision, 2)
      assert.deepEqual(
        current.canvas.items.map((i) => i.id),
        ['n1'],
        '过期写入不得落地',
      )

      record('过期 revision 被拒绝', conflictCode.split('\n')[0])
      report.checks.push({ name: 'revision-conflict', status: 'passed', detail: conflictCode })
    }

    console.log('[4/4] 服务层跨工作区不串数据（canvas.create + canvas.read 真实 handler）')
    {
      const { hostFor } = await loadServiceRegistry()
      const instA = await hostFor(rootA)
      const instB = await hostFor(rootB)
      hosts.push(instA.host, instB.host)

      const a = await instA.call('canvas.create', { canvasId: 'canvas-cross', title: 'A 侧画布' })
      const b = await instB.call('canvas.create', { canvasId: 'canvas-cross', title: 'B 侧画布' })
      assert.equal(a.canvas.title, 'A 侧画布')
      assert.equal(b.canvas.title, 'B 侧画布')

      const rereadA = await instA.call('canvas.read', { canvasId: 'canvas-cross' })
      const rereadB = await instB.call('canvas.read', { canvasId: 'canvas-cross' })
      assert.equal(rereadA.canvas.title, 'A 侧画布')
      assert.equal(rereadB.canvas.title, 'B 侧画布')

      const listA = await instA.call('canvas.list', {})
      const listB = await instB.call('canvas.list', {})
      const idsA = listA.canvases.map((c) => c.canvasId).sort()
      const idsB = listB.canvases.map((c) => c.canvasId).sort()
      assert.ok(idsA.includes('canvas-conflict'), 'A 侧应能看到自己的并发测试画布')
      assert.ok(!idsB.includes('canvas-conflict'), 'B 侧不应看到 A 侧画布')

      record('服务层跨工作区隔离', `A:[${idsA.join(', ')}] B:[${idsB.join(', ')}]`)
      report.checks.push({ name: 'service-cross-workspace', status: 'passed', detail: { idsA, idsB } })
    }

    report.findings.push({
      question: '多实例数据存在哪里？',
      answer:
        '画布 JSON 在 <工作区>/.agh/canvases/<canvasId>.json，上传资产在 <工作区>/.agh/canvases/<canvasId>/uploads/。' +
        '路径由工作区决定，所以不同工作区的两个 AGH 实例天然隔离（已验证）。canvasId 只在其所在工作区内唯一。',
    })
    report.findings.push({
      question: '两个实例共用同一个工作区会怎样？',
      answer:
        'canvas.save 带 expectedRevision 时，陈旧写入会返回 REVISION_CONFLICT 而不会覆盖（已验证）。' +
        '但 writeCanvas 是整文件 JSON 覆盖写，没有文件锁；两个存活的 daemon 同时写同一画布、且都没有携带 expectedRevision 时，' +
        '仍可能出现后写覆盖前写。UI 始终携带 expectedRevision，所以正常交互路径是安全的。',
    })
    report.findings.push({
      question: '上传文件会互相覆盖吗？',
      answer: '不会。上传落盘到各自工作区内的 uploads 目录，同名文件在两个工作区里互不影响（已验证）。',
    })

    await writeFile(join(OUT_DIR, 'multi-instance-report.json'), `${JSON.stringify(report, null, 2)}\n`)
    console.log(`\nAll 4 isolation checks passed. Node ${process.version}`)
    console.log(`Report: ${join(OUT_DIR, 'multi-instance-report.json')}`)
  } finally {
    for (const host of hosts) {
      await host.dispose().catch(() => {})
    }
    await rm(rootA, { recursive: true, force: true }).catch(() => {})
    await rm(rootB, { recursive: true, force: true }).catch(() => {})
  }
}

await main()
