"use strict";Object.defineProperty(exports, "__esModule", { value: true });exports.main = exports.canvasUpsertItemsTool = exports.canvasRemoveItemsTool = exports.canvasListTool = exports.canvasImportWorkspaceTool = exports.canvasGetTool = void 0;var _nodeFs = await jitiImport("node:fs");
var _pluginRuntime = await jitiImport("@agnes/plugin-runtime");
var _typebox = await jitiImport("@sinclair/typebox");
var _canvasStore = await jitiImport("./lib/canvas-store.mjs");



















const PKG_MANIFEST = JSON.parse((0, _nodeFs.readFileSync)(new URL('./package.json', "file:///D:/agnes-agent-workspace/ecom/samples/canvas-live-runtime-20261209/data/profiles/local-dev/packages/.runtime-snapshots/sha256-596acc14c4ed8b75841a16c5ce3bfa29297fd470337d5aff625abf7153b042d7/index.mjs"), 'utf8'));

const CanvasItemInputSchema = _typebox.Type.Object(
  {
    id: _typebox.Type.Optional(_typebox.Type.String({ minLength: 1, maxLength: 80 })),
    kind: _typebox.Type.Union([
    _typebox.Type.Literal('image'),
    _typebox.Type.Literal('html'),
    _typebox.Type.Literal('note'),
    _typebox.Type.Literal('group')]
    ),
    title: _typebox.Type.String({ minLength: 1, maxLength: 140 }),
    x: _typebox.Type.Optional(_typebox.Type.Number()),
    y: _typebox.Type.Optional(_typebox.Type.Number()),
    width: _typebox.Type.Optional(_typebox.Type.Number()),
    height: _typebox.Type.Optional(_typebox.Type.Number()),
    parentId: _typebox.Type.Optional(_typebox.Type.String({ minLength: 1, maxLength: 80 })),
    path: _typebox.Type.Optional(_typebox.Type.String({ minLength: 1, maxLength: 512 })),
    content: _typebox.Type.Optional(_typebox.Type.String({ maxLength: 32000 })),
    badge: _typebox.Type.Optional(_typebox.Type.String({ maxLength: 40 })),
    prompt: _typebox.Type.Optional(_typebox.Type.String({ maxLength: 4000 })),
    color: _typebox.Type.Optional(_typebox.Type.String({ maxLength: 32 })),
    sourceIds: _typebox.Type.Optional(_typebox.Type.Array(_typebox.Type.String({ minLength: 1, maxLength: 80 }), { maxItems: 12 }))
  },
  { additionalProperties: false }
);

function resolveWorkspaceFs(ctx) {
  const workspaceRoot = ctx?.session?.workspaceRoot ?? ctx?.cwd;
  if (!workspaceRoot) {
    throw new Error('E_WORKSPACE_REQUIRED: workspaceRoot is unavailable.');
  }
  return (0, _canvasStore.createContainedWorkspaceFs)(workspaceRoot);
}

const canvasListTool = exports.canvasListTool = (0, _pluginRuntime.defineTool)({
  name: 'canvas_list',
  description: 'List all Canvas Studio workspaces in .agh/canvases/ plus discoverable Listing drafts and generated images.',
  parameters: _typebox.Type.Object({}, { additionalProperties: false }),
  meta: { ..._pluginRuntime.readOnlyTool, discoveryGroup: 'canvas-studio' },
  async execute(_args, ctx) {
    ctx.signal.throwIfAborted();
    const wfs = resolveWorkspaceFs(ctx);
    const [canvases, assets] = await Promise.all([(0, _canvasStore.listCanvases)(wfs), (0, _canvasStore.discoverWorkspaceAssets)(wfs)]);
    const result = { canvases, assets };
    return {
      content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      structured: result
    };
  }
});

const canvasGetTool = exports.canvasGetTool = (0, _pluginRuntime.defineTool)({
  name: 'canvas_get',
  description: 'Read a Canvas Studio board (items, positions, groups, lineage edges, and viewport) by canvasId.',
  parameters: _typebox.Type.Object(
    { canvasId: _typebox.Type.String({ minLength: 1, maxLength: 64 }) },
    { additionalProperties: false }
  ),
  meta: { ..._pluginRuntime.readOnlyTool, discoveryGroup: 'canvas-studio' },
  async execute(args, ctx) {
    ctx.signal.throwIfAborted();
    try {
      const wfs = resolveWorkspaceFs(ctx);
      const canvas = await (0, _canvasStore.readCanvas)(wfs, (0, _canvasStore.assertSafeCanvasId)(args.canvasId));
      return {
        content: [{ type: 'text', text: JSON.stringify(canvas, null, 2) }],
        structured: canvas
      };
    } catch (err) {
      return (0, _pluginRuntime.toolError)(err instanceof Error ? err.message : String(err));
    }
  }
});

const canvasUpsertItemsTool = exports.canvasUpsertItemsTool = (0, _pluginRuntime.defineTool)({
  name: 'canvas_upsert_items',
  description:
  'Add or update artboards (image, html, note, group) on a Canvas Studio board. Creates the board if it does not exist. Pass sourceIds to connect derived images/variants.',
  parameters: _typebox.Type.Object(
    {
      canvasId: _typebox.Type.String({ minLength: 1, maxLength: 64 }),
      title: _typebox.Type.Optional(_typebox.Type.String({ minLength: 1, maxLength: 120 })),
      items: _typebox.Type.Array(CanvasItemInputSchema, { minItems: 1, maxItems: 30 })
    },
    { additionalProperties: false }
  ),
  meta: { ..._pluginRuntime.writeTool, discoveryGroup: 'canvas-studio' },
  async execute(args, ctx) {
    ctx.signal.throwIfAborted();
    try {
      const wfs = resolveWorkspaceFs(ctx);
      const canvasId = (0, _canvasStore.assertSafeCanvasId)(args.canvasId);
      let canvas;
      try {
        canvas = await (0, _canvasStore.readCanvas)(wfs, canvasId);
      } catch {
        canvas = (0, _canvasStore.createEmptyCanvas)(canvasId, args.title ?? canvasId);
      }

      const byId = new Map(canvas.items.map((it) => [it.id, it]));
      let cursorIdx = canvas.items.length;
      for (const raw of args.items) {
        const normalized = (0, _canvasStore.normalizeItem)(raw, cursorIdx++);
        const prev = byId.get(normalized.id);
        byId.set(normalized.id, prev ? { ...prev, ...normalized } : normalized);
      }
      const nextItems = [...byId.values()].slice(0, _canvasStore.MAX_ITEMS);
      const saved = await (0, _canvasStore.writeCanvas)(wfs, {
        ...canvas,
        title: args.title ?? canvas.title,
        revision: canvas.revision + 1,
        items: nextItems,
        edges: (0, _canvasStore.syncEdgesFromItems)(nextItems, canvas.edges)
      });
      return {
        content: [{ type: 'text', text: JSON.stringify(saved, null, 2) }],
        structured: saved
      };
    } catch (err) {
      return (0, _pluginRuntime.toolError)(err instanceof Error ? err.message : String(err));
    }
  }
});

const canvasRemoveItemsTool = exports.canvasRemoveItemsTool = (0, _pluginRuntime.defineTool)({
  name: 'canvas_remove_items',
  description: 'Remove one or more artboard items from a Canvas Studio board by ID.',
  parameters: _typebox.Type.Object(
    {
      canvasId: _typebox.Type.String({ minLength: 1, maxLength: 64 }),
      itemIds: _typebox.Type.Array(_typebox.Type.String({ minLength: 1, maxLength: 80 }), { minItems: 1, maxItems: 50 })
    },
    { additionalProperties: false }
  ),
  meta: { ..._pluginRuntime.writeTool, discoveryGroup: 'canvas-studio' },
  async execute(args, ctx) {
    ctx.signal.throwIfAborted();
    try {
      const wfs = resolveWorkspaceFs(ctx);
      const canvas = await (0, _canvasStore.readCanvas)(wfs, (0, _canvasStore.assertSafeCanvasId)(args.canvasId));
      const drop = new Set(args.itemIds);
      const nextItems = canvas.items.filter((it) => !drop.has(it.id));
      const saved = await (0, _canvasStore.writeCanvas)(wfs, {
        ...canvas,
        revision: canvas.revision + 1,
        items: nextItems,
        edges: (0, _canvasStore.syncEdgesFromItems)(nextItems, canvas.edges)
      });
      return {
        content: [{ type: 'text', text: JSON.stringify(saved, null, 2) }],
        structured: saved
      };
    } catch (err) {
      return (0, _pluginRuntime.toolError)(err instanceof Error ? err.message : String(err));
    }
  }
});

const canvasImportWorkspaceTool = exports.canvasImportWorkspaceTool = (0, _pluginRuntime.defineTool)({
  name: 'canvas_import_workspace',
  description:
  'Import an Amazon Listing draft (PDP HTML, copy, images, planned slots) and/or workspace image/HTML paths onto a Canvas Studio board with automatic layout.',
  parameters: _typebox.Type.Object(
    {
      canvasId: _typebox.Type.String({ minLength: 1, maxLength: 64 }),
      title: _typebox.Type.Optional(_typebox.Type.String({ minLength: 1, maxLength: 120 })),
      draftId: _typebox.Type.Optional(_typebox.Type.String({ minLength: 1, maxLength: 64 })),
      paths: _typebox.Type.Optional(_typebox.Type.Array(_typebox.Type.String({ minLength: 1, maxLength: 512 }), { maxItems: 24 }))
    },
    { additionalProperties: false }
  ),
  meta: { ..._pluginRuntime.writeTool, discoveryGroup: 'canvas-studio' },
  async execute(args, ctx) {
    ctx.signal.throwIfAborted();
    try {
      const wfs = resolveWorkspaceFs(ctx);
      const canvasId = (0, _canvasStore.assertSafeCanvasId)(args.canvasId);
      let canvas;
      try {
        canvas = await (0, _canvasStore.readCanvas)(wfs, canvasId);
      } catch {
        canvas = (0, _canvasStore.createEmptyCanvas)(canvasId, args.title ?? canvasId);
      }
      if (args.draftId) {
        canvas = await (0, _canvasStore.importDraftIntoCanvas)(wfs, canvas, args.draftId);
      }
      if (Array.isArray(args.paths) && args.paths.length > 0) {
        canvas = await (0, _canvasStore.importPathsIntoCanvas)(wfs, canvas, args.paths);
      }
      const saved = await (0, _canvasStore.writeCanvas)(wfs, canvas);
      return {
        content: [{ type: 'text', text: JSON.stringify(saved, null, 2) }],
        structured: saved
      };
    } catch (err) {
      return (0, _pluginRuntime.toolError)(err instanceof Error ? err.message : String(err));
    }
  }
});

function registerCanvasServices(ctx) {
  if (!ctx.services || typeof ctx.services.register !== 'function') return [];
  const caps = PKG_MANIFEST?.agnes?.plugins?.[0]?.capabilities?.services ?? [];
  const capByName = Object.fromEntries(caps.map((s) => [s.name, s]));
  const disposers = [];

  const withHydrated = async (wfs, canvas) => {
    const previews = await (0, _canvasStore.hydrateCanvasPreviews)(wfs, canvas);
    return { canvas, ...previews };
  };

  disposers.push(
    ctx.services.register({
      ...capByName['canvas.list'],
      async handler(_input, sctx) {
        sctx.signal.throwIfAborted();
        const wfs = resolveWorkspaceFs(sctx);
        const [canvases, assets] = await Promise.all([(0, _canvasStore.listCanvases)(wfs), (0, _canvasStore.discoverWorkspaceAssets)(wfs)]);
        return { canvases, assets };
      }
    })
  );

  disposers.push(
    ctx.services.register({
      ...capByName['canvas.read'],
      async handler(input, sctx) {
        sctx.signal.throwIfAborted();
        const wfs = resolveWorkspaceFs(sctx);
        const canvas = await (0, _canvasStore.readCanvas)(wfs, (0, _canvasStore.assertSafeCanvasId)(input.canvasId));
        return withHydrated(wfs, canvas);
      }
    })
  );

  disposers.push(
    ctx.services.register({
      ...capByName['canvas.create'],
      async handler(input, sctx) {
        sctx.signal.throwIfAborted();
        const wfs = resolveWorkspaceFs(sctx);
        const rawId = input.canvasId || (0, _canvasStore.sanitizeSlug)(input.title || input.importDraftId || 'canvas');
        const canvasId = (0, _canvasStore.assertSafeCanvasId)(rawId);
        let canvas = (0, _canvasStore.createEmptyCanvas)(canvasId, input.title || canvasId);
        if (input.importDraftId) {
          canvas = await (0, _canvasStore.importDraftIntoCanvas)(wfs, canvas, input.importDraftId);
        }
        if (input.importGeneratedImages) {
          const assets = await (0, _canvasStore.discoverWorkspaceAssets)(wfs);
          const paths = assets.generatedImages.map((g) => g.path);
          if (paths.length > 0) {
            canvas = await (0, _canvasStore.importPathsIntoCanvas)(wfs, canvas, paths);
          }
        }
        const saved = await (0, _canvasStore.writeCanvas)(wfs, canvas);
        return withHydrated(wfs, saved);
      }
    })
  );

  disposers.push(
    ctx.services.register({
      ...capByName['canvas.save'],
      async handler(input, sctx) {
        sctx.signal.throwIfAborted();
        const wfs = resolveWorkspaceFs(sctx);
        const canvasId = (0, _canvasStore.assertSafeCanvasId)(input.canvasId);
        let existing;
        try {
          existing = await (0, _canvasStore.readCanvas)(wfs, canvasId);
        } catch {
          existing = (0, _canvasStore.createEmptyCanvas)(canvasId, input.title ?? canvasId);
        }
        if (
        Number.isInteger(input.expectedRevision) &&
        existing.revision !== input.expectedRevision)
        {
          throw new Error(
            `REVISION_CONFLICT: expected ${input.expectedRevision}, current is ${existing.revision}`
          );
        }
        const nextItems = Array.isArray(input.items) ? input.items : existing.items;
        const nextEdges = Array.isArray(input.edges) ? input.edges : existing.edges;
        const saved = await (0, _canvasStore.writeCanvas)(wfs, {
          ...existing,
          title: input.title ?? existing.title,
          viewport: input.viewport ?? existing.viewport,
          revision: existing.revision + 1,
          items: nextItems,
          edges: nextEdges
        });
        return withHydrated(wfs, saved);
      }
    })
  );

  disposers.push(
    ctx.services.register({
      ...capByName['canvas.delete'],
      async handler(input, sctx) {
        sctx.signal.throwIfAborted();
        const wfs = resolveWorkspaceFs(sctx);
        const canvasId = (0, _canvasStore.assertSafeCanvasId)(input.canvasId);
        await wfs.remove((0, _canvasStore.canvasFilePath)(canvasId));
        await wfs.remove(`.agh/canvases/${canvasId}`);
        return { deleted: true, canvasId };
      }
    })
  );

  disposers.push(
    ctx.services.register({
      ...capByName['canvas.import'],
      async handler(input, sctx) {
        sctx.signal.throwIfAborted();
        const wfs = resolveWorkspaceFs(sctx);
        const canvasId = (0, _canvasStore.assertSafeCanvasId)(input.canvasId);
        let canvas = await (0, _canvasStore.readCanvas)(wfs, canvasId);
        if (input.draftId) {
          canvas = await (0, _canvasStore.importDraftIntoCanvas)(wfs, canvas, input.draftId);
        }
        if (Array.isArray(input.paths) && input.paths.length > 0) {
          canvas = await (0, _canvasStore.importPathsIntoCanvas)(wfs, canvas, input.paths);
        }
        if (input.upload) {
          const uploaded = await (0, _canvasStore.saveUploadedFileToCanvas)(wfs, canvas, input.upload);
          canvas = uploaded.canvas;
        }
        const saved = await (0, _canvasStore.writeCanvas)(wfs, canvas);
        return withHydrated(wfs, saved);
      }
    })
  );

  disposers.push(
    ctx.services.register({
      ...capByName['canvas.asset'],
      async handler(input, sctx) {
        sctx.signal.throwIfAborted();
        const wfs = resolveWorkspaceFs(sctx);
        return (0, _canvasStore.readAssetChunk)(wfs, {
          path: input.path,
          offset: input.offset,
          chunkBytes: input.chunkBytes
        });
      }
    })
  );

  return disposers;
}

const main = exports.main = (0, _pluginRuntime.defineAgnesPlugin)({
  name: 'local-canvas-studio',
  apply(ctx) {
    if (ctx.skills && typeof ctx.skills.register === 'function') {
      const body = (0, _nodeFs.readFileSync)(new URL('./skills/canvas-studio-ops/SKILL.md', "file:///D:/agnes-agent-workspace/ecom/samples/canvas-live-runtime-20261209/data/profiles/local-dev/packages/.runtime-snapshots/sha256-596acc14c4ed8b75841a16c5ce3bfa29297fd470337d5aff625abf7153b042d7/index.mjs"), 'utf8');
      ctx.skills.register({
        name: 'canvas-studio-ops',
        description:
        'Manage Stitch-style infinite canvas workspaces, arrange visual/HTML/note artboards, track image-to-image lineage, and import Listing drafts.',
        body
      });
    }
    ctx.tools.register(canvasListTool);
    ctx.tools.register(canvasGetTool);
    ctx.tools.register(canvasUpsertItemsTool);
    ctx.tools.register(canvasRemoveItemsTool);
    ctx.tools.register(canvasImportWorkspaceTool);
    registerCanvasServices(ctx);
  }
}); /* v9-999c4cae0317ded9 */
