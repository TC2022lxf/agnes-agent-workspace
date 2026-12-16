import { createRequire } from 'node:module'
import { statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const repoRoot = resolve(pluginRoot, '..', '..', '..')

function loadEsbuild() {
  const requireFromRoot = createRequire(join(repoRoot, 'package.json'))
  try {
    return requireFromRoot('esbuild')
  } catch {
    return createRequire(import.meta.url)(
      join(repoRoot, 'node_modules', '.pnpm', 'esbuild@0.28.2', 'node_modules', 'esbuild'),
    )
  }
}

const esbuild = loadEsbuild()

await esbuild.build({
  entryPoints: [join(pluginRoot, 'src', 'index.js')],
  outfile: join(pluginRoot, 'client', 'client.js'),
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: ['es2022'],
  jsx: 'automatic',
  minify: true,
  external: ['react', 'react/jsx-runtime', 'react-dom', '@agnes/web-client', '@agnes/web-ui'],
  define: { 'process.env.NODE_ENV': '"production"' },
})

await esbuild.build({
  entryPoints: [join(pluginRoot, 'src', 'styles.css')],
  outfile: join(pluginRoot, 'client', 'styles.css'),
  bundle: true,
  minify: true,
})

const jsSize = statSync(join(pluginRoot, 'client', 'client.js')).size
const cssSize = statSync(join(pluginRoot, 'client', 'styles.css')).size
console.log(
  `Built material-library client (${(jsSize / 1024).toFixed(1)} KiB JS, ${(cssSize / 1024).toFixed(1)} KiB CSS)`,
)
