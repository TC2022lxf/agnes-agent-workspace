# Minimal Visual Handoff Protocol (`agnes.handoff.image-*.v1`)

Thin, zero-coupling cross-panel handoff contract between the **Amazon Listing Product Workbench** (`ecom.listing-workbench`) and an external **Visual Design Workbench** (default `design-view`, configurable via `client.publicConfig.visualWorkbenchPanelId`).

## Design Principles

1. **Zero code or store coupling**: Neither plugin imports the other's modules or shares runtime state.
2. **Single transport channel**: Native Agnes workbench navigation (`context.openPanel(panelId, selection)` / `workbenchNavigation.open(panelId, selection)`).
3. **Workspace-relative paths only**: Never pass raw base64 blobs, absolute host paths, or `..` traversals.
4. **Presentation-only selection**: Receiving a `selection` payload NEVER grants filesystem or service authority; each workbench reads/writes solely through its own authorized backend services.
5. **Opaque `returnTo.context`**: The Visual Design Workbench does not need to understand `draftId`, `slotIndex`, or Amazon rules—it only echoes `returnTo.context` verbatim on return.

---

## 1. Outbound Payload: Listing Workbench -> Visual Design Workbench

```ts
export interface ImageEditHandoffV1 {
  schema: 'agnes.handoff.image-edit.v1'
  requestId: string
  returnTo: {
    panelId: string // e.g. 'ecom.listing-workbench'
    label?: string  // e.g. 'Return to Listing Workbench · Main #1'
    context: Record<string, string | number>
    // Listing Workbench embeds: { draftId, slotIndex, expectedRevision }
  }
  asset: {
    path?: string   // Workspace-relative path if existing image, e.g. 'ecom/drafts/B0.../main.png'
    prompt?: string // Planned prompt if no image exists yet
    role?: string   // 'main' | 'secondary'
  }
  hints?: {
    minLongestSidePx?: number        // e.g. 1600
    aspectRatioRange?: [number, number] // e.g. [0.8, 1.25]
    requirePureWhiteBg?: boolean     // true for Amazon main image
    notes?: string[]                 // Human-readable guardrails
  }
}
```

---

## 2. Inbound Payload: Visual Design Workbench -> Listing Workbench

```ts
export interface ImageResultHandoffV1 {
  schema: 'agnes.handoff.image-result.v1'
  requestId: string
  context: Record<string, string | number> // Exact opaque echo of returnTo.context
  result: {
    path: string                       // Workspace-relative path of the finalized image
    status: 'generated' | 'uploaded'
    width?: number
    height?: number
    prompt?: string
  }
}
```

Upon receiving `agnes.handoff.image-result.v1`, the Listing Workbench:
1. Validates `schema`, `requestId`, `context.draftId`, `context.slotIndex`, and `result.path` (rejecting absolute paths, `..`, NUL, backslash drive prefixes).
2. Runs an immediate deterministic pixel compliance check (`listing.draft.check`) on `result.path` (PNG/JPEG resolution, aspect ratio, pure-white `#FFFFFF` border ratio for `main` slot).
3. Shows an explicit **Incoming Handoff Review Banner** with pixel check results and lets the user confirm binding into `images[slotIndex]` via `listing.draft.patch` (`mode: 'user_edit'`).

---

## 3. Three-Tier Compatibility Matrix

| Tier | Visual Workbench State | Behavior |
| :--- | :--- | :--- |
| **L2 (Full Round-Trip)** | Visual Workbench installed & implements `v1` | One-click jump with `asset` + `hints` -> click "Apply back" -> auto-return, pixel compliance check, and bind to slot |
| **L1 (One-Way / Manual)** | Visual Workbench installed without `returnTo` echo | Opens Visual Workbench with `asset` -> user saves image in workspace -> uses L1 "Bind workspace image path" input in Listing Workbench |
| **L0 (Standalone Fallback)** | Visual Workbench absent (`openPanel` returns `false`) | Gracefully reports L0 mode; keeps inline Prompt/Alt editing and offers an explicit user-confirmed "Ask Agent to Generate This Slot" action (respecting conservative image policy) |
