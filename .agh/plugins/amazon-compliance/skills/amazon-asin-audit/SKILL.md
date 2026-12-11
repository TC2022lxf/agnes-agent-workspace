---
name: amazon-asin-audit
description: Product ASIN duplicate-listing and compliance audit SOP. Handles both two-ASIN direct comparison and single-ASIN marketplace/category Top-1 retrieval, prioritized strictly by Main Image > Secondary Images > Text/Attributes (warning only), with reserved IP audit slot.
---

# Product ASIN Violation & Duplicate Audit SOP

Use this workflow whenever a user asks whether a product ASIN has duplicate-listing or ASIN-level violations.

## 0. 输出语言与防误触发规范（强制）
- **输出语言规范（强制）**：向用户确认站点/类目、解释重复件判定结论、主图/副图/文本属性分级以及预留 IP 合规状态说明，全部必须使用**简体中文**。
- **触发边界（防误触发）**：仅当用户明确查询商品 ASIN 重复件/违规风险时才启动本流程；普通商品选购咨询或泛平台讨论严禁误调 ASIN 查重工具。

## 1. Input Branching (1 ASIN vs 2 ASINs)
- **Branch A — User provides TWO ASINs (`targetAsin` and `referenceAsin`)**:
  - Skip category Top-1 search. Collect both ASINs' images and attributes directly and proceed to Step 2.
- **Branch B — User provides ONE ASIN (`targetAsin`) and asks whether it is similar/duplicate**:
  1. **Mandatory Gate — Confirm Marketplace & Category BEFORE Comparing**: Check whether the user explicitly specified both the marketplace (`market`, e.g., `US`, `UK`, `DE`) and the target ASIN's category. If either is missing/unconfirmed — or if the user asks what information still needs to be confirmed — you may optionally read only the target ASIN via `ecom_asin_collect` to preview its breadcrumb category, then **STOP and ask the user in 简体中文 to confirm the marketplace and target category (and whether they have a reference ASIN or want Top-1 comparison)**. **严禁在用户确认站点和类目之前调用 `ecom_similar_search` 或 `compliance_asin_duplicate_check`。**
  2. **Retrieve Category #1 ASIN (only after user confirmation)**: Once the user confirms marketplace & category (or supplies `referenceAsin`), use `ecom_asin_collect` / `ecom_similar_search` or `@agnes/browser` on the confirmed marketplace category Best Sellers / Top-1 page to fetch the **#1 ranked ASIN** in that category (if the target ASIN itself is #1, inform the user and optionally compare against #2).
  3. **Fallback on Anti-Bot / Captcha**: Never attempt to bypass a CAPTCHA or anti-bot gate; if live browsing is blocked, stop and report the block or ask the user to supply the reference ASIN details manually.

## 2. Priority-Ordered Comparison (`compliance_asin_duplicate_check`)
Call `compliance_asin_duplicate_check({ market, targetAsin, referenceAsin })`, which enforces the strict priority order from `ecom/rules/us-listing-rules.json`:
1. **Priority 1 — Main Image Similarity (`ASIN_DUP_MAIN_IMAGE`, `blocker`)**: Core duplicate-product judgment focusing on whether the physical product shape, angle, and appearance in the main image are identical or highly similar.
2. **Priority 2 — Secondary Image Identity (`ASIN_DUP_SECONDARY_IMAGE`, `blocker`)**: Exact or visually duplicated secondary images.
3. **Priority 3 — Text & Attributes (`ASIN_DUP_TEXT_ATTRIBUTES`, `warning` ONLY)**: Title, bullet points, model number, color, and specs overlap. **Secondary reminder only — never treat text/attribute overlap alone as a blocking ASIN duplicate violation.**

## 3. Reserved IP Compliance Slot
- Always report `ipCompliance` from the tool output as a reserved placeholder (`status: "not_implemented"`, pending future trademark/design-patent/copyright verification integration) without fabricating IP verdicts.
