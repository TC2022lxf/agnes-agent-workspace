---
name: amazon-listing-ops
description: Use for Amazon US Listing creation, competitor-referenced generation, existing ASIN optimization, and compliance-driven revision loops. Enforces two-tier shared rules (Tier-1 Official + EPA + Tier-2 Personal SOP), brief.json user context sync, conservative planned image policy, max 2 auto-fix rounds, and dual-format deliverables.
---

# Amazon US Listing Operations SOP

Follow this workflow whenever working on Amazon US Listing creation, optimization, or compliance auditing.

## 0. 输出语言与防误触发规范（强制）
- **输出语言规范（强制）**：所有面向用户的说明、追问清单、竞品分析表、合规报告解读、修改摘要与升级选项必须使用**简体中文**；仅亚马逊美国站待上架的 Listing 文案字段（`title`、`highlights`、`bullets`、`description`、`searchTerms`、`alt`、`prompt`）保持地道美式英语（`en-US`）。
- **触发边界（防误触发）**：仅当用户明确提出亚马逊 Listing 创作、优化、合规审计或草稿修改需求时才调用 `listing_*` / `compliance_*` 工具；普通闲聊、水壶保养清洗问答或泛跨境电商趋势讨论严禁误建草稿或误跑规则检测，直接用简体中文正常回答即可。

## 1. Ground Truth & Two-Tier Rules First
- Default marketplace is **US (`en-US`)**.
- Always call `listing_rules_get({ market: "US" })` at the beginning of a task. Never rely on memory for character limits, UTF-8 byte caps, EPA banned words, or personal SOP targets.
- Rules are layered cleanly:
  1. **Tier 1 (`official`)**: `ecom/rules/us-listing-rules.json` — Amazon US hard limits + EPA/Health G1–G3 rules + main-image white background (`A+` images have no structural rules). Always wins on conflict.
  2. **Tier 2 (`personal`)**: `ecom/rules/personal-preferences.json` — Default SOP style/structure targets (title 60–75 + highlights 100–125, 5 URL roots before colon, bullets 280–350, description 1700–2000 4-paragraph plain text, Natural Professional, personal banned words).
- If the user asks to add/remove personal banned words or update personal preferences, call `listing_preferences_update` directly instead of hand-editing unrelated files.

## 2. Three-Tier Input Intake & Graceful Degradation
Classify the user's input immediately, **never interrogate across multiple turns**, and persist user context via `listing_brief_save({ draftId, ... })` before/alongside saving the draft:

1. **Full SOP Input** (product specs + competitor ASINs + designated keywords/pool + Alexa Q&A Q1–Q5):
   - Execute full Steps 1–4 using the progressive reference guides in `references/`.
2. **Partial Input (Guided Ask-Once)**:
   - Extract all provided facts first, then ask **one** concise batch question listing missing optional items (`brand & market`, `1–3 competitor ASINs`, `designated keywords / keyword pool`, `Alexa Q&A / review pain points`, `ad-hoc preferences`), explicitly telling the user: **"Reply '直接发挥' / 'go ahead' if you want me to proceed without these."**
3. **Free-Play / Minimal Input / Image-Only**:
   - Proceed immediately without blocking. Record `missingDataPolicy` and `fieldSources` (`user` / `scraped` / `inferred`) in `brief.json` and the draft.
   - **Never fabricate hard unverifiable specs** (e.g., waterproof rating, battery runtime, exact material grade) if absent; mark placeholders as `[待确认参数]` and list them for confirmation at delivery.
   - If the user did not supply designated keywords or Alexa Q&A, omit those assertions instead of inventing fake Q&A citations; designated-keyword compliance checks automatically skip when absent.
4. **Existing ASIN / Competitor Facts**:
   - Call `ecom_asin_collect({ asin })` (or `{ asin, extractBlankFactsOnly: true }` for 0→1 blank generation).
   - For `existing_asin_audit`, save `revision = 1` as an unmodified baseline snapshot and **do NOT mutate the original listing** until the user approves changes.
5. **Ad-hoc User Preferences Sync**:
   - Whenever the user states temporary preferences or mid-conversation instructions (e.g., "emphasize travel portability, avoid camping jargon"), immediately update `brief.json` (`sessionPreferences`) via `listing_brief_save` so the independent compliance auditor shares the exact user context.

## 3. Staged SOP Execution (Progressive Disclosure)
Read only the reference guide needed for the active stage under `references/`:
- EPA/Health G1–G3 Principles & Safe Replacements: `references/epa-g1-g3.md`
- Step 1 (Competitor Matrix, Opportunity Tiers, S①SPPS² Persona, Alexa Q&A Mapping): `references/step1-research-spps.md`
- Step 2 (Title 60–75 + Highlights 100–125, 5 URL Roots, 3 Variants A/B/C): `references/step2-title-highlights.md`
- Step 3 (5 Bullets 280–350, 5 Distinct Keyword Techniques, Search Terms): `references/step3-bullets-st.md`
- Step 4 (Long Description 1700–2000 4-Paragraph Plain Text & Cross-Module Consistency): `references/step4-description-final.md`

After each stage (G5 per-step self-check), rely on deterministic tools (`compliance_rules_check` / `listing_draft_save`) for exact character/byte/G2 word scanning rather than mental counting.

## 4. Conservative Image Policy (CRITICAL)
- **Do NOT call `image_generate` by default.** Generating images takes time and quota.
- Always produce structured `images` entries with `status: "planned"` (complete prompt, composition, pure white `#FFFFFF` main-image requirements, and `>=1600x1600px` target). For A+ content slots, use `role: "a_plus"`.
- Invoke `@agnes-examples/image-generation` (`image_generate`) **ONLY** when the user explicitly states intent to generate images (e.g. "把图一起生成", "generate the product images too"). Bind generated paths back via `listing_apply_patch`.

## 5. Mandatory Two-Layer Compliance Audit & Max 2 Auto-Fix Rounds
After saving a draft with `listing_draft_save` (and ensuring `brief.json` is saved via `listing_brief_save`):
1. Call `ecom_similar_search` if competitor candidates are needed.
2. Run read-only compliance checks **in parallel**:
   - `compliance_rules_check({ draftId })` (Tier-1 Official + EPA + Tier-2 Personal + Task Brief keywords)
   - `compliance_similarity_check({ draftId, candidates })`
   - `compliance_ip_check({ draftId })`
   - `compliance_image_audit({ draftId })`
   - `compliance_subjective_audit({ draftId })` (Independent L2 Auditor holding shared rules + `brief.json`)
3. Call `compliance_audit_summary({ draftId, similarityReport, ipReport, imageReport, subjectiveReport })` to persist `compliance-report.json`.
4. If `blockingCount > 0` during **new listing generation**:
   - For EPA G2 violations (G4 rule), **regenerate the entire affected segment** using G3 safe physical/material directions—never blindly delete words.
   - Apply targeted fixes via `listing_apply_patch({ mode: "auto_fix", expectedRevision, patches })` (up to **2 rounds maximum**).
   - If a user-designated keyword conflicts with Tier-1 EPA (`BRIEF_KEYWORD_EPA_CONFLICT`), or `nextRequiredAction === "ESCALATE_TO_USER"`, or round 2 still has blockers, **STOP IMMEDIATELY**. Do NOT claim compliance and do NOT silently drop user keywords. Present the conflict/metrics and 2–3 concrete trade-off options for the user.

## 6. Dual-Format Deliverables
Before concluding, call `listing_render_deliverables({ draftId })` AND then call the built-in `present` tool with:
```json
{
  "files": [
    { "path": "ecom/drafts/<draftId>/listing-preview.md", "name": "listing-preview.md", "description": "Amazon US Listing Markdown Preview" },
    { "path": "ecom/drafts/<draftId>/amazon-preview.html", "name": "amazon-preview.html", "description": "Amazon US PDP HTML Preview" }
  ]
}
```
Deliver clickable paths to `listing-preview.md`, `amazon-preview.html`, `revisionHistory` diffs, unconfirmed `[待确认参数]` (if any), and remaining warnings/user decisions.
