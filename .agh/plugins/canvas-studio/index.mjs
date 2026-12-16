import { readFileSync } from 'node:fs'
import { defineAgnesPlugin, defineTool, readOnlyTool, toolError, writeTool } from '@agnes/plugin-runtime'
import { Type } from '@sinclair/typebox'
import {
  assertSafeCanvasId,
  canvasFilePath,
  createContainedWorkspaceFs,
  createEmptyCanvas,
  discoverWorkspaceAssets,
  hydrateCanvasPreviews,
  importDraftIntoCanvas,
  importPathsIntoCanvas,
  listCanvases,
  MAX_ITEMS,
  normalizeItem,
  readAssetChunk,
  readCanvas,
  sanitizeSlug,
  saveUploadedFileToCanvas,
  syncEdgesFromItems,
  writeCanvas,
} from './lib/canvas-store.mjs'

const PKG_MANIFEST = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'))

const CanvasItemInputSchema = Type.Object(
  {
    id: Type.Optional(Type.String({ minLength: 1, maxLength: 80 })),
    kind: Type.Union([
      Type.Literal('image'),
      Type.Literal('html'),
      Type.Literal('note'),
      Type.Literal('group'),
    ]),
    title: Type.String({ minLength: 1, maxLength: 140 }),
    x: Type.Optional(Type.Number()),
    y: Type.Optional(Type.Number()),
    width: Type.Optional(Type.Number()),
    height: Type.Optional(Type.Number()),
    parentId: Type.Optional(Type.String({ minLength: 1, maxLength: 80 })),
    path: Type.Optional(Type.String({ minLength: 1, maxLength: 512 })),
    content: Type.Optional(Type.String({ maxLength: 32000 })),
    badge: Type.Optional(Type.String({ maxLength: 40 })),
    prompt: Type.Optional(Type.String({ maxLength: 4000 })),
    color: Type.Optional(Type.String({ maxLength: 32 })),
    sourceIds: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 80 }), { maxItems: 12 })),
  },
  { additionalProperties: false },
)

function resolveWorkspaceFs(ctx) {
  const workspaceRoot = ctx?.session?.workspaceRoot ?? ctx?.cwd
  if (!workspaceRoot) {
    throw new Error('E_WORKSPACE_REQUIRED: workspaceRoot is unavailable.')
  }
  return createContainedWorkspaceFs(workspaceRoot)
}

export const canvasListTool = defineTool({
  name: 'canvas_list',
  description: 'List all Canvas Studio workspaces in .agh/canvases/ plus discoverable Listing drafts and generated images.',
  parameters: Type.Object({}, { additionalProperties: false }),
  meta: { ...readOnlyTool, discoveryGroup: 'canvas-studio' },
  async execute(_args, ctx) {
    ctx.signal.throwIfAborted()
    const wfs = resolveWorkspaceFs(ctx)
    const [canvases, assets] = await Promise.all([listCanvases(wfs), discoverWorkspaceAssets(wfs)])
    const result = { canvases, assets }
    return {
      content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      structured: result,
    }
  },
})

export const canvasGetTool = defineTool({
  name: 'canvas_get',
  description: 'Read a Canvas Studio board (items, positions, groups, lineage edges, and viewport) by canvasId.',
  parameters: Type.Object(
    { canvasId: Type.String({ minLength: 1, maxLength: 64 }) },
    { additionalProperties: false },
  ),
  meta: { ...readOnlyTool, discoveryGroup: 'canvas-studio' },
  async execute(args, ctx) {
    ctx.signal.throwIfAborted()
    try {
      const wfs = resolveWorkspaceFs(ctx)
      const canvas = await readCanvas(wfs, assertSafeCanvasId(args.canvasId))
      return {
        content: [{ type: 'text', text: JSON.stringify(canvas, null, 2) }],
        structured: canvas,
      }
    } catch (err) {
      return toolError(err instanceof Error ? err.message : String(err))
    }
  },
})

export const canvasUpsertItemsTool = defineTool({
  name: 'canvas_upsert_items',
  description:
    'Add or update artboards (image, html, note, group) on a Canvas Studio board. Creates the board if it does not exist. Pass sourceIds to connect derived images/variants.',
  parameters: Type.Object(
    {
      canvasId: Type.String({ minLength: 1, maxLength: 64 }),
      title: Type.Optional(Type.String({ minLength: 1, maxLength: 120 })),
      items: Type.Array(CanvasItemInputSchema, { minItems: 1, maxItems: 30 }),
    },
    { additionalProperties: false },
  ),
  meta: { ...writeTool, discoveryGroup: 'canvas-studio' },
  async execute(args, ctx) {
    ctx.signal.throwIfAborted()
    try {
      const wfs = resolveWorkspaceFs(ctx)
      const canvasId = assertSafeCanvasId(args.canvasId)
      let canvas
      try {
        canvas = await readCanvas(wfs, canvasId)
      } catch {
        canvas = createEmptyCanvas(canvasId, args.title ?? canvasId)
      }

      const byId = new Map(canvas.items.map((it) => [it.id, it]))
      let cursorIdx = canvas.items.length
      for (const raw of args.items) {
        const normalized = normalizeItem(raw, cursorIdx++)
        const prev = byId.get(normalized.id)
        byId.set(normalized.id, prev ? { ...prev, ...normalized } : normalized)
      }
      const nextItems = [...byId.values()].slice(0, MAX_ITEMS)
      const saved = await writeCanvas(wfs, {
        ...canvas,
        title: args.title ?? canvas.title,
        revision: canvas.revision + 1,
        items: nextItems,
        edges: syncEdgesFromItems(nextItems, canvas.edges),
      })
      return {
        content: [{ type: 'text', text: JSON.stringify(saved, null, 2) }],
        structured: saved,
      }
    } catch (err) {
      return toolError(err instanceof Error ? err.message : String(err))
    }
  },
})

export const canvasRemoveItemsTool = defineTool({
  name: 'canvas_remove_items',
  description: 'Remove one or more artboard items from a Canvas Studio board by ID.',
  parameters: Type.Object(
    {
      canvasId: Type.String({ minLength: 1, maxLength: 64 }),
      itemIds: Type.Array(Type.String({ minLength: 1, maxLength: 80 }), { minItems: 1, maxItems: 50 }),
    },
    { additionalProperties: false },
  ),
  meta: { ...writeTool, discoveryGroup: 'canvas-studio' },
  async execute(args, ctx) {
    ctx.signal.throwIfAborted()
    try {
      const wfs = resolveWorkspaceFs(ctx)
      const canvas = await readCanvas(wfs, assertSafeCanvasId(args.canvasId))
      const drop = new Set(args.itemIds)
      const nextItems = canvas.items.filter((it) => !drop.has(it.id))
      const saved = await writeCanvas(wfs, {
        ...canvas,
        revision: canvas.revision + 1,
        items: nextItems,
        edges: syncEdgesFromItems(nextItems, canvas.edges),
      })
      return {
        content: [{ type: 'text', text: JSON.stringify(saved, null, 2) }],
        structured: saved,
      }
    } catch (err) {
      return toolError(err instanceof Error ? err.message : String(err))
    }
  },
})

export const canvasImportWorkspaceTool = defineTool({
  name: 'canvas_import_workspace',
  description:
    'Import an Amazon Listing draft (PDP HTML, copy, images, planned slots) and/or workspace image/HTML paths onto a Canvas Studio board with automatic layout.',
  parameters: Type.Object(
    {
      canvasId: Type.String({ minLength: 1, maxLength: 64 }),
      title: Type.Optional(Type.String({ minLength: 1, maxLength: 120 })),
      draftId: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
      paths: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 512 }), { maxItems: 24 })),
    },
    { additionalProperties: false },
  ),
  meta: { ...writeTool, discoveryGroup: 'canvas-studio' },
  async execute(args, ctx) {
    ctx.signal.throwIfAborted()
    try {
      const wfs = resolveWorkspaceFs(ctx)
      const canvasId = assertSafeCanvasId(args.canvasId)
      let canvas
      try {
        canvas = await readCanvas(wfs, canvasId)
      } catch {
        canvas = createEmptyCanvas(canvasId, args.title ?? canvasId)
      }
      if (args.draftId) {
        canvas = await importDraftIntoCanvas(wfs, canvas, args.draftId)
      }
      if (Array.isArray(args.paths) && args.paths.length > 0) {
        canvas = await importPathsIntoCanvas(wfs, canvas, args.paths)
      }
      const saved = await writeCanvas(wfs, canvas)
      return {
        content: [{ type: 'text', text: JSON.stringify(saved, null, 2) }],
        structured: saved,
      }
    } catch (err) {
      return toolError(err instanceof Error ? err.message : String(err))
    }
  },
})

function registerCanvasServices(ctx) {
  if (!ctx.services || typeof ctx.services.register !== 'function') return []
  const caps = PKG_MANIFEST?.agnes?.plugins?.[0]?.capabilities?.services ?? []
  const capByName = Object.fromEntries(caps.map((s) => [s.name, s]))
  const disposers = []

  const withHydrated = async (wfs, canvas) => {
    const previews = await hydrateCanvasPreviews(wfs, canvas)
    return { canvas, ...previews }
  }

  disposers.push(
    ctx.services.register({
      ...capByName['canvas.list'],
      async handler(_input, sctx) {
        sctx.signal.throwIfAborted()
        const wfs = resolveWorkspaceFs(sctx)
        const [canvases, assets] = await Promise.all([listCanvases(wfs), discoverWorkspaceAssets(wfs)])
        return { canvases, assets }
      },
    }),
  )

  disposers.push(
    ctx.services.register({
      ...capByName['canvas.read'],
      async handler(input, sctx) {
        sctx.signal.throwIfAborted()
        const wfs = resolveWorkspaceFs(sctx)
        const canvas = await readCanvas(wfs, assertSafeCanvasId(input.canvasId))
        return withHydrated(wfs, canvas)
      },
    }),
  )

  disposers.push(
    ctx.services.register({
      ...capByName['canvas.create'],
      async handler(input, sctx) {
        sctx.signal.throwIfAborted()
        const wfs = resolveWorkspaceFs(sctx)
        const rawId = input.canvasId || sanitizeSlug(input.title || input.importDraftId || 'canvas')
        const canvasId = assertSafeCanvasId(rawId)
        const boundSessionId =
          input.boundChatId || input.sessionId || sctx?.session?.id || sctx?.session?.sessionId
        let canvas = createEmptyCanvas(canvasId, input.title || canvasId, boundSessionId)
        if (input.importDraftId) {
          canvas = await importDraftIntoCanvas(wfs, canvas, input.importDraftId)
        }
        if (input.importGeneratedImages) {
          const assets = await discoverWorkspaceAssets(wfs)
          const paths = assets.generatedImages.map((g) => g.path)
          if (paths.length > 0) {
            canvas = await importPathsIntoCanvas(wfs, canvas, paths)
          }
        }
        if (Array.isArray(input.importPaths) && input.importPaths.length > 0) {
          canvas = await importPathsIntoCanvas(wfs, canvas, input.importPaths.slice(0, 8))
          const promptNote = typeof input.prompt === 'string' ? input.prompt.trim() : ''
          canvas = {
            ...canvas,
            items: canvas.items.map((item) =>
              item.kind === 'image'
                ? {
                    ...item,
                    badge: '素材参考',
                    ...(promptNote && !item.prompt ? { prompt: promptNote } : {}),
                  }
                : item,
            ),
          }
        }
        const saved = await writeCanvas(wfs, canvas)
        return withHydrated(wfs, saved)
      },
    }),
  )

  disposers.push(
    ctx.services.register({
      ...capByName['canvas.save'],
      async handler(input, sctx) {
        sctx.signal.throwIfAborted()
        const wfs = resolveWorkspaceFs(sctx)
        const canvasId = assertSafeCanvasId(input.canvasId)
        let existing
        try {
          existing = await readCanvas(wfs, canvasId)
        } catch {
          existing = createEmptyCanvas(canvasId, input.title ?? canvasId)
        }
        if (
          Number.isInteger(input.expectedRevision) &&
          existing.revision !== input.expectedRevision
        ) {
          throw new Error(
            `REVISION_CONFLICT: expected ${input.expectedRevision}, current is ${existing.revision}`,
          )
        }
        const nextItems = Array.isArray(input.items) ? input.items : existing.items
        const nextEdges = Array.isArray(input.edges) ? input.edges : existing.edges
        const saved = await writeCanvas(wfs, {
          ...existing,
          title: input.title ?? existing.title,
          sessionId: input.boundChatId ?? input.sessionId ?? existing.sessionId,
          viewport: input.viewport ?? existing.viewport,
          revision: existing.revision + 1,
          items: nextItems,
          edges: nextEdges,
        })
        return withHydrated(wfs, saved)
      },
    }),
  )

  disposers.push(
    ctx.services.register({
      ...capByName['canvas.delete'],
      async handler(input, sctx) {
        sctx.signal.throwIfAborted()
        const wfs = resolveWorkspaceFs(sctx)
        const canvasId = assertSafeCanvasId(input.canvasId)
        await wfs.remove(canvasFilePath(canvasId))
        await wfs.remove(`.agh/canvases/${canvasId}`)
        return { deleted: true, canvasId }
      },
    }),
  )

  disposers.push(
    ctx.services.register({
      ...capByName['canvas.import'],
      async handler(input, sctx) {
        sctx.signal.throwIfAborted()
        const wfs = resolveWorkspaceFs(sctx)
        const canvasId = assertSafeCanvasId(input.canvasId)
        let canvas = await readCanvas(wfs, canvasId)
        if (input.draftId) {
          canvas = await importDraftIntoCanvas(wfs, canvas, input.draftId)
        }
        if (Array.isArray(input.paths) && input.paths.length > 0) {
          canvas = await importPathsIntoCanvas(wfs, canvas, input.paths)
        }
        if (input.upload) {
          const uploaded = await saveUploadedFileToCanvas(wfs, canvas, input.upload)
          canvas = uploaded.canvas
        }
        const saved = await writeCanvas(wfs, canvas)
        return withHydrated(wfs, saved)
      },
    }),
  )

  disposers.push(
    ctx.services.register({
      ...capByName['canvas.asset'],
      async handler(input, sctx) {
        sctx.signal.throwIfAborted()
        const wfs = resolveWorkspaceFs(sctx)
        return readAssetChunk(wfs, {
          path: input.path,
          offset: input.offset,
          chunkBytes: input.chunkBytes,
          preview: input.preview === true,
        })
      },
    }),
  )

  return disposers
}

export const main = defineAgnesPlugin({
  name: 'local-canvas-studio',
  apply(ctx) {
    if (ctx.skills && typeof ctx.skills.register === 'function') {
      const body = readFileSync(new URL('./skills/canvas-studio-ops/SKILL.md', import.meta.url), 'utf8')
      ctx.skills.register({
        name: 'canvas-studio-ops',
        description:
          'Manage Stitch-style infinite canvas workspaces, arrange visual/HTML/note artboards, track image-to-image lineage, and import Listing drafts.',
        body,
      })
    }
    ctx.tools.register(canvasListTool)
    ctx.tools.register(canvasGetTool)
    ctx.tools.register(canvasUpsertItemsTool)
    ctx.tools.register(canvasRemoveItemsTool)
    ctx.tools.register(canvasImportWorkspaceTool)
    registerCanvasServices(ctx)
  },
})
