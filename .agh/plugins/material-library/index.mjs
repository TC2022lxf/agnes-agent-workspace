import { readFileSync } from 'node:fs'
import { resolveWorkspaceRoot } from './lib/paths.mjs'
import {
  acceptMaterialUpload,
  createMaterialBundle,
  deleteMaterialBundle,
  getMaterialById,
  queryMaterials,
  readMaterialMediaChunk,
  scanMaterials,
} from './lib/store.mjs'

const PKG_MANIFEST = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'))

export function createMaterialLibraryPlugin() {
  return {
    apply(ctx) {
      if (!ctx.services?.register) return () => {}
      const caps = PKG_MANIFEST?.agnes?.plugins?.[0]?.capabilities?.services ?? []
      const capByName = Object.fromEntries(caps.map((s) => [s.name, s]))
      const rootOf = (sctx) => resolveWorkspaceRoot(sctx)
      const disposers = []

      disposers.push(
        ctx.services.register({
          ...capByName['materials.list'],
          async handler(input, sctx) {
            sctx.signal?.throwIfAborted?.()
            return queryMaterials(rootOf(sctx), input || {})
          },
        }),
      )

      disposers.push(
        ctx.services.register({
          ...capByName['materials.get'],
          async handler(input, sctx) {
            sctx.signal?.throwIfAborted?.()
            return getMaterialById(rootOf(sctx), input.id)
          },
        }),
      )

      disposers.push(
        ctx.services.register({
          ...capByName['materials.media'],
          async handler(input, sctx) {
            sctx.signal?.throwIfAborted?.()
            return readMaterialMediaChunk(rootOf(sctx), input)
          },
        }),
      )

      disposers.push(
        ctx.services.register({
          ...capByName['materials.upload'],
          async handler(input, sctx) {
            sctx.signal?.throwIfAborted?.()
            return acceptMaterialUpload(rootOf(sctx), input)
          },
        }),
      )

      disposers.push(
        ctx.services.register({
          ...capByName['materials.create'],
          async handler(input, sctx) {
            sctx.signal?.throwIfAborted?.()
            return createMaterialBundle(rootOf(sctx), input)
          },
        }),
      )

      disposers.push(
        ctx.services.register({
          ...capByName['materials.rescan'],
          async handler(_input, sctx) {
            sctx.signal?.throwIfAborted?.()
            const root = rootOf(sctx)
            await scanMaterials(root, { force: true })
            return queryMaterials(root, {})
          },
        }),
      )

      disposers.push(
        ctx.services.register({
          ...capByName['materials.delete'],
          async handler(input, sctx) {
            sctx.signal?.throwIfAborted?.()
            return deleteMaterialBundle(rootOf(sctx), input.id)
          },
        }),
      )

      return () => {
        for (const dispose of disposers) dispose?.()
      }
    },
  }
}

export const materialLibraryPlugin = createMaterialLibraryPlugin()
export const main = materialLibraryPlugin
