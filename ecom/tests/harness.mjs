import { cp, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createPluginTestHost } from '@agnes/host/author-testkit'
import { main as complianceMain } from '../../.agh/plugins/amazon-compliance/index.mjs'
import { main as listingMain } from '../../.agh/plugins/amazon-listing/index.mjs'
import { main as collectorMain } from '../../.agh/plugins/ecom-collector/index.mjs'
import { main as intelMain } from '../../.agh/plugins/ecom-intel/index.mjs'

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
export const INTEL_DIR = join(REPO_ROOT, '.agh/plugins/ecom-intel')
export const COLLECTOR_DIR = join(REPO_ROOT, '.agh/plugins/ecom-collector')
export const LISTING_DIR = join(REPO_ROOT, '.agh/plugins/amazon-listing')
export const COMPLIANCE_DIR = join(REPO_ROOT, '.agh/plugins/amazon-compliance')

export function createWorkspaceFs(rootDir) {
  const canonicalRoot = resolve(rootDir)

  function resolveSafe(relPath) {
    if (typeof relPath !== 'string' || !relPath.trim()) {
      throw new Error('INVALID_PATH: path must be a non-empty string')
    }
    if (isAbsolute(relPath) || relPath.includes('\0')) {
      throw new Error(`PATH_TRAVERSAL_DENIED: "${relPath}" must be workspace-relative`)
    }
    const target = resolve(canonicalRoot, relPath)
    const rel = relative(canonicalRoot, target)
    if (rel === '..' || rel.startsWith('..\\') || rel.startsWith('../') || isAbsolute(rel)) {
      throw new Error(`PATH_TRAVERSAL_DENIED: "${relPath}" escapes workspace root`)
    }
    return target
  }

  return {
    rootDir: canonicalRoot,
    async read(relPath, opts = {}) {
      const target = resolveSafe(relPath)
      const buf = await readFile(target)
      if (opts.offset !== undefined || opts.limit !== undefined) {
        const start = opts.offset ?? 0
        const end = opts.limit !== undefined ? start + opts.limit : buf.length
        return new Uint8Array(buf.subarray(start, end))
      }
      return new Uint8Array(buf)
    },
    async write(relPath, data) {
      const target = resolveSafe(relPath)
      await mkdir(dirname(target), { recursive: true })
      const buf = typeof data === 'string' ? Buffer.from(data, 'utf8') : Buffer.from(data)
      await writeFile(target, buf)
    },
    async list(relPath) {
      const target = resolveSafe(relPath)
      const entries = await readdir(target, { withFileTypes: true })
      return entries.map((e) => ({
        name: e.name,
        kind: e.isDirectory() ? 'directory' : 'file',
      }))
    },
    async stat(relPath) {
      const target = resolveSafe(relPath)
      const st = await stat(target)
      return {
        size: st.size,
        kind: st.isDirectory() ? 'directory' : 'file',
        mtimeMs: st.mtimeMs,
      }
    },
  }
}

export async function createIsolatedEcomWorkspace(options = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'agnes-ecom-ws-'))
  await mkdir(join(dir, 'ecom'), { recursive: true })
  if (options.copyRules !== false) {
    await cp(join(REPO_ROOT, 'ecom/rules'), join(dir, 'ecom/rules'), { recursive: true })
  }
  if (options.copyFixtures !== false) {
    await cp(join(REPO_ROOT, 'ecom/fixtures'), join(dir, 'ecom/fixtures'), { recursive: true })
  }
  return {
    dir,
    fs: createWorkspaceFs(dir),
    async cleanup() {
      await rm(dir, { recursive: true, force: true })
    },
  }
}

export function createScriptedSideCall(handler, options = {}) {
  const calls = []
  const sideModels = options.sideModels ?? [
    { route: 'test-route', model: 'test-text', input: ['text'] },
    { route: 'test-route', model: 'test-vision', input: ['text', 'image'] },
  ]
  return {
    calls,
    sideModels: {
      async list() {
        return sideModels
      },
    },
    port: {
      async prepare(req) {
        return {
          invocationId: req.invocationId ?? `side-${calls.length + 1}`,
          label: req.label,
          target: req.target,
          adapter: { id: 'test-adapter', version: '1.0.0', api: 'test', endpointHost: null },
          deadlineMs: req.deadlineMs ?? 10000,
          requestHash: `hash-${calls.length + 1}`,
          estimate: { inputTokens: 100, source: 'estimate', projectedCredits: 1, contextWindow: 8192 },
          __req: req,
        }
      },
      async invoke(prepared, signal) {
        signal?.throwIfAborted?.()
        calls.push(prepared.__req)
        return await handler(prepared.__req, prepared, signal)
      },
      async status() {
        return { status: 'absent' }
      },
    },
  }
}

export async function mountEcomSuite(options = {}) {
  const ws = options.workspace ?? (await createIsolatedEcomWorkspace(options))
  const registeredSkills = []
  const skillService = {
    register(def) {
      registeredSkills.push(def)
      return () => {}
    },
  }
  const side = options.sideCall ?? null
  const context = {
    fs: ws.fs,
    ...(side ? { sideCall: side.port, self: { sideModels: side.sideModels } } : {}),
  }

  const intelHost = await createPluginTestHost(intelMain, {
    packageDir: INTEL_DIR,
    context,
  })
  const collectorHost = await createPluginTestHost(collectorMain, {
    packageDir: COLLECTOR_DIR,
    services: { skills: skillService },
    context,
  })
  const listingHost = await createPluginTestHost(listingMain, {
    packageDir: LISTING_DIR,
    services: { skills: skillService },
    context,
  })
  const complianceHost = await createPluginTestHost(complianceMain, {
    packageDir: COMPLIANCE_DIR,
    services: { skills: skillService },
    context,
  })

  async function invoke(name, args, signal) {
    if (intelHost.tools.has(name)) return intelHost.invoke(name, args, signal)
    if (collectorHost.tools.has(name)) return collectorHost.invoke(name, args, signal)
    if (listingHost.tools.has(name)) return listingHost.invoke(name, args, signal)
    if (complianceHost.tools.has(name)) return complianceHost.invoke(name, args, signal)
    throw new Error(`Unknown tool: ${name}`)
  }

  return {
    workspace: ws,
    fs: ws.fs,
    registeredSkills,
    intelHost,
    collectorHost,
    listingHost,
    complianceHost,
    invoke,
    async dispose() {
      await Promise.all([
        intelHost.dispose(),
        collectorHost.dispose(),
        listingHost.dispose(),
        complianceHost.dispose(),
      ])
      if (!options.workspace && !options.keepWorkspace) {
        await ws.cleanup()
      }
    },
  }
}
