import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { repoRoot } from './repo.js'

interface FeatureEntry {
  id: string
  name: string
  aliases: string[]
  entry: { surface: string; toggleTestId?: string }
  anchors: string[]
  codePaths: string[]
  styles: string[]
  unitTests?: string[]
  specs: string[]
  defaultSpec: string
  testGrep?: string
  checks: string[]
}

interface FeatureMap {
  version: number
  description: string
  features: FeatureEntry[]
}

const root = repoRoot()
const mapPath = join(root, 'tools/e2e-web/feature-map.json')
const cliPath = join(root, 'tools/e2e-web/verify-feature.mjs')

function loadMap(): FeatureMap {
  return JSON.parse(readFileSync(mapPath, 'utf8')) as FeatureMap
}

describe('Web Feature Map integrity guard', () => {
  it('keeps feature-map.json and verify-feature.mjs present with valid schema and unique ids', () => {
    expect(existsSync(mapPath), 'Missing tools/e2e-web/feature-map.json').toBe(true)
    expect(existsSync(cliPath), 'Missing tools/e2e-web/verify-feature.mjs').toBe(true)

    const map = loadMap()
    expect(map.version).toBe(1)
    expect(map.features.length).toBeGreaterThan(0)

    const seen = new Set<string>()
    for (const item of map.features) {
      expect(item.id, 'Feature id must be dot-separated lowercase').toMatch(/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/)
      expect(seen.has(item.id), `Duplicate feature id "${item.id}" in feature-map.json`).toBe(false)
      seen.add(item.id)
      expect(
        item.aliases.length,
        `${item.id}: provide user-facing aliases so agents can match natural language`,
      ).toBeGreaterThan(0)
      expect(item.codePaths.length, `${item.id}: list owning codePaths`).toBeGreaterThan(0)
      expect(item.specs.length, `${item.id}: list at least one verification spec`).toBeGreaterThan(0)
      expect(
        item.specs.includes(item.defaultSpec),
        `${item.id}: defaultSpec "${item.defaultSpec}" must be listed in specs`,
      ).toBe(true)
    }
  })

  it('references only existing codePaths, styles, and specs (no stale pointers after refactors)', () => {
    const map = loadMap()
    const missing: string[] = []
    for (const item of map.features) {
      for (const rel of [...item.codePaths, ...item.styles, ...(item.unitTests ?? []), ...item.specs]) {
        if (!existsSync(join(root, rel))) {
          missing.push(
            `${item.id} -> ${rel} (file not found; update tools/e2e-web/feature-map.json to match the refactored path instead of disabling this guard)`,
          )
        }
      }
    }
    expect(missing).toEqual([])
  })

  it('matches at least one Playwright test title for every configured testGrep', () => {
    const map = loadMap()
    const unmatched: string[] = []
    for (const item of map.features) {
      if (!item.testGrep) continue
      const specText = readFileSync(join(root, item.defaultSpec), 'utf8')
      const matcher = new RegExp(item.testGrep)
      const titles = [...specText.matchAll(/\btest\(\s*(['"`])([^'"`]+)\1/g)].map((m) => m[2] ?? '')
      if (!titles.some((title) => matcher.test(title))) {
        unmatched.push(
          `${item.id}: testGrep /${item.testGrep}/ matched no test() title in ${item.defaultSpec}. Update testGrep or the spec title so verify-feature.mjs never reports a vacuous pass.`,
        )
      }
    }
    expect(unmatched).toEqual([])
  })
})
