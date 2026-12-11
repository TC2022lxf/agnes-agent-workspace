"use strict";Object.defineProperty(exports, "__esModule", { value: true });exports.sourceAdapters = void 0;exports.sourceKind = sourceKind;var _content = await jitiImport("./content.mjs");
var _github = await jitiImport("./github.mjs");
var _zip = await jitiImport("./zip.mjs");

const sourceAdapters = exports.sourceAdapters = Object.freeze({
  github: _github.github,
  async url(ctx, input) {
    const url = (0, _content.httpsURL)(input.source);
    if (/\.(zip|gz|tar|7z)(?:$|\/)/i.test(url.pathname))
    throw (0, _content.fail)('DOWNLOAD_ARCHIVE_LOCALLY', '远程压缩包请先下载到本地，再导入；不会绕过 AGH 公开网络保护。');
    const text = await (0, _content.publicText)(ctx, url.href);
    if (/^---\r?\n/.test(text)) {
      if (!input.name) throw (0, _content.fail)('SKILL_NAME_REQUIRED', '导入单个 Markdown 时请提供安装目录名 name。');
      return {
        name: input.name,
        files: (0, _content.checkedFiles)([{ path: 'SKILL.md', content: text }]),
        message: '单文件导入不包含文中链接的附属文件。'
      };
    }
    let manifest;
    try {
      manifest = JSON.parse(text);
    } catch {
      throw (0, _content.fail)('DIRECT_SKILL_OR_MANIFEST_REQUIRED');
    }
    if (manifest?.version !== 1 || typeof manifest.name !== 'string' || !Array.isArray(manifest.files))
    throw (0, _content.fail)('INVALID_SKILL_MANIFEST');
    return { name: input.name ?? manifest.name, files: (0, _content.checkedFiles)(manifest.files) };
  },
  async archive(ctx, input) {
    const path = (0, _content.localPath)(input.source, ctx.cwd);
    const stat = await ctx.fs.stat(path);
    if (stat.kind !== 'file' || stat.size > _content.LIMITS.archive) throw (0, _content.fail)('ARCHIVE_SIZE_OR_TYPE');
    ctx.signal.throwIfAborted();
    const bytes = await ctx.fs.read(path);
    if (bytes.length !== stat.size) throw (0, _content.fail)('SOURCE_CHANGED');
    return (0, _zip.archive)(bytes, input);
  },
  async local(ctx, input) {
    // No source scan here: the core asks before reading even outside the workspace.
    return { directory: (0, _content.localPath)(input.source, ctx.cwd) };
  }
});
function sourceKind(source) {
  if (/^https:\/\//i.test(source)) return (0, _content.httpsURL)(source).hostname === 'github.com' ? 'github' : 'url';
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(source)) throw (0, _content.fail)('PUBLIC_HTTPS_REQUIRED');
  return /\.zip$/i.test(source) ? 'archive' : 'local';
} /* v9-21e4ce41c551f236 */
