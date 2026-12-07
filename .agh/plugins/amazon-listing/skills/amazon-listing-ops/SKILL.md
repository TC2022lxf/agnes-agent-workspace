---
name: amazon-listing-ops
description: Use for Amazon US Listing creation, competitor-referenced generation, existing ASIN optimization, and compliance-driven revision loops. Enforces shared rules, conservative planned image policy, max 2 auto-fix rounds, and dual-format deliverables.
---

# Amazon US Listing Operations SOP

Follow this workflow whenever working on Amazon US Listing creation, optimization, or compliance auditing.

## 1. Ground Truth & Rules First (Single Source of Truth)
- Default marketplace is **US (`en-US`)**.
- Always call `listing_rules_get({ market: "US" })` at the beginning of a task. Never rely on memory for character limits, UTF-8 byte caps, or banned words.

## 2. Handle Any Input Shape Cleanly
1. **Zero-reference / brief idea**: Draft complete fields (`title`, 5 `bullets`, `description`, `searchTerms`, `technicalSpecs`, `imagePlans`), mark assumed attributes as `inferred` in `fieldSources`, and explicitly tell the user what was assumed.
2. **Competitor ASIN / Existing ASIN**: Call `ecom_asin_collect({ asin })`.
   - To start a **brand-new blank ASIN from an existing product's physical specs**, call `ecom_asin_collect({ asin, extractBlankFactsOnly: true })` so competitor brand and copywriting are stripped out.
   - If the ASIN is not in workspace fixtures, use `@agnes/browser` or `web_search` / `web_fetch` to gather public product facts.
3. **Pure product image input**: Read the image with `read`, extract product type, material, color, and key visible features, mark extracted vs inferred fields, and save a structured draft.
4. **Existing ASIN compliance audit**: Collect and save `revision = 1` as an unmodified baseline snapshot (`origin: "existing_asin_audit"`). **Do NOT mutate the original ASIN listing** until the user reviews the compliance report and approves changes.

## 3. Conservative Image Policy (CRITICAL)
- **Do NOT call `image_generate` by default.** Generating images takes time and quota.
- Always produce structured `images` entries with `status: "planned"` (complete prompt, composition, pure white `#FFFFFF` main-image requirements, and `>=1600x1600px` target).
- Invoke `@agnes-examples/image-generation` (`image_generate`) **ONLY** when the user explicitly states intent to generate images (e.g. "把图一起生成", "generate the product images too"). When generated, bind the workspace image path / `artifact://` reference back to the draft via `listing_apply_patch`.

## 4. Mandatory Compliance Audit & Max 2 Auto-Fix Rounds
After saving a new or updated draft with `listing_draft_save`:
1. Call `ecom_similar_search` to retrieve similar Amazon ASIN candidates.
2. Run all 4 read-only compliance checks **in parallel**:
   - `compliance_rules_check`
   - `compliance_similarity_check`
   - `compliance_ip_check`
   - `compliance_image_audit`
3. Call `compliance_audit_summary` to persist `compliance-report.json` and update draft status.
4. If `blockingCount > 0` during **new listing generation**:
   - Apply targeted fixes via `listing_apply_patch({ mode: "auto_fix", expectedRevision, patches })` (up to **2 rounds maximum**). Valid `target` paths are `title`, `bullets[0]`..`bullets[4]`, `description`, `searchTerms`, `images[0]`, `technicalSpecs`, `brand`, `price`, and `categoryBreadcrumb`.
   - Re-run the affected compliance checks + `compliance_audit_summary` after each round.
   - If `nextRequiredAction === "ESCALATE_TO_USER"` or round 2 still has blockers, **STOP IMMEDIATELY**. Do NOT claim compliance. Present the objective metrics, exact failing rules, and 2–3 concrete trade-off choices for the user to decide.

## 5. Dual-Format Deliverables
Before concluding, call `listing_render_deliverables({ draftId })` AND then call the built-in `present` tool with:
```json
{
  "files": [
    { "path": "ecom/drafts/<draftId>/listing-preview.md", "name": "listing-preview.md", "description": "Amazon US Listing Markdown Preview" },
    { "path": "ecom/drafts/<draftId>/amazon-preview.html", "name": "amazon-preview.html", "description": "Amazon US PDP HTML Preview" }
  ]
}
```
Deliver clickable paths to:
- `ecom/drafts/<draftId>/listing-preview.md` (strictly ordered Amazon PDP Markdown)
- `ecom/drafts/<draftId>/amazon-preview.html` (Amazon US PDP HTML UI preview)
- Plus a concise summary of `revisionHistory` diffs and any remaining warnings or user decisions.
