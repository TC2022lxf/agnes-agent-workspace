"use strict";Object.defineProperty(exports, "__esModule", { value: true });exports.installed = installed;exports.linuxCacheDirectory = linuxCacheDirectory;var _nodeFs = await jitiImport("node:fs");
var _promises = await jitiImport("node:fs/promises");
var _nodePath = await jitiImport("node:path");
var _policy = await jitiImport("./policy.mjs");

function invalidCache() {
  return (0, _policy.failure)(
    'CACHE_INVALID',
    'The browser cache is incomplete or not executable. Stop AGH instances sharing it, move the browser revision directory aside, then re-enable the plugin.'
  );
}

function unsafeCache() {
  return (0, _policy.failure)(
    'CACHE_UNSAFE',
    'The Linux browser cache must use real directories and files protected from other accounts. Use a private cache location and re-enable the plugin.'
  );
}

async function entryAt(path) {
  try {
    return await (0, _promises.lstat)(path);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

function trustedOwner(entry) {
  return entry.uid === 0 || entry.uid === process.geteuid();
}

async function linuxCacheDirectory(path, create = false, ancestor = false) {
  const parent = (0, _nodePath.dirname)(path);
  if (parent !== path && !(await linuxCacheDirectory(parent, create, true))) return false;
  let entry = await entryAt(path);
  if (!entry && create) {
    try {
      await (0, _promises.mkdir)(path, { mode: 0o700 });
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    entry = await (0, _promises.lstat)(path);
  }
  if (!entry) return false;
  // A trusted sticky parent such as /tmp protects the next, independently checked entry.
  if (
  !entry.isDirectory() ||
  !trustedOwner(entry) ||
  (entry.mode & 0o022) !== 0 && !(ancestor && (entry.mode & 0o1000) !== 0))

  throw unsafeCache();
  return true;
}

async function verifyLinuxTree(path, entry) {
  if (!trustedOwner(entry) || (entry.mode & 0o022) !== 0) throw unsafeCache();
  if (entry.isDirectory()) {
    for (const name of await (0, _promises.readdir)(path)) {
      const child = (0, _nodePath.join)(path, name);
      await verifyLinuxTree(child, await (0, _promises.lstat)(child));
    }
  } else if (!entry.isFile() || entry.nlink !== 1) throw unsafeCache();
}

async function installed(info) {
  if (info.os === 'linux' && !(await linuxCacheDirectory(info.base))) return false;
  const cache = await entryAt(info.cache);
  if (!cache) return false;
  try {
    if (info.os === 'linux') await verifyLinuxTree(info.cache, cache);
    if (!(await (0, _promises.stat)(info.cache)).isDirectory()) throw invalidCache();
    const markerPath = (0, _nodePath.join)(info.cache, 'agnes-install.json');
    const markerFile = await (0, _promises.stat)(markerPath);
    if (!markerFile.isFile() || markerFile.size > 4096) throw invalidCache();
    const marker = JSON.parse(await (0, _promises.readFile)(markerPath, 'utf8'));
    const executable = await (0, _promises.stat)(info.executable);
    if (marker?.sha256 !== info.sha256 || !executable.isFile() || executable.size === 0) throw invalidCache();
    await (0, _promises.access)(info.executable, _nodeFs.constants.X_OK);
    for (const file of info.runtimeFiles ?? []) {
      const path = (0, _nodePath.join)(info.cache, file.path);
      const entry = await (0, _promises.lstat)(path);
      if (!entry.isFile() || entry.size !== file.size) throw invalidCache();
      await (0, _promises.access)(path, file.executable ? _nodeFs.constants.R_OK | _nodeFs.constants.X_OK : _nodeFs.constants.R_OK);
    }
    return true;
  } catch (error) {
    if ((0, _policy.isBrowserRefusal)(error)) throw error;
    throw invalidCache();
  }
} /* v9-01c712d8be975e00 */
