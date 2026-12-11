# `@agnes/design-view` — Design View (设计视图)

An official bundled UI plugin for Agnes Harness that provides a **generic visual image-editing workbench panel** («设计视图» / Design View) inspired by visual pin-and-annotate workflows (e.g. Manus Design View).

## Architectural Principle

- **Intent Compiler Only**: `@agnes/design-view` does not run a separate image-editing agent or bypass session permissions. Instead, it compiles spatial markers, user notes, and optional reference images into a structured user prompt (`ctx.session.commands.prompt(...)`) executed by the **main Agent**, preserving conversation memory, approvals, deliverables, cost tracking, and Trace provenance.
- **Generic & Decoupled**: Domain-free visual editing workbench with zero e-commerce, Listing, or SKU coupling.

## MVP Capabilities

1. **Lightweight Canvas Annotation**:
   - **Pin (`落点标记`)**: click anywhere on an image to drop sequential `#1`, `#2` markers.
   - **Box (`框选区域`)**: drag on the image to outline rectangular edit regions with `#1`, `#2` labels.
   - Normalized coordinate reporting (`x%`, `y%`, `w%`, `h%`) plus optional composited preview attachment so the main Agent accurately locates each mark while editing from the clean original asset.
2. **Per-Mark Instructions & Reference Images**:
   - Write targeted edit instructions per `#N` marker plus optional overall instructions.
   - Attach additional **reference images** either from the current session's image history or via local file upload.
3. **Version Strip & Before/After Compare**:
   - Browse raster images from the current session (`DeliverablesStore` + incoming workbench edits).
   - Toggle side-by-side **Compare (`对比`)** view to inspect changes across iterations.

## Future Roadmap (非 MVP 后续演进计划)

The following capabilities are intentionally outside MVP scope and recorded here for planned future iterations:

1. **OCR 文字提取与可编辑文本图层 (OCR Text Editing)**:
   - Detect and extract in-image text blocks into clickable/editable text overlays (font weight/copy replacement), similar to Manus Design View's text-layer mode.
2. **原生矢量与排版图层 (Vector & Typography Annotations)**:
   - Non-destructive arrows, shapes, alignment guides, color-picker swatches, and layout overlays.
3. **二值 Mask 局部重绘管线 (Binary Mask Inpainting Routing)**:
   - Export explicit alpha/binary masks alongside bounding coordinates for image tools/models that natively support mask-based inpainting.
4. **移动端长按与语音标记 (Touch & Voice Marking)**:
   - Mobile tap-and-hold gestures paired with voice-to-text annotation capture.
5. **垂直业务工作台复用 (Vertical Workbench Reuse, e.g. Listing / SKU)**:
   - Domain workbenches (such as an e-commerce Listing studio) can reuse `@agnes/design-view` via workbench navigation contracts while owning domain-specific concepts like **SKU appearance anchoring** and multi-image set orchestration in their own outer module, keeping `@agnes/design-view` clean and general-purpose.
