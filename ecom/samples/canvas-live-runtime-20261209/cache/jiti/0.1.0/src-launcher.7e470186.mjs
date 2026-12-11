"use strict";Object.defineProperty(exports, "__esModule", { value: true });exports.browserHostKey = browserHostKey;exports.createLauncher = createLauncher;var _nodeCrypto = await jitiImport("node:crypto");
var _nodeFs = await jitiImport("node:fs");
var _promises = await jitiImport("node:fs/promises");
var _nodeModule = await jitiImport("node:module");
var _nodeOs = await jitiImport("node:os");
var _nodePath = await jitiImport("node:path");
var _nodeUrl = await jitiImport("node:url");
var _cache = await jitiImport("./cache.mjs");
var _policy = await jitiImport("./policy.mjs");function _interopRequireWildcard(e, t) {if ("function" == typeof WeakMap) var r = new WeakMap(),n = new WeakMap();return (_interopRequireWildcard = function (e, t) {if (!t && e && e.__esModule) return e;var o,i,f = { __proto__: null, default: e };if (null === e || "object" != typeof e && "function" != typeof e) return f;if (o = t ? n : r) {if (o.has(e)) return o.get(e);o.set(e, f);}for (const t in e) "default" !== t && {}.hasOwnProperty.call(e, t) && ((i = (o = Object.defineProperty) && Object.getOwnPropertyDescriptor(e, t)) && (i.get || i.set) ? o(f, t, i) : f[t] = e[t]);return f;})(e, t);} // guards-allow-platform: native browser payload selection

const VERSION = '1.63.0';
const packaged = new URL('../dist/runtime/playwright/package.json', "file:///D:/agnes-agent-workspace/ecom/samples/canvas-live-runtime-20261209/data/profiles/local-dev/packages/.runtime-snapshots/sha256-b0ab665a9eff12b44f907276ab89e1c9431040036604c2652e55775286fca863/src/launcher.mjs");
const _require = (0, _nodeModule.createRequire)((0, _nodeFs.existsSync)(packaged) ? packaged : new URL('../package.json', "file:///D:/agnes-agent-workspace/ecom/samples/canvas-live-runtime-20261209/data/profiles/local-dev/packages/.runtime-snapshots/sha256-b0ab665a9eff12b44f907276ab89e1c9431040036604c2652e55775286fca863/src/launcher.mjs"));
const packagedLock = new URL('../dist/runtime/owner-lock.mjs', "file:///D:/agnes-agent-workspace/ecom/samples/canvas-live-runtime-20261209/data/profiles/local-dev/packages/.runtime-snapshots/sha256-b0ab665a9eff12b44f907276ab89e1c9431040036604c2652e55775286fca863/src/launcher.mjs");
let engine;
function load() {
  if (!engine) {
    const root = (0, _nodePath.dirname)(_require.resolve('playwright-core/package.json'));
    const metadata = _require((0, _nodePath.join)(root, 'package.json'));
    if (metadata.version !== VERSION) throw (0, _policy.failure)('VERSION_MISMATCH', 'Browser engine version mismatch.');
    const chromium = _require((0, _nodePath.join)(root, 'index.js')).chromium;
    const bundle = _require((0, _nodePath.join)(root, 'lib/coreBundle.js'));
    engine = { chromium, extractZip: bundle.utils.extractZip };
  }
  return engine;
}
function owned(parent, target) {
  const part = (0, _nodePath.relative)((0, _nodePath.resolve)(parent), (0, _nodePath.resolve)(target));
  if (!part || part === '..' || part.startsWith('..' + _nodePath.sep) || (0, _nodePath.isAbsolute)(part))
  throw (0, _policy.failure)('CACHE_PATH', 'Browser cache path escaped its owner.');
  return target;
}
function browserHostKey(os = (0, _nodeOs.platform)(), cpu = (0, _nodeOs.arch)(), kernel = (0, _nodeOs.release)()) {
  // The pinned Chrome 153 needs macOS 13 (Darwin 22) on both Mac architectures.
  if (os === 'darwin' && Number.parseInt(kernel, 10) < 22)
  throw (0, _policy.failure)('UNSUPPORTED_MACOS', 'Built-in browser requires macOS 13 Ventura or later.');
  return `${os}-${cpu}`;
}
async function artifact(cacheRoot) {
  const key = browserHostKey();
  const values = JSON.parse(await (0, _promises.readFile)(new URL('./browser-artifacts.json', "file:///D:/agnes-agent-workspace/ecom/samples/canvas-live-runtime-20261209/data/profiles/local-dev/packages/.runtime-snapshots/sha256-b0ab665a9eff12b44f907276ab89e1c9431040036604c2652e55775286fca863/src/launcher.mjs"), 'utf8'));
  const value = values[key];
  if (!value || !/^[a-f0-9]{64}$/.test(value.sha256))
  throw (0, _policy.failure)('UNSUPPORTED_PLATFORM', 'This platform has no reviewed browser runtime.');
  const os = (0, _nodeOs.platform)();
  const xdgCache = process.env.XDG_CACHE_HOME;
  const location =
  cacheRoot ?? (
  os === 'win32' ?
  (0, _nodePath.join)(process.env.LOCALAPPDATA || (0, _nodePath.join)((0, _nodeOs.homedir)(), 'AppData', 'Local'), 'Agnes', 'browser') :
  os === 'linux' ?
  (0, _nodePath.join)(xdgCache && (0, _nodePath.isAbsolute)(xdgCache) ? xdgCache : (0, _nodePath.join)((0, _nodeOs.homedir)(), '.cache'), 'Agnes', 'browser') :
  (0, _nodePath.join)((0, _nodeOs.homedir)(), 'Library', 'Caches', 'Agnes', 'browser'));
  const base = os === 'linux' ? (0, _nodePath.resolve)(location) : location;
  const cache = owned(base, (0, _nodePath.join)(base, value.revision + '-' + key));
  return {
    ...value,
    relativeExecutable: value.executable,
    os,
    base,
    cache,
    executable: owned(cache, (0, _nodePath.join)(cache, value.executable))
  };
}
/** Fixed payloads are downloaded in process: no global Node or SEA-as-Node child is required. */
function createLauncher({ cacheRoot, fetchArchive = fetch } = {}) {
  let installing, controller, retryFor;
  const launcher = {
    async check(runtime) {
      if (!runtime.enabled) return;
      try {
        runtime.state = (await (0, _cache.installed)(await artifact(cacheRoot))) ? 'ready' : 'stopped';
        runtime.error = undefined;
        runtime.errorCode = undefined;
      } catch (error) {
        runtime.state = 'failed';
        runtime.error = String(error.message).slice(0, 500);
        runtime.errorCode = (0, _policy.isBrowserRefusal)(error) ? error.code : undefined;
      }
    },
    prepare(runtime) {
      if (installing) {
        if (controller?.signal.aborted) retryFor = runtime;
        return;
      }
      const epoch = runtime.epoch;
      controller = new AbortController();
      const signal = controller.signal;
      runtime.state = 'preparing';
      runtime.error = undefined;
      runtime.errorCode = undefined;
      runtime.notify();
      installing = (async () => {
        const info = await artifact(cacheRoot);
        if (!(await (0, _cache.installed)(info))) {
          // Missing installer dependencies fail this managed service, not plugin/worker admission.
          const {
            acquireOwnerFileLock,
            pidExists,
            readLockOwner,
            releaseOwnerFileLock,
            takeOverOwnerFileLock
          } = await ((specifier) => new Promise((r) => r(`${specifier}`)).then((s) => jitiImport(s).then((m) => _interopRequireWildcard(m))))(
            (0, _nodeFs.existsSync)(packagedLock) ?
            packagedLock.href :
            (0, _nodeUrl.pathToFileURL)(_require.resolve('@agnes/system-node/owner-lock')).href);

          if (info.os === 'linux') await (0, _cache.linuxCacheDirectory)(info.base, true);else
          await (0, _promises.mkdir)(info.base, { recursive: true });
          const lock = owned(info.base, info.cache + '.lock');
          const owner = { pid: process.pid, token: (0, _nodeCrypto.randomUUID)() };
          while (!acquireOwnerFileLock(lock, owner)) {
            const held = readLockOwner(lock);
            if (held && !pidExists(held.pid)) {
              takeOverOwnerFileLock(lock, held.token);
              continue;
            }
            throw (0, _policy.failure)(
              'INSTALL_BUSY',
              held ?
              `Browser install lock ${lock} is held by process ${held.pid} (live or unknown). Retry after installation finishes; remove this lock manually only after confirming no installer is running.` :
              `Browser install lock ${lock} has no readable owner (possibly an old directory lock). Confirm no installer is running, then remove this lock manually and retry.`
            );
          }
          let staging;
          try {
            if (!(await (0, _cache.installed)(info))) {
              staging = owned(info.base, await (0, _promises.mkdtemp)(info.cache + '.tmp-'));
              const zip = owned(staging, (0, _nodePath.join)(staging, 'browser.zip'));
              const download = await fetchArchive(info.url, {
                signal: AbortSignal.any([signal, AbortSignal.timeout(300_000)])
              });
              if (!download.ok || !download.body)
              throw (0, _policy.failure)('DOWNLOAD_FAILED', 'Browser download failed: ' + download.status);
              const output = await (0, _promises.open)(zip, 'wx');
              const hash = (0, _nodeCrypto.createHash)('sha256');
              let bytes = 0;
              try {
                for await (const chunk of download.body) {
                  signal.throwIfAborted();
                  bytes += chunk.length;
                  if (bytes > info.size)
                  throw (0, _policy.failure)('INTEGRITY', 'Browser archive exceeded its reviewed size.');
                  hash.update(chunk);
                  await output.write(chunk);
                }
              } finally {
                await output.close();
              }
              if (bytes !== info.size || hash.digest('hex') !== info.sha256)
              throw (0, _policy.failure)('INTEGRITY', 'Browser archive checksum did not match the reviewed manifest.');
              signal.throwIfAborted();
              const unpacked = owned(staging, (0, _nodePath.join)(staging, 'unpacked'));
              await (0, _promises.mkdir)(unpacked, { mode: info.os === 'linux' ? 0o700 : 0o777 });
              await load().extractZip(zip, { dir: unpacked });
              signal.throwIfAborted();
              const executable = owned(unpacked, (0, _nodePath.join)(unpacked, info.relativeExecutable));
              owned(await (0, _promises.realpath)(unpacked), await (0, _promises.realpath)(executable));
              await (0, _promises.chmod)(executable, 0o755);
              await (0, _promises.writeFile)(
                (0, _nodePath.join)(unpacked, 'agnes-install.json'),
                JSON.stringify({ sha256: info.sha256, revision: info.revision }),
                { mode: info.os === 'linux' ? 0o600 : 0o666 }
              );
              await (0, _cache.installed)({ ...info, base: staging, cache: unpacked, executable });
              // An existing cache is not overwritten or deleted underneath another profile.
              if (!(await (0, _cache.installed)(info))) {
                signal.throwIfAborted();
                await (0, _promises.rename)(unpacked, info.cache);
              }
            }
          } finally {
            try {
              if (staging) await (0, _promises.rm)(owned(info.base, staging), { recursive: true, force: true });
            } finally {
              releaseOwnerFileLock(lock, owner.token);
            }
          }
        }
        runtime.guard(epoch);
        runtime.state = 'ready';
        runtime.error = undefined;
        runtime.notify();
      })().
      catch((error) => {
        if (runtime.enabled && epoch === runtime.epoch) {
          runtime.state = 'failed';
          runtime.error =
          error.code === 'INSTALL_BUSY' ? error.message : String(error.message).slice(0, 500);
          runtime.errorCode = (0, _policy.isBrowserRefusal)(error) ? error.code : undefined;
          runtime.notify();
        }
      }).
      finally(() => {
        installing = undefined;
        const next = retryFor;
        retryFor = undefined;
        if (next?.enabled && !next.closed) launcher.prepare(next);
      });
    },
    async launch() {
      const info = await artifact(cacheRoot);
      if (!(await (0, _cache.installed)(info)))
      throw (0, _policy.failure)(
        'PREPARING',
        'The browser plugin is preparing its runtime. Wait for the browser panel to become ready.'
      );
      const env = {};
      for (const name of [
      'SystemRoot',
      'WINDIR',
      'TEMP',
      'TMP',
      'USERPROFILE',
      'LOCALAPPDATA',
      'HOME',
      'TMPDIR',
      'PATH',
      'LANG'])

      if (process.env[name]) env[name] = process.env[name];
      return load().chromium.launch({
        executablePath: info.executable,
        headless: true,
        chromiumSandbox: true,
        // Headless screencasts use the native display density, not only context emulation.
        // Sound is played by the workbench. Use Chromium's internal output
        // clock instead of requiring a working backend speaker/driver. Unlike
        // AudioContext.sinkId, this also covers ordinary HTTP documents.
        args: [
        '--force-device-scale-factor=2',
        '--disable-audio-output',
        // In pinned Chromium, Windows shared-mode parameter discovery can
        // block before the fake output stream is selected. Use its fixed
        // 48 kHz/256-frame parameter path instead. Keep this paired with
        // disable-audio-output: no exclusive hardware stream is opened.
        ...((0, _nodeOs.platform)() === 'win32' ? ['--enable-exclusive-audio'] : [])],

        env,
        timeout: 30_000,
        handleSIGINT: false,
        handleSIGTERM: false,
        handleSIGHUP: false
      });
    },
    cancel() {
      retryFor = undefined;
      controller?.abort();
      return installing;
    }
  };
  return launcher;
} /* v9-4e2b32584e10d789 */
