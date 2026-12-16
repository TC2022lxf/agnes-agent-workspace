# Material Library Bundle Specification (v1)

This document defines the standardized on-disk structure for local materials in `@local/material-library`.

## 1. Directory Layout

All materials live under `<workspaceRoot>/materials/` (gitignored via `/materials/`):

```text
materials/
├── catalog.json                  # Auto-generated cache index (rebuilt automatically on directory change)
├── images/
│   └── <material-id>/
│       ├── material.json         # Required bundle metadata
│       ├── cover.<ext>           # Primary preview image (.png / .jpg / .jpeg / .webp / .avif)
│       ├── thumb.webp            # Optional thumbnail (<= 640px); auto-generated if missing
│       └── inputs/               # Optional input reference files
│           └── ref-01.<ext>
├── videos/
│   └── <material-id>/
│       ├── material.json         # Required bundle metadata
│       ├── cover.<ext>           # Poster image
│       ├── thumb.webp            # Optional thumbnail (<= 640px)
│       ├── video.mp4             # Primary video clip (.mp4 / .mov / .webm)
│       └── inputs/               # Optional reference images / first & last frame assets
│           └── ref-01.<ext>
└── listings/                     # Reserved directory for future Listing workbench materials
```

## 2. Drop-In Copy Paradigm

Every `<material-id>` folder is **100% self-contained**:
- All file references in `material.json` are **bundle-relative** (e.g. `cover.webp`, `video.mp4`, `inputs/ref-01.png`).
- Copying any `<material-id>` folder into `materials/images/` or `materials/videos/` from another machine or project works immediately — `materials.list` and `materials.rescan` compare directory signatures (folder names + `material.json` mtimes) and rebuild `materials/catalog.json` automatically.
- Even if a folder is dropped in with only an image/video and a minimal `material.json`, missing fields (`id`, `kind`, `title`, `cover`, `video`, `aspectRatio`) are inferred cleanly.

## 3. `material.json` Schema (v1)

```json
{
  "schemaVersion": 1,
  "id": "og-gi-1",
  "kind": "image",
  "title": "Blazing Amber Cyber Goggles Silhouette",
  "titleZh": "琥珀光影赛博护目镜剪影",
  "subtitle": "Fashion & Portrait · GPT Image 2.6",
  "category": "fashion-portrait",
  "categoryLabel": "时尚人像",
  "tags": ["fashion", "editorial", "gpt-image-2-6"],
  "source": {
    "provider": "opengame",
    "collection": "gpt-image-2-6",
    "label": "GPT Image 2.6",
    "originalId": "gi-1",
    "author": "@creator",
    "url": ""
  },
  "aspectRatio": 1.7778,
  "ratioLabel": "16:9",
  "durationSec": null,
  "resolution": "1080p",
  "cover": "cover.webp",
  "thumb": "thumb.webp",
  "video": null,
  "inputs": {
    "prompt": "...",
    "promptZh": "...",
    "mode": "reference",
    "referenceImages": ["inputs/ref-01.png"],
    "firstFrame": null,
    "lastFrame": null,
    "params": {
      "duration": 5,
      "ratio": "16:9",
      "resolution": "720p",
      "generateAudio": true,
      "model": "doubao-seedance-2-5-260628"
    }
  },
  "remixTarget": {
    "kind": "image",
    "plugin": "@local/canvas-studio",
    "action": "canvas-remix"
  },
  "createdAt": "2026-12-15T00:00:00.000Z",
  "updatedAt": "2026-12-15T00:00:00.000Z"
}
```

## 4. Extensible Kind & Remix Adapter Paradigm

- Frontend UI separates **Material Discovery** (`MaterialLibraryPage.jsx`) from **Kind & Remix Routing** (`src/registry.js` and `src/adapters/remix-adapters.js`).
- Registering a new kind (such as `listing` in the future) only requires adding its kind directory mapping in `lib/schema.mjs` and registering a kind descriptor + remix adapter in `src/registry.js`.
