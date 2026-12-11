import { cp, lstat, mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  discoverLocalPlugins,
  localPluginRoots,
  parseAgnesPluginEntries,
  stageLocalPlugin,
} from '@agnes/package-manager'
import { afterEach, describe, expect, it } from 'vitest'
import { COLLECTOR_DIR, COMPLIANCE_DIR, INTEL_DIR, LISTING_DIR, REPO_ROOT } from './harness.mjs'

const cleanups = []
afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()()
  }
})

async function walkTree(dir) {
  const entries = await readdir(dir, { withFileTypes: true })
  const out = []
  for (const e of entries) {
    const full = join(dir, e.name)
    const st = await lstat(full)
    out.push({ full, name: e.name, isSymlink: st.isSymbolicLink(), isDir: st.isDirectory() })
    if (st.isDirectory() && !st.isSymbolicLink()) {
      out.push(...(await walkTree(full)))
    }
  }
  return out
}

describe('Real AGH Manifest, Snapshot Safety & Isolated Local Plugin Discovery', () => {
  it('validates package.json agnes.plugins entries and snapshot self-containment for all local ecom plugins', async () => {
    for (const pluginDir of [INTEL_DIR, COLLECTOR_DIR, LISTING_DIR, COMPLIANCE_DIR]) {
      const pkg = JSON.parse(await readFile(join(pluginDir, 'package.json'), 'utf8'))
      const parsed = parseAgnesPluginEntries(pkg.name, pkg.agnes?.plugins)
      expect(parsed).toHaveLength(1)

      const files = await walkTree(pluginDir)
      for (const item of files) {
        expect(item.isSymlink).toBe(false)
        expect(item.name).not.toBe('node_modules')
        expect(item.name).not.toBe('.git')
        if (!item.isDir && /\.(mjs|js|ts)$/.test(item.name)) {
          const text = await readFile(item.full, 'utf8')
          // Never import across sibling plugin directories or parent workspace packages via relative paths
          expect(text).not.toMatch(/from\s+['"]\.\.\/\.\.\//)
          expect(text).not.toMatch(/from\s+['"]\.\.\/(ecom-intel|amazon-listing|amazon-compliance)/)
        }
      }
    }
  })

  it('discovers and stages all 3 workspace local plugins in an isolated AGH_HOME without errors', async () => {
    const isolatedHome = await mkdtemp(join(tmpdir(), 'agnes-ecom-home-'))
    const isolatedStage = await mkdtemp(join(tmpdir(), 'agnes-ecom-stage-'))
    cleanups.push(async () => {
      await rm(isolatedHome, { recursive: true, force: true })
      await rm(isolatedStage, { recursive: true, force: true })
    })

    await mkdir(join(isolatedHome, 'plugins'), { recursive: true })
    const roots = localPluginRoots(isolatedHome, REPO_ROOT)
    const candidates = discoverLocalPlugins(roots)
    const names = candidates.map((c) => c.name).sort()
    expect(names).toEqual(
      expect.arrayContaining(['amazon-compliance', 'amazon-listing', 'ecom-collector', 'ecom-intel']),
    )

    for (const candidate of candidates.filter((c) =>
      ['amazon-compliance', 'amazon-listing', 'ecom-collector', 'ecom-intel'].includes(c.name),
    )) {
      const dest = join(isolatedStage, candidate.name)
      stageLocalPlugin(candidate, dest)
      const stagedPkg = JSON.parse(await readFile(join(dest, 'package.json'), 'utf8'))
      expect(stagedPkg.name).toBeTruthy()
    }
  })

  it('also supports home-scoped plugin copy in isolated AGH_HOME', async () => {
    const isolatedHome = await mkdtemp(join(tmpdir(), 'agnes-ecom-home2-'))
    const emptyWs = await mkdtemp(join(tmpdir(), 'agnes-ecom-ws2-'))
    cleanups.push(async () => {
      await rm(isolatedHome, { recursive: true, force: true })
      await rm(emptyWs, { recursive: true, force: true })
    })

    await cp(INTEL_DIR, join(isolatedHome, 'plugins', 'ecom-intel'), { recursive: true })
    const candidates = discoverLocalPlugins(localPluginRoots(isolatedHome, emptyWs))
    expect(candidates.map((c) => c.name)).toContain('ecom-intel')
  })
})
