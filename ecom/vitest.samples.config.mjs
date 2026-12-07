import { createRequire } from 'node:module'
import { defineConfig } from 'vitest/config'

const require = createRequire(new URL('../packages/host/package.json', import.meta.url))

export default defineConfig({
  resolve: {
    alias: [
      '@agnes/host/author-testkit',
      '@agnes/plugin-runtime',
      '@agnes/extension-api',
      '@agnes/protocol',
      '@agnes/package-manager',
      '@agnes/resource-control-runtime',
      '@sinclair/typebox',
      '@sinclair/typebox/value',
    ].map((name) => ({ find: new RegExp(`^${name}$`), replacement: require.resolve(name) })),
  },
  test: {
    include: ['ecom/scripts/generate-samples.test.mjs'],
    testTimeout: 30_000,
  },
})
