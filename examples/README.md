# Examples & Real Output

## 1. Zero-Flag Read-Only Scan (`provedead scan`)

Running `node skills/provedead/scripts/provedead.mjs scan` inside `benchmarks/fixture` (zero flags, zero files edited; captured from v0.4.x — v0.5+ also adds `Status:`, `Confidence: HIGH=...`, and `[HIGH · DEAD?]` / `[LOW · TRAP]` tags on every line):

```text
PROVEDEAD SCAN (read-only) — fixture
────────────────────────────────────────────────────────────
Verify:    npm.cmd run verify [auto-detected]
Clean:     dist
Analyzers: knip=local, eslint=local
Summary:   3 candidate dead file(s), 4 likely trap file(s), 3 export(s), 5 lint finding(s)

File Candidates:
  [TRAP?] src/public-sdk.ts — Referenced in package.json (possible exports/bin/main/scripts entrypoint)
  [TRAP?] src/plugins/audit-plugin.ts — Dynamic template import(`./${pluginName}-plugin.js`) in src/plugins/loader.ts targets src/plugins/
  [TRAP?] src/handlers/invoice.ts — Filename stem appears in config/*.json (possible config-driven dispatch); Dynamic template import(`./${cfg.defaultHandler}.js`) in src/handlers/dispatcher.ts targets src/handlers/
  [DEAD?] src/sync/replica-primary.ts
  [DEAD?] src/sync/replica-secondary.ts
  [DEAD?] src/utils/date-format.ts
  [TRAP?] src/workers/hash-worker.ts — Referenced via new Worker(new URL('../workers/hash-worker.js')) in src/services/hasher.ts

Export Candidates:
  - src/utils/strings.ts:5 toUrlSlug
  - src/services/discount-registry.ts:1 applySeasonalDiscount
  - src/services/discount-registry.ts:5 applyVipDiscount

Lint Findings (unused/unreachable):
  - src/http/error-middleware.ts:7 [@typescript-eslint/no-unused-vars] 'next' is defined but never used. Allowed unused args must match /^_/u. — HINT: Check function arity (e.g. 4-arg Express error handler) — prefix with _ instead of removing
  - src/services/onboarding.ts:4 [@typescript-eslint/no-unused-vars] 'createdUser' is assigned a value but never used. Allowed unused args must match /^_/u. — HINT: Assigned from function/await call — check for side effects before deleting statement
  - src/services/order.ts:1 [@typescript-eslint/no-unused-vars] 'clampScore' is defined but never used. Allowed unused args must match /^_/u.
  - src/services/order.ts:11 [@typescript-eslint/no-unused-vars] 'orderChannelTag' is assigned a value but never used. Allowed unused args must match /^_/u.
  - src/services/pricing.ts:18 [no-unreachable] Unreachable code.
```

Notice how `scan` separated all 4 runtime trap files (`public-sdk.ts`, `audit-plugin.ts`, `invoice.ts`, `hash-worker.ts`) from the 3 genuinely dead files (`date-format.ts`, `replica-primary.ts`, `replica-secondary.ts`) and tagged both lint traps (`error-middleware.ts` arity + `onboarding.ts` side-effect) before any edits occurred.

---

## 2. Optional `.provedead.json` Config (Zero-Flag Repeat Runs)

Drop a `.provedead.json` in your repository root if you want custom settings without passing `--` flags:

```json
{
  "verify": ["npm", "test"],
  "clean": ["dist", ".next"],
  "protect": ["src/billing", "src/auth"],
  "timeoutSec": 300
}
```

*(Note: `"verify"` accepts either an argv array for direct `shell: false` execution or a shell string like `"npm run build && npm test"`.)*

`.provedead.json` is automatically locked by `provedead.mjs` during cleanup sessions so it cannot be weakened mid-run.

---

## 3. Verbatim End-to-End Receipt

*(Captured verbatim from the `benchmarks/fixture` E2E run; v0.5+ also includes `mode: assisted` in the header and `[HIGH]`/`[MEDIUM]` confidence tags on each committed cut.)*

```text
PROVEDEAD RECEIPT (branch: provedead/cut-20261210-171622)
────────────────────────────────────────────────────────────
Base:      main @ 495444fe
Head:      provedead/cut-20261210-171622 @ 403d814a (7 atomic commit(s))
Diff:      +2 / -37 lines (net -35) across 8 file(s)
Verify:    npm.cmd run verify (PASS on every committed cut)
Reverted:  0 cut(s) failed verification
Blocked:   0 cut(s) touched protected paths
Skipped:   6 candidate(s) kept intentionally

Undo all:
  git checkout main
  git branch -D provedead/cut-20261210-171622
```

---

## 4. Local 0V Audit Bench (`provedead board`)

Run `npm run board:sample` (or `node skills/provedead/scripts/provedead.mjs board`) to inspect real atomic commits, spared live traps, and rollback commands locally:

![provedead 0V Audit Bench](../assets/board-preview.png)
