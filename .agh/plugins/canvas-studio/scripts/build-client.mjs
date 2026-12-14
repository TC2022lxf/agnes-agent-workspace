import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const PLUGIN_ROOT = resolve(__dirname, '..')
const REPO_ROOT = resolve(PLUGIN_ROOT, '..', '..', '..')

// Resolve esbuild from workspace root pnpm store
const requireFromRoot = createRequire(join(REPO_ROOT, 'package.json'))
let esbuild
try {
  esbuild = requireFromRoot('esbuild')
} catch {
  const pnpmEsbuild = join(REPO_ROOT, 'node_modules', '.pnpm', 'esbuild@0.28.2', 'node_modules', 'esbuild')
  esbuild = createRequire(import.meta.url)(pnpmEsbuild)
}

const PLATFORM_EXTERNALS = [
  'react',
  'react/jsx-runtime',
  'react-dom',
  'react-dom/client',
  '@agnes/cordis',
  '@agnes/web-client',
  '@agnes/web-ui',
  '@agnes/protocol',
  '@agnes/sdk/browser',
  '@agnes/sdk',
  '@agnes/web-units/shell',
  '@agnes/web-foundation/locale-catalog',
  '@agnes/web-conversation/goal-renderers',
  '@agnes/web-conversation/interaction-renderer',
  '@agnes/web/presentation-renderers',
]

const react18UseSyncExternalStorePlugin = {
  name: 'react18-use-sync-external-store-esm',
  setup(build) {
    build.onResolve({ filter: /^use-sync-external-store\/shim\/with-selector(\.js)?$/ }, () => ({
      path: 'use-sync-external-store-with-selector',
      namespace: 'cs-shim',
    }))
    build.onResolve({ filter: /^use-sync-external-store\/shim(\/index\.js)?$/ }, () => ({
      path: 'use-sync-external-store-shim',
      namespace: 'cs-shim',
    }))
    build.onLoad({ filter: /^use-sync-external-store-shim$/, namespace: 'cs-shim' }, () => ({
      loader: 'js',
      contents: `
        import { useSyncExternalStore } from 'react';
        export { useSyncExternalStore };
        export default { useSyncExternalStore };
      `,
    }))
    build.onLoad({ filter: /^use-sync-external-store-with-selector$/, namespace: 'cs-shim' }, () => ({
      loader: 'js',
      contents: `
        import { useSyncExternalStore, useRef, useEffect, useMemo } from 'react';
        export function useSyncExternalStoreWithSelector(subscribe, getSnapshot, getServerSnapshot, selector, isEqual) {
          const instRef = useRef(null);
          let inst;
          if (instRef.current === null) {
            inst = { hasValue: false, value: null };
            instRef.current = inst;
          } else {
            inst = instRef.current;
          }
          const [getSelection, getServerSelection] = useMemo(() => {
            let hasMemo = false;
            let memoizedSnapshot;
            let memoizedSelection;
            const memoizedSelector = (nextSnapshot) => {
              if (!hasMemo) {
                hasMemo = true;
                memoizedSnapshot = nextSnapshot;
                const nextSelection = selector(nextSnapshot);
                if (isEqual !== undefined && inst.hasValue) {
                  const currentSelection = inst.value;
                  if (isEqual(currentSelection, nextSelection)) {
                    memoizedSelection = currentSelection;
                    return currentSelection;
                  }
                }
                memoizedSelection = nextSelection;
                return nextSelection;
              }
              const prevSnapshot = memoizedSnapshot;
              const prevSelection = memoizedSelection;
              if (Object.is(prevSnapshot, nextSnapshot)) {
                return prevSelection;
              }
              const nextSelection = selector(nextSnapshot);
              if (isEqual !== undefined && isEqual(prevSelection, nextSelection)) {
                memoizedSnapshot = nextSnapshot;
                return prevSelection;
              }
              memoizedSnapshot = nextSnapshot;
              memoizedSelection = nextSelection;
              return nextSelection;
            };
            const maybeGetServerSnapshot = getServerSnapshot === undefined ? null : getServerSnapshot;
            return [
              () => memoizedSelector(getSnapshot()),
              maybeGetServerSnapshot === null ? undefined : () => memoizedSelector(maybeGetServerSnapshot()),
            ];
          }, [getSnapshot, getServerSnapshot, selector, isEqual]);
          const value = useSyncExternalStore(subscribe, getSelection, getServerSelection);
          useEffect(() => {
            inst.hasValue = true;
            inst.value = value;
          }, [value]);
          return value;
        }
        export default { useSyncExternalStoreWithSelector };
      `,
    }))
  },
}

await esbuild.build({
  entryPoints: [join(PLUGIN_ROOT, 'src', 'index.js')],
  outfile: join(PLUGIN_ROOT, 'client', 'client.js'),
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: ['es2022'],
  jsx: 'automatic',
  minify: true,
  external: PLATFORM_EXTERNALS,
  plugins: [react18UseSyncExternalStorePlugin],
  nodePaths: [join(REPO_ROOT, '.agnes-tmp', 'xyflow-build', 'node_modules')],
  define: {
    'process.env.NODE_ENV': '"production"',
  },
})

await esbuild.build({
  entryPoints: [join(PLUGIN_ROOT, 'src', 'styles.css')],
  outfile: join(PLUGIN_ROOT, 'client', 'styles.css'),
  bundle: true,
  minify: true,
  nodePaths: [join(REPO_ROOT, '.agnes-tmp', 'xyflow-build', 'node_modules')],
})

// Generate NOTICE for bundled @xyflow/react (MIT)
const xyflowLicensePath = join(PLUGIN_ROOT, 'node_modules', '@xyflow', 'react', 'LICENSE')
if (existsSync(xyflowLicensePath)) {
  const xyflowLicense = readFileSync(xyflowLicensePath, 'utf8').trim()
  writeFileSync(
    join(PLUGIN_ROOT, 'NOTICE'),
    `Canvas Studio (@local/canvas-studio)\n\nThis bundle includes @xyflow/react (MIT License):\n\n${xyflowLicense}\n`,
    'utf8',
  )
}

const jsSize = statSync(join(PLUGIN_ROOT, 'client', 'client.js')).size
const cssSize = statSync(join(PLUGIN_ROOT, 'client', 'styles.css')).size
console.log(
  `Built client/client.js (${(jsSize / 1024).toFixed(1)} KiB) and client/styles.css (${(cssSize / 1024).toFixed(1)} KiB)`,
)
