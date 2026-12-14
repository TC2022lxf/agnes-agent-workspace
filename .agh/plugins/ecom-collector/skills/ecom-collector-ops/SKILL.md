---
name: ecom-collector-ops
description: Collect and parse Amazon product data by market and ASIN/URL using pluggable crawler and API providers.
---

# E-commerce Data Collector SOP

1. **Read cache first (`ecom_source_read`)**: Always check `ecom_source_read` (zero network, no approval required) before fetching live pages.
2. **Fetch & parse (`ecom_source_fetch`)**: When cache misses or `forceRefresh` is needed, call `ecom_source_fetch` with `{ market, asin }` (or `url`).
   - Supported markets: `US`, `UK`, `DE`, `JP`, `CA`, `FR`, `IT`, `ES`, `AU`.
   - `provider: 'auto'` prioritizes configured API providers (`sp-api`, `sellersprite`) and falls back to `amazon-html-crawler` (`ctx.net.fetchPublic` + `amazon-pdp@1`). A fresh cache satisfies `auto` and the HTML crawler only. An explicit API provider such as `sp-api` is never answered from that cache.
   - A truncated page with no feature bullets returns `INCOMPLETE` / `PUBLIC_FETCH_TRUNCATED` and is not written to cache.
3. **Respect CAPTCHA / Blocks**: If `ecom_source_fetch` returns `status: 'BLOCKED'`, do NOT retry in a loop or attempt to bypass CAPTCHA. Either inspect once with `@agnes/browser` (with user in the loop) or switch to an API provider.
4. **Output compatibility**: Cached records at `ecom/data/asin-cache/<MARKET>/<ASIN>.json` use the same structured product schema as `ecom/fixtures/asins/<ASIN>.json` (including `rawProductFacts`).
