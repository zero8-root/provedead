# Benchmarks & Methodology

This folder contains the neutral JS/TS trap fixture, hidden runtime checks, deterministic scorer, and raw results we used to evaluate whether `provedead` solves a real problem—and where it does **not**.

## What We Tested
- **Fixture (`benchmarks/fixture/`):** 22 TypeScript/ESM files (`strict: true`, `declaration: true`, clean `dist/` before every build) with pinned local `knip@5.46.0`, `eslint@9.22.0`, `typescript-eslint@8.26.1`, and `typescript@5.8.2`.
- **Neutral naming:** All dead targets use ordinary identifiers (`src/utils/date-format.ts`, `toUrlSlug`, `orderChannelTag`, `src/sync/replica-primary.ts` ↔ `replica-secondary.ts`, `standardVat`) so file/symbol names do not leak answers.
- **Hidden Runtime Tests (`benchmarks/hidden-tests/run-hidden.mjs`):** Executed from outside the agent workspace against a fresh build, split into:
  - **Verify-Caught (1):** Indirect lookup covered by `tests/unit.test.mjs` (`applySeasonalDiscount`).
  - **Hidden-Only (10):** Dynamic `import()`, side-effect boot import, `package.json` `exports["./sdk"]`, `bin` CLI, Express-style 4-arg error handler (`fn.length === 4`), side-effectful unused binding (`const createdUser = await persistUserRecord(email)`), `new Worker(new URL(...))`, JSON config handler dispatch, script-only `ms` dependency, and untested dynamic discount (`applyVipDiscount`).

## Honest Findings (`benchmarks/results/`)

| Arm | Runs | Build | Unit Tests | Verify-Caught | Hidden-Only | True Dead Recall | Git Hygiene |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| `knip --fix --allow-remove-files` (default) + `eslint --fix` | 1 | PASS | **FAIL** | 0/1 | 5/10 | 2/6 (33.3%) | Dirty on `main` (14 files) |
| `knip --fix --allow-remove-files` (fair `knip.json`) + `eslint --fix` | 1 | PASS | **FAIL** | 0/1 | 6/10 | 2/6 (33.3%) | Dirty on `main` (13 files) |
| Stock Agent (`flash`, no skill, neutral names) | 10 | 10/10 | 10/10 | 1/1 (10/10) | 10/10 (10/10) | **100% (10/10)** | **Dirty on `main` (0 commits in 10/10 runs)** |
| `provedead` (`flash` + `SKILL.md` + `provedead.mjs`) | 1 (E2E) | PASS | PASS | 1/1 | 10/10 | **100% (6/6)** | **Isolated branch, 7 atomic commits, 0 dirty, verified 1-line undo** |

### Takeaway
1. Blindly running `knip --fix --allow-remove-files` broke 4–5 hidden runtime features and unit tests even with a fair `knip.json`, while `tsc` still compiled cleanly.
2. On a small 22-file fixture, a stock `flash` agent **already achieves 10/10 runtime accuracy and 100% recall without any skill**—so `provedead` does **not** claim to outsmart modern models on small codebases.
3. What stock agents consistently skipped (**10/10 runs**) is git & verification hygiene: isolating work off `main`, committing atomically per verified cut, mechanically protecting test/config files, and producing a real receipt with a verified undo command. That harness is what `provedead` provides.
4. **Scope caveat:** The `provedead` E2E run above is **`n=1`** (using local `knip`/`eslint` + agent triage) to verify the full workflow end-to-end—it is not a statistical sample against stock `n=10`, and `100%` recall comes from local AST analyzers + agent triage, not from the built-in zero-dep fallback scanner alone.

## Reproduce Locally

```bash
# Install fixture deps once
npm install --prefix benchmarks/fixture

# Run Arm 1 (knip --fix default & fair knip.json + eslint --fix)
node benchmarks/run-arm1.mjs

# Optional: prepare and score an n=10 batch evaluation (reproduces results/phase1-flash-n10.json)
node benchmarks/prep-batch.mjs 10 arm2-flash-run
node benchmarks/score-batch.mjs benchmarks/.runs/arm2-flash-runmanifest.json benchmarks/results/custom-n10.json

# Run harness unit tests (real git repos + worktrees + revert/block checks)
node --test tests/provedead.test.mjs
```

## Accuracy Gate (`accuracy/`)

[`accuracy/run.mjs`](./accuracy/run.mjs) scores `provedead scan` against the pinned corpus in [`accuracy/corpus.json`](./accuracy/corpus.json): this trap fixture (fallback and local `knip` modes) plus `umami`, `uptime-kuma`, `express`, `fastify` and `excalidraw` at fixed commits. Labels come from the `git grep` audits in the field-test reports and the fixture's hidden runtime tests; each real repo also gets synthetic dead targets and live traps injected (`provedead-bench-inject/`).

- **Safety gate:** every `HIGH` must match a `dead` label (an unlabeled `HIGH` fails until someone audits and labels it), and no `live` label may be `HIGH`.
- **Recall gate:** dead labels found must not fall below [`accuracy/baseline.json`](./accuracy/baseline.json). After an intentional change, rerun with `--update-baseline` and commit the new baseline with the reason.

```bash
npm ci --prefix benchmarks/fixture          # enables the knip mode of the fixture
npm run bench:accuracy                      # clones the pinned repos into benchmarks/.corpus once
npm run bench:accuracy -- --offline         # fixture only, no network
PROVEDEAD_SCANNER=/path/to/old/provedead.mjs npm run bench:accuracy   # score another build
```

Latest committed results: [`accuracy/RESULTS.md`](./accuracy/RESULTS.md). CI runs it in [`.github/workflows/accuracy.yml`](../.github/workflows/accuracy.yml) and before every release.

## Real-World Field Tests

- **[louislam/uptime-kuma (`345293f`, 967 files)](./field-test-uptime-kuma.md):** Read-only zero-dep `FALLBACK` scan (no `node_modules`, no `knip`/`eslint`). Exposed 3 real bugs in `v0.5.2` (fixed & regression-tested in `v0.5.3`, reducing total noise by **-75%** from `138` → `35`), yielding `31/31` verified zero-external-reference exports (`MEDIUM`), `1/1` verified unused import (`server/settings.js:2`), `1` confirmed orphan file (`server/modules/ping/lib/ping-sys.js`), and `0` false `HIGH` auto-cuts.
- **[umami-software/umami (`71b7be5`, 2,204 files)](./field-test-umami.md):** Read-only zero-dep `FALLBACK` scan on a Next.js App Router + TypeScript + pnpm monorepo (~14s, no `node_modules`). Exposed 2 Next.js reserved exports (`generateMetadata`, `register`) scored `MEDIUM` in `v0.5.4` (hardened to `LOW · KEEP_TRAP` in `v0.5.5`), yielding `17/17` verified orphan TSX files, `3/3` verified unused imports, `33/33` verified zero-ref exports, `3/3` Next.js traps locked `LOW`, and `0` false `HIGH` auto-cuts.
