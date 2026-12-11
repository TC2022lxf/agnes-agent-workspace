---
name: canvas-studio-ops
description: Use when the user asks to arrange, compare, import, or iterate on visual assets, HTML previews, or notes in the Canvas Studio infinite canvas, or when a prompt originates from Canvas Studio selected artboards.
---

# Canvas Studio Operations

When working with the **Canvas Studio** (`@local/canvas-studio`) infinite canvas:

1. **Inspect before editing**: Call `canvas_get({ canvasId })` (or `canvas_list()`) to inspect existing artboards and positions so new items do not overlap existing ones.
2. **Adding generated images or HTML previews**:
   - After calling `image_generate` or rendering an HTML preview (such as `ecom/drafts/<draftId>/amazon-preview.html`), call `canvas_upsert_items` to place the new asset onto the active canvas.
   - If the new image was derived from selected canvas artboards (e.g., via `reference_images`), pass their IDs in `sourceIds` so Canvas Studio automatically draws the optional derivation lineage edge.
3. **Importing existing Listing drafts or generated images**:
   - Use `canvas_import_workspace({ canvasId, draftId })` to pull a Listing draft's PDP preview, key copy cards, and images onto the canvas in a clean grouped layout.
4. **Never fabricate file paths**: Only reference real workspace-relative paths that exist on disk.
