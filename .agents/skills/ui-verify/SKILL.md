---
name: ui-verify
description: Use when modifying Web UI, workbench sidebar panels (files, terminal, browser, changed files, goal), layout, or themes. Locates owning code via feature-map.json, runs verify-feature.mjs, inspects verification artifacts, and delivers structured evidence.
---

# UI & Workbench Runtime Verification

Follow this workflow for any Web UI, theme, layout, or Agent Workbench sidebar change.

## 1. Locate via Feature Map (do not grep blindly)

Translate the user's natural-language request into a registered feature id and owning files:

```sh
node tools/e2e-web/verify-feature.mjs --find "<keyword>"
# Or list all registered features:
node tools/e2e-web/verify-feature.mjs --list
```

- Use the returned `codePaths`, `styles`, and `anchors` (`data-testid`) as your starting point.
- If the request introduces a brand-new user-visible panel or entrypoint, pick a new dot-separated `id` (e.g. `workbench.<panel>`), add stable `data-testid` anchors during implementation, and register it in `tools/e2e-web/feature-map.json` in the same change.

## 2. Implement & run deterministic checks first

After editing code, run fast static/guard checks before spinning up Playwright:

```sh
mise exec -- node tools/toolchain/run.mjs typecheck
mise exec -- node tools/toolchain/run.mjs lint
mise exec -- node tools/toolchain/run.mjs test:guards
```

## 3. Run the reusable verification CLI

```sh
mise exec -- node tools/toolchain/run.mjs exec node tools/e2e-web/verify-feature.mjs --feature <id>
```

Useful flags:
- `--dry-run`: inspect the resolved command, paths, and output directory without launching Chromium.
- `--full`: run every spec listed for the feature (without `--grep` narrowing) before final delivery of cross-cutting changes.
- `--rebuild`: force `@agnes/cli build:local` if build inputs changed in a way `--reuse-build` does not cover.

## 4. Inspect artifacts before reporting done

A UI change is **not done** until you verify its outputs:
1. Check `VERIFICATION ARTIFACT SUMMARY` from stdout: `status=PASS`, `unexpected=0`.
2. If screenshots were produced, inspect them with your file/image reading tool to confirm layout, theme contrast, and alignment look right.
3. If verification fails, fix the root cause (never silence assertions, add arbitrary `setTimeout` hacks, or write excuse comments) and re-run.
4. In your final reply to the user, include:
   - `feature-id` and exact command run (plus `process.version` / runtime notes if relevant),
   - PASS/FAIL summary,
   - clickable links to generated screenshot/report artifacts.
