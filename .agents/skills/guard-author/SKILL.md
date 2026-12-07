---
name: guard-author
description: Use after code review or bug triage catches a repeatable agent mistake or architectural boundary violation. Converts the correction into a deterministic guard in tools/guards/src/ (or Biome rule) with actionable root-cause error messages.
---

# Turn Review Corrections into Deterministic Guards

Whenever you correct a repeatable mistake (wrong import boundary, stale registry/map, hardcoded token, workaround timer, bypass comment), prefer encoding it as a deterministic check over adding more prose to `AGENTS.md`.

## 1. Decide the right deterministic layer

Pick the narrowest enforceable layer:
1. **API / Type system** (`packages/*`): make the invalid state unrepresentable when possible.
2. **Formatter / Linter** (`biome.json`): syntax or banned-API rules.
3. **Repository guard** (`tools/guards/src/*.test.ts`): cross-package boundaries, registry/feature-map integrity, file/style/contract invariants.

## 2. Author the guard (`tools/guards/src/`)

- Follow existing helpers in `tools/guards/src/repo.ts` (`repoRoot()`, `listSourceFiles()`, `isTestFile()`).
- Prefer extending an existing guard file when the rule belongs to the same boundary; create a focused `<topic>.test.ts` only for a new invariant family.
- **Error message as Agent prompt**: every failure message must state:
  1. **What violated the rule** (exact file/id/symbol),
  2. **Why it matters / what the contract is**,
  3. **How to fix the root cause** (and explicitly warn against disabling the guard or adding workaround comments).
- Do not add inline bypass comments in production files; if an explicit allowlist is unavoidable, follow the audited pattern in `tools/guards/src/path-layout.test.ts` or `tools/guards/src/protected-allowances.ts`.

## 3. Prove the guard catches the failure

Before keeping the guard:
1. Verify the rule fails on a minimal bad input (either via a parameterized `it.each` unit case inside the guard test or by temporarily testing against the unfixed code).
2. Run the guard suite via the repository toolchain entry:

```sh
mise exec -- node tools/toolchain/run.mjs exec vitest run tools/guards/src/<file>.test.ts --maxWorkers=1
mise exec -- node tools/toolchain/run.mjs test:guards
```

3. Keep the guard file well within the repo's file-size and function-size limits.
