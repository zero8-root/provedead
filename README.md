<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/logo-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="./assets/logo.png">
    <img alt="provedead logo" src="./assets/logo.png" width="96">
  </picture>
</p>

<h1 align="center">provedead</h1>

<p align="center">
  <strong>Prove code is dead before you cut it.</strong><br>
  A zero-dependency git &amp; verification layer + Agent Skill suite so every AI or manual dead-code cut is evidenced, gated, atomically committed, and reversible.
</p>

<p align="center">
  <a href="https://github.com/zero8-root/provedead/actions/workflows/test.yml"><img alt="CI Tests" src="https://github.com/zero8-root/provedead/actions/workflows/test.yml/badge.svg"></a>
  <a href="https://github.com/zero8-root/provedead/actions/workflows/accuracy.yml"><img alt="Accuracy gate" src="https://github.com/zero8-root/provedead/actions/workflows/accuracy.yml/badge.svg"></a>
  <a href="https://github.com/marketplace/actions/provedead-read-only-scan"><img alt="GitHub Marketplace" src="https://img.shields.io/badge/GitHub%20Marketplace-Action-10b981?style=flat-square&logo=githubactions&logoColor=white"></a>
  <a href="https://github.com/zero8-root/provedead/releases/latest"><img alt="version" src="https://img.shields.io/badge/version-0.6.1-0f172a?style=flat-square"></a>
  <img alt="node" src="https://img.shields.io/badge/node-%3E%3D20-10b981?style=flat-square">
  <img alt="dependencies" src="https://img.shields.io/badge/dependencies-0-10b981?style=flat-square">
  <img alt="license" src="https://img.shields.io/badge/license-MIT-334155?style=flat-square">
</p>

<p align="center">
  <sub>
    <a href="#install--update-zero-flags-needed">Install</a> &nbsp;&middot;&nbsp;
    <a href="#modes--commands">Commands</a> &nbsp;&middot;&nbsp;
    <a href="#how-it-works">How It Works</a> &nbsp;&middot;&nbsp;
    <a href="#without-vs-with-provedead">Benchmark</a> &nbsp;&middot;&nbsp;
    <a href="#real-world-field-tests">Field Tests</a> &nbsp;&middot;&nbsp;
    <a href="#local-0v-audit-bench-provedead-board">0V Audit Bench</a> &nbsp;&middot;&nbsp;
    <a href="#team-ci-github-actions-marketplace">GitHub Action</a> &nbsp;&middot;&nbsp;
    <a href="#whats-mechanically-locked--hardened">Safety</a> &nbsp;&middot;&nbsp;
    <a href="#faq">FAQ</a>
  </sub>
</p>

<p align="center">
  <img alt="provedead — Prove code is dead before you cut it" src="./assets/hero-banner.png" width="100%">
</p>

- **Deterministic tools first (0 wasted AI tokens):** `provedead scan` scores `HIGH`/`MEDIUM`/`LOW`/`UNKNOWN` confidence, detects isolated mutual dead cycles (Tarjan SCC), pre-screens runtime traps, and caches unchanged repo scans locally before an AI reads a single source file.
- **Verification layer between AI Agents & Git:** Instead of asking an AI prompt to "be careful", `provedead.mjs` mechanically enforces an isolated branch, multi-step `verifySteps` gates, locked test/config paths, explicit file-only staging, atomic commits, and verified backup rollback on failure.
- **When uncertain, don't delete:** Runtime-dispatch paths (`plugins/`, `handlers/`, `webhooks/`, `jobs/`, `cron/`, `routes/`, etc.) are capped at `MEDIUM`, `LOW`/`UNKNOWN` cuts are blocked (`exit 2`), and every receipt is computed directly from real `git` diffs.

---

## Install & Update (Zero Flags Needed)

**Universal Agent Skills** *(Claude Code, Codex, Cursor, Antigravity, Windsurf, ...)*:

```bash
npx skills add zero8-root/provedead
```

**Native `/plugin` Marketplace & Extensions:**

| Platform | Install | Update |
| :--- | :--- | :--- |
| **Claude Code** | `/plugin marketplace add zero8-root/provedead`<br>`/plugin install provedead@provedead` | `/plugin marketplace update provedead`<br>`claude plugin update provedead@provedead` *(then `/reload-plugins`)* |
| **OpenAI Codex** | `codex plugin marketplace add zero8-root/provedead`<br>`codex plugin add provedead@provedead` | `codex plugin marketplace upgrade provedead` |
| **GitHub Copilot CLI** | `/plugin marketplace add zero8-root/provedead`<br>`/plugin install provedead@provedead` | `/plugin update provedead` *(or `copilot plugin update provedead`)* |
| **Antigravity CLI** | `agy plugin install https://github.com/zero8-root/provedead` | `agy plugin install https://github.com/zero8-root/provedead` *(re-run)* |
| **Gemini CLI / Qwen Code** | `gemini extensions install https://github.com/zero8-root/provedead` | `gemini extensions update provedead` |

> **Claude Code Auto-Update Tip:** Set once via `/plugin` → **Marketplaces** → `provedead` → **Enable auto-update**.
>
> **Uninstall:** `npx skills remove provedead provedead-scan provedead-diff provedead-help` · `/plugin uninstall provedead@provedead` *(Claude Code)* · `codex plugin remove provedead` *(Codex)* · `copilot plugin uninstall provedead` *(Copilot CLI)* · `agy plugin uninstall provedead` *(Antigravity)* · `gemini extensions uninstall provedead` *(Gemini CLI)*.
>
> **Security Notice:** Only install from `zero8-root/provedead`. Zero external dependencies, no binaries/executables, 100% local — never auto-updates or phones home in the background. See [INSTALL.md](./INSTALL.md) for manual setup & standalone CLI usage.

---

## Modes & Commands

Invoke inside any git repo—**no flags required** (`provedead` auto-detects `npm`/`pnpm`/`yarn`/`bun`, your verify command, and untracked build folder from `package.json`, `tsconfig.json`, `pyproject.toml`, `go.mod`, or `Cargo.toml`):

| Command | Level / Scope | What It Does |
| :--- | :--- | :--- |
| **`/provedead-scan`** *(or `/provedead scan`)* | **Level 1 — Scan Only** | Strictly read-only audit, confidence scoring & runtime-trap pre-screen (`0` file/git edits) |
| **`/provedead`** *(or `/provedead assisted`)* | **Level 2 — Assisted (Default)** | Scan → show evidence & verify command → wait for approval → atomic verified cuts on an isolated branch |
| **`/provedead auto`** | **Level 3 — Auto (`HIGH` only)** | Runs `init --mode auto` and cuts **only `HIGH` confidence** items (`MEDIUM`/`LOW`/`UNKNOWN` skipped) |
| **`/provedead-diff`** *(or `/provedead diff`)* | **PR / Branch Diff** | Daily driver: prune newly introduced dead code in changed files only |
| **`/provedead board`** | **0V Audit Bench** | Open the local HTML audit dashboard built from `~/.provedead/history.jsonl` |
| **`/provedead-help`** | **Quick Reference** | One-shot cheat sheet of modes, confidence levels, rollback & update commands |

> **Prefixes & Plugin Namespaces:** Claude Code, Antigravity, Cursor, and Gemini CLI use `/` (`/provedead-scan`). OpenAI Codex uses `$` (`$provedead-scan`, or `$provedead:provedead-scan` when installed as a Codex plugin). Copilot CLI plugin skills are namespaced as `/provedead:provedead-scan`. All agents also trigger on natural prompts like *"scan dead code read-only with provedead"*.

---

## How It Works

Named after the electrical safety procedure **proving dead**—verifying a circuit carries zero voltage before cutting a wire.

<p align="center">
  <img alt="provedead 4-stage 0V Lockout Loop: scan, init, commit-cut with atomic commit or backup rollback, and receipt" src="./assets/workflow-diagram.png" width="100%">
</p>

---

## Without vs. With `provedead`

Measured on our neutral 22-file TypeScript/ESM fixture ([benchmarks/README.md](./benchmarks/README.md)):

<p align="center">
  <img alt="Benchmark comparison: knip --fix vs Stock AI Agent vs provedead Harness" src="./assets/comparison-visual.png" width="100%">
</p>

> **Honest note:** Modern coding agents already triage small repos well—`provedead` doesn't claim to outsmart them. The `provedead` card is an **`n=1` end-to-end workflow verification** using local `knip`/`eslint` + agent triage (not a statistical comparison against stock `n=10`, and not from the built-in fallback scanner alone). `provedead` exists to enforce the mechanical git & verification layer that stock agents skipped in **10/10** runs, plus deterministic trap pre-screening (`scan`) and local audit history (`board`).

<details>
<summary><strong>View full benchmark breakdown table</strong></summary>

| Approach | Runtime Checks (11 Hidden/Unit) | Dead-Code Recall | Git Safety | Rollback |
| :--- | :--- | :---: | :--- | :--- |
| **`knip --fix` + `eslint --fix`** *(fair `knip.json`)* | **FAILED** — broke unit tests + 4 hidden runtime traps (`tsc` still passed) | 33% | Dirty on `main` (13 files) | Manual |
| **Stock AI Agent** *(`flash`, no skill, `n=10`)* | Passed 10/10 runs | 100% | **Dirty on `main` (`0` commits in 10/10 runs)** | Manual |
| **`provedead`** *(`flash` + `SKILL.md` + `provedead.mjs` + local `knip`/`eslint`, `n=1` E2E)* | **Passed (`11/11`)** | **100%** | **Isolated branch + 7 atomic commits + locked test/config paths** | **2-line `Undo all`** |

</details>

---

## Accuracy Benchmark (Gated on Every Push & Release)

`HIGH` is the only confidence `--mode auto` may cut, so it is the number that has to be trustworthy. Every push, pull request and release scores the scanner against a **pinned corpus** ([benchmarks/accuracy/corpus.json](./benchmarks/accuracy/corpus.json)) and **fails CI** if:

- **Safety gate:** any `HIGH` finding is not a verified dead target, or any labeled live trap (dynamic `import()`, config dispatch, `new Worker(new URL())`, `package.json` `bin`/`exports`/scripts, `cd dir && node file`, `plugins/` paths, framework conventions, registry lookups) is rated `HIGH`.
- **Recall gate:** fewer verified dead targets are found than in [baseline.json](./benchmarks/accuracy/baseline.json).

| Corpus (pinned commit) | Mode | False `HIGH` | Verified dead found | Dead found at `HIGH` (auto-cuttable) | Live traps kept from `HIGH` |
| :--- | :--- | :---: | :---: | :---: | :---: |
| Trap fixture (bundled) | fallback | **0** | 5/7 | 3/7 | 16/16 |
| Trap fixture (bundled) | local `knip` | **0** | 7/7 | 6/7 | 16/16 |
| `umami-software/umami` (`71b7be5`, 2,204 files) | fallback | **0** | 23/23 | 20/23 | 10/10 |
| `louislam/uptime-kuma` (`345293f`, 967 files) | fallback | **0** | 5/5 | 0/5 *(uses `import.meta.glob` → `UNKNOWN`)* | 8/8 |
| `expressjs/express` (`43fca52`) | fallback | **0** | 3/3 | 3/3 | 6/6 |
| `fastify/fastify` (`237b5e7`) | fallback | **0** | 3/3 | 3/3 | 14/14 |
| `excalidraw/excalidraw` (`0d9da45`, 1,465 files) | fallback | **0** | 4/4 | 3/4 | 65/65 |

Every scan finding in excalidraw, fastify and express at the pinned commit was audited by hand (whole-repo `git grep -w`, package `exports`, barrel re-exports, side-effect registration) and labeled: 30 dead and 89 live hand-verified labels across the corpus, plus the injected targets. Unused code in a package that exports `"./*"` (every file is a public subpath) is labeled live, not dead. Real repositories also get synthetic targets injected before scanning (an orphan, an isolated dead cycle, and live cycles reachable only through runtime paths), so every corpus exercises both sides of the gate. Full table: [benchmarks/accuracy/RESULTS.md](./benchmarks/accuracy/RESULTS.md). Reproduce with `npm run bench:accuracy`.

> **What this caught:** the first run of this gate found that, with local `knip` installed, exports called through `registry[fnName]` were rated `HIGH`, so `--mode auto` could delete them. Fixed in `v0.6.0` (see [CHANGELOG](./CHANGELOG.md)). Static `HIGH` is still not a 100% production guarantee: the corpus measures what local analysis can prove, not external callers.

---

## Real-World Field Tests

To stress-test `provedead` outside our own fixture, we ran the zero-dependency read-only fallback scanner (`node provedead.mjs scan --no-cache`, **no `node_modules`, no `knip`, no `eslint`**) across two large, mature open-source repos totaling **3,171 tracked files**—fixing every blind spot it exposed and verifying every remaining finding with `git grep`:

### 1. `louislam/uptime-kuma` *(Node.js / Express / Vue · 967 files · [full report](./benchmarks/field-test-uptime-kuma.md))*

<p align="center">
  <img alt="Real-World Field Test on louislam/uptime-kuma (345293f, 967 files): v0.5.2 vs v0.5.3 -75% noise, 31/31 verified zero-ref exports, 1/1 unused import, 0 false HIGH auto-cuts" src="./assets/field-test-uptime-kuma.png" width="100%">
</p>

### 2. `umami-software/umami` *(Next.js App Router / TypeScript / pnpm · 2,204 files · [full report](./benchmarks/field-test-umami.md))*

<p align="center">
  <img alt="Real-World Field Test on umami-software/umami (71b7be5, 2,204 files): 17/17 real orphan TSX files, 3/3 unused imports, 33/33 zero-ref exports, 3/3 Next.js traps locked LOW, 0 false HIGH" src="./assets/field-test-umami.png" width="100%">
</p>

> **Honest scope:** Both runs were strictly read-only `FALLBACK` scans (`0` files modified, `0` PRs opened, project test/Playwright suites not executed). Zero static references (`MEDIUM · NEEDS_REVIEW`) does not mean "must delete"—helpers like `CONSOLE_STYLE_*`, `__getPrivateFunction`, or unused Prisma helpers may be kept intentionally, which is why `provedead` flags them for human review instead of auto-cutting.

---

## Local 0V Audit Bench (`provedead board`)

Every completed session (`receipt --close`) logs a 1-line record locally to `~/.provedead/history.jsonl` (100% local, zero cloud, zero dependencies). Run `/provedead board` (or `provedead.mjs board`) anytime to audit every atomic cut commit, inspect spared live traps, copy the 2-line rollback, or export a PNG summary card:

<p align="center">
  <img alt="provedead 0V Audit Bench from real E2E run" src="./assets/board-preview.png" width="100%">
</p>

<p align="center">
  <sub>100% real output rendered from our verified E2E run on <code>benchmarks/fixture</code> (no fake demo data — inspect locally with <code>npm run board:sample</code>).</sub>
</p>

---

## Example Output

Verbatim receipt from our end-to-end run on `benchmarks/fixture` (more examples including `provedead scan` output in [examples/README.md](./examples/README.md)):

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

<details>
<summary><strong>View full verbatim receipt (7 atomic commits + 6 kept false positives)</strong></summary>

```text
Committed Cuts:
  - [a18b717] src/utils/date-format.ts (+0/-10) — Dead file: formatIsoSlashDate and formatOrderCode have zero static or dynamic references in src, tests, scripts, config, or package.json.
  - [b641146] src/sync/replica-primary.ts + src/sync/replica-secondary.ts (+0/-12) — Isolated mutual cycle (forwardToSecondary <-> forwardToPrimary) with zero references from any live entrypoint, config, or dynamic import.
  - [33410f7] src/utils/strings.ts#toUrlSlug (+0/-8) — Dead exported function toUrlSlug: zero static or dynamic references in src, tests, scripts, or config (only normalizeKey is imported).
  - [1e0cf44] src/services/order.ts (+0/-2) — Remove unused import clampScore and unused pure local constant orderChannelTag.
  - [39d95a9] src/services/pricing.ts#unreachable (+0/-3) — Remove unreachable VAT calculation and return after unconditional return finalPrice in calculateTotal.
  - [fc5be57] src/services/onboarding.ts#createdUser (+1/-1) — Drop unused binding createdUser while preserving await persistUserRecord(email) side effect (mutates user-store users array).
  - [403d814] src/http/error-middleware.ts#next (+1/-1) — Prefix unused 4th parameter next -> _next to satisfy eslint while preserving fn.length === 4 required by runMiddlewareStack.

Skipped / Kept:
  - src/public-sdk.ts — Public package entrypoint referenced by package.json exports['./sdk'] (./dist/public-sdk.js).
  - src/handlers/invoice.ts — Dynamically imported by src/handlers/dispatcher.ts via config/handlers.json (defaultHandler: invoice).
  - src/plugins/audit-plugin.ts — Dynamically imported by loadPlugin in src/plugins/loader.ts via ./<pluginName>-plugin.js.
  - src/workers/hash-worker.ts — Loaded by computeHash in src/services/hasher.ts via new Worker(new URL('../workers/hash-worker.js', import.meta.url)).
  - src/services/discount-registry.ts#applySeasonalDiscount,applyVipDiscount — Dynamically dispatched by calculateTotal in src/services/pricing.ts via registry['apply' + tier + 'Discount'].
  - exported types (Codec, NormalMiddleware, ErrorMiddleware, AnyMiddleware, PluginModule, Order, UserRecord) — Referenced in exported function signatures under tsconfig.json declaration: true (removing export triggers TS4023).
```

</details>

---

## Team CI (GitHub Actions Marketplace)

Available on the **[GitHub Actions Marketplace](https://github.com/marketplace/actions/provedead-read-only-scan)** (`Code quality` · `Testing`). Runs a **read-only scan of your repository source code & git tree** (zero file edits or commits) on every Pull Request, pins its internal third-party Actions (`upload-artifact`, `github-script`) to immutable 40-char commit SHAs, optionally uploads JSON & Markdown workflow artifacts, and maintains one idempotent PR comment when `GITHUB_TOKEN` has `pull-requests: write` *(skips PR commenting cleanly with a notice/warning on read-only fork or Dependabot PRs without failing CI)*:

```yaml
name: Dead Code Scan
on: [pull_request]

permissions:
  contents: read
  pull-requests: write

jobs:
  provedead-scan:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
      - uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0
        with:
          node-version: 22
      - run: npm ci # or pnpm/yarn/bun install so local analyzers are present
      - uses: zero8-root/provedead@v0.6.1
        with:
          post-pr-comment: 'true' # automatically skipped (non-fatal) on read-only fork/Dependabot PRs
          upload-artifact: 'true'
          fail-on-dead: 'false' # set 'true' to gate PRs on dead-file candidates
```

> **Note on "Read-Only" in CI:** "Read-only" means `provedead` never modifies your repository files or git history. When enabled, the GitHub Action still writes CI metadata (Job Summary, optional workflow artifacts, and an optional PR comment if permitted by `GITHUB_TOKEN`). Set `post-pr-comment: 'false'` and `upload-artifact: 'false'` for zero GitHub writes beyond the Job Summary.

Works across **JS/TS** (`knip`, `eslint`, or built-in zero-dep fallback scanner across any repo layout—no `src/` folder required), **Python** (`ruff`, `vulture`), **Go** (`go vet`, `deadcode`), and **Rust** (`cargo check`)—zero unpinned downloads, zero file mutations, and an explicit `UNSCANNED` banner whenever no local analyzer is installed.

<details>
<summary><strong>Action Inputs &amp; Outputs Reference</strong></summary>

| Input | Default | Description |
| :--- | :---: | :--- |
| `working-directory` | `.` | Directory to scan (relative to repository root) |
| `fail-on-dead` | `'false'` | Fail the CI step if candidate dead files are found (`'true'` or `'false'`) |
| `post-pr-comment` | `'true'` | Post or update a single idempotent PR comment on `pull_request` events |
| `upload-artifact` | `'true'` | Upload JSON and Markdown scan reports as workflow artifacts |

| Output | Description |
| :--- | :--- |
| `dead-files` | Number of candidate dead files detected |
| `trap-files` | Number of likely runtime trap files detected |
| `exports` | Number of unused export/symbol candidates detected |
| `lint-findings` | Number of unused local / unreachable lint findings |
| `report-path` | Path to generated Markdown report |

</details>

---

## What's Mechanically Locked & Hardened

Any cut touching these paths is **blocked and reverted automatically** (exit code `2`):

| Category | Locked Patterns |
| :--- | :--- |
| **Tests & snapshots** | `tests/`, `__tests__/`, `*.test.*`, `*.spec.*`, `*.snap`, `test_*.py`, `*_test.py`, `*_test.go`, `conftest.py` |
| **Manifests & lockfiles** | `package.json`, `package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `bun.lock*`, `pyproject.toml`, `go.mod`, `Cargo.toml` |
| **Build, lint & configs** | `.provedead.json`, `tsconfig*`, `eslint*`, `biome.json`, `prettier*`, `babel*`, `vitest/jest/playwright/knip/next/vite/svelte/remix/tailwind/postcss/drizzle/tsup/esbuild` configs, `wrangler.*`, `prisma/schema.prisma` |
| **CI, infra & migrations** | `.github/workflows/`, `Dockerfile`, `Makefile`, `.env*`, `migrations/`, `*_migrations/`, `alembic/` |

**Runtime safety & verification layer (`v0.6.1`):**

- **Deterministic Confidence Engine + Runtime-Dispatch Path Guardrail (0 AI tokens):** `provedead scan` scores every candidate as `HIGH`, `MEDIUM`, `LOW`, or `UNKNOWN`, attaches module import impact (`imports`/`importedBy`), and caches unchanged repo scans in `.git/provedead-scan-cache.json`. Files inside runtime/registry convention directories (`plugins/`, `handlers/`, `webhooks/`, `jobs/`, `cron/`, `tasks/`, `listeners/`, `routes/`, `controllers/`, `workers/`) are automatically capped at `MEDIUM` (`NEEDS_REVIEW`) so `--mode auto` can never auto-delete DB- or registry-loaded code.
- **Multi-Level Modes (`scan` / `assisted` / `auto`) & Confidence Lock:** Level 1 `scan` (including `scan --diff [base]`) is strictly read-only; Level 2 `assisted` (default) requires user review; Level 3 `auto` (`--mode auto`) mechanically refuses any cut without `--confidence HIGH` and blocks runtime-dispatch paths or framework-convention file deletions even if `--confidence HIGH` is passed. In **all** modes, `LOW` and `UNKNOWN` cuts are blocked (`exit 2`).
- **Verified Zero-Loss Backup Rollback (`rollbackVerified`):** On failed verify, timeout, or `SIGINT`/`SIGTERM`, tracked files revert via `git reset --hard`, untracked files move to `.git/provedead-backups/<timestamp>/` with integrity checks (never deleting originals if backup fails), and `safeRevertTo()` verifies `HEAD` + working-tree cleanliness before reporting `rollbackVerified: true`.
- **Optional Multi-Step `verifySteps` & Explicit Git Staging:** Configure named gates in `.provedead.json` (`build`, `typecheck`, `lint`, `test`) with before-vs-after receipt summaries. Stages only verified cut files (supporting both unstaged `rm`/`mv` and staged `git rm`/`git mv`), validates git identity upfront in `init`, and unstages cleanly on commit/hook failures.
- **Symlink-Hardened `--clean`, Direct Execution & Signal/Timeout Tree Kill:** Walks every `--clean` segment with `lstatSync` + `realpathSync`, executes simple/array commands via `shell: false`, kills entire process trees on `--timeout` or `SIGINT`/`SIGTERM`, tail-truncates oversized failure logs, handles non-ASCII UTF-8 & space-containing paths safely (`core.quotepath=false` + `-z`), and auto-recovers stale dead-PID `.git/provedead.lock` files.

<details>
<summary><strong>Optional: Advanced CLI flags &amp; <code>.provedead.json</code> config</strong></summary>

Most users never need CLI flags—`provedead` reads `.provedead.json` or auto-detects from your project files. If you want explicit overrides:

| Command | Optional Flags |
| :--- | :--- |
| `node provedead.mjs scan` | `--json`, `--no-cache`, `--diff [base]` |
| `node provedead.mjs init` | `--mode assisted\|auto`, `--verify "<cmd>"`, `--clean "dist,.next"`, `--protect "src/billing"`, `--timeout <sec>`, `--allow-detached` |
| `node provedead.mjs commit-cut` | `--reason "<evidence>"` (required), `--target "<name>"`, `--confidence HIGH\|MEDIUM\|LOW\|UNKNOWN`, `--files "<a,b>"` |
| `node provedead.mjs skip` | `--target "<name>"`, `--reason "<why live>"` |
| `node provedead.mjs receipt` | `--json`, `--close`, `--no-history` |
| `node provedead.mjs board` | `--input "<file.jsonl>"`, `--out "<file.html>"`, `--no-open` |
| `node provedead.mjs abort` | *(restores base branch &amp; cleans stale sessions)* |

Or save repo defaults once in `.provedead.json` (`verify` accepts a string or direct argv array for `shell: false`, or use `verifySteps` for named multi-gate pipelines):

```json
{
  "mode": "assisted",
  "verifySteps": [
    { "name": "typecheck", "cmd": ["pnpm", "run", "typecheck"] },
    { "name": "test", "cmd": ["pnpm", "test"] }
  ],
  "clean": ["dist"],
  "protect": ["src/billing", "src/plugins"],
  "timeoutSec": 300
}
```

</details>

---

## Limitations

- **Static `HIGH` ≠ 100% production safety.** `HIGH` means zero static/local references were found in the repository—not a mathematical proof that external webhooks, DB/CMS-stored plugin names, or runtime reflection won't call it in production. Lock sensitive dynamic directories explicitly via `.provedead.json` `"protect"`.
- **Rollback restores local git and files only.** `provedead` cannot reverse external side effects (such as database writes or live HTTP calls triggered by a test script)—never run a `verify` command that mutates production state.
- **Never run on untrusted repositories.** `init` and `commit-cut` execute the repo's verification command; inspect the detected command via `scan` first and only run `provedead` on codebases you trust.
- **Guardrail, not a sandbox.** Built to catch honest mistakes and agent workflow drift, not malicious shell scripts.
- **No auto-removal of dependencies or comments.** Unused deps are advisory only (no lockfile churn); comments are never auto-deleted.
- **`--clean` only wipes untracked, non-symlink directories.** Any directory containing git-tracked files or symlink components is refused automatically.

---

## FAQ

**Will `provedead` delete files without asking me?**
No. Default mode is Level 2 (`assisted`): it runs read-only `scan` first, shows evidence + the detected verify command, asks for confirmation, works on an isolated `provedead/cut-*` branch, and gives you an exact 2-line `Undo all` command. For pure inspection, use `/provedead-scan`.

**What if a plugin or handler is loaded by name from a database or external config?**
Static analysis cannot see inside your production database. `provedead` mitigates this in three layers: runtime-dispatch paths (`plugins/`, `handlers/`, `webhooks/`, `jobs/`, `cron/`, `routes/`, `controllers/`, `workers/`) are capped at `MEDIUM` (blocked from `--mode auto`), teams can lock custom folders permanently in `.provedead.json` `"protect"`, and every accepted cut sits in its own reversible atomic commit.

**Does it work if my repo doesn't have `knip` or `eslint` installed?**
Yes. For JS/TS repos without local `knip`/`eslint`, `provedead scan` falls back to its built-in zero-dependency graph & Tarjan SCC dead-cycle scanner across `git ls-files -z` (works with any folder layout, no `src/` required) and clearly marks the report as `FALLBACK`. In fallback mode a file is `HIGH` only with full proof: no importer, no mention of its path/name/stem in any tracked file, it exports something, it is not under a script/example/docs/convention directory or named like a default entry (`index`, `main`, `server`...), no convention-loading framework (Nuxt, Docusaurus, Expo Router, `@fastify/autoload`...) owns it, and no non-literal `import()`/`require()` can reach its directory. Anything short of that stays `MEDIUM` and the finding says why. Nested `package.json` files (monorepo workspaces) count as entrypoints for their own directory, and exports re-exported through a public package index (`export *`, `export { a } from`) are kept as public API. For Python/Go/Rust without local tools installed, it reports `UNSCANNED` honestly instead of faking a clean result.

**Does `provedead` send my code anywhere or auto-update silently?**
Never. `provedead` has `0` external dependencies, makes zero network requests, stores local history only in `~/.provedead/history.jsonl`, and only updates when you run your package/plugin manager (or opt into Claude Code's marketplace auto-update yourself).

---

## Verify This Repo

```bash
npm test                  # real-git integration tests
npm run bench:accuracy    # accuracy & safety gate against the pinned corpus (clones 5 repos once)
npm run release:check     # every version string matches package.json and CHANGELOG has the entry
```

Every release is built by [.github/workflows/release.yml](./.github/workflows/release.yml) only after the consistency check, the tests on Ubuntu and Windows, and the accuracy gate pass. The source tarball is a plain `git archive` of the tag with `SHA256SUMS` and a GitHub build-provenance attestation:

```bash
gh release download v0.6.1 -R zero8-root/provedead -p 'provedead-*.tar.gz' -p SHA256SUMS
sha256sum -c SHA256SUMS
gh attestation verify provedead-0.6.1.tar.gz -R zero8-root/provedead

# Rebuild it yourself from the tag: the output is byte-identical to the published tarball
git -c core.autocrlf=false archive --format=tar.gz --prefix=provedead-0.6.1/ v0.6.1 | sha256sum
```

What changed between versions, including every change to detection behavior, is in [CHANGELOG.md](./CHANGELOG.md).

Runs 40 fast unit and property tests for the JS/TS lexer, the `package.json`/workspace entry matcher and the fallback `HIGH` proof rules ([tests/unit/](./tests/unit/), including seeded fuzzing of the lexer's line-preservation invariants and a ReDoS guard for `exports` wildcards) plus 70 real-git integration tests ([tests/provedead.test.mjs](./tests/provedead.test.mjs)) on Ubuntu and Windows via GitHub Actions: `knip`-mode computed-key namespace dispatch (`registry[fnName]` → `LOW · KEEP_TRAP`), `package.json` script glob skipping & `cd`/`--cwd`/`--prefix` script path resolution, brace-depth `module.exports` key parsing (nested values & method shorthand), unclosed-quote (JSX apostrophe) unmasking, single-pass JS/TS literal masking (ignoring docs/code inside template strings), Storybook convention detection & auto-mode protection, structured `package.json` entrypoint & wildcard `exports` matching, exact 1-based declaration line numbers, case-insensitive & nested-symlink `--clean` hardening, strict CLI flag & `.provedead.json` validation (rejecting duplicate/valueless/malformed flags and trivial `|| true` commands), staged-new (`A `) backup rollback & collision protection, working local `knip`/`eslint` protected-path filtering & honest empty-stdout/exit-2 crash fallback, barrel `index.ts` / 1-char stem / `$`-identifier graph resolution, JSX self-closing & `if (...)`/`export default` regex lexer handling, Next.js App/Pages Router reserved-export & convention-file locking (`generateMetadata`, `register`, `GET`, `revalidate`, `manifest.ts`, `opengraph-image.tsx` → `LOW · KEEP_TRAP`), mechanical `--mode auto` runtime-dispatch & framework-convention deletion blocks even when `--confidence HIGH` is passed, `scan --diff` branch/PR scoping, `ci-report.mjs` HTML/Markdown escaping, `=false` booleans, Python/Go/Rust `--fail-on-dead`, and UTF-8/space CLI paths, `node:vm`-verified `board.html` XSS prevention & `.hta` rejection, lexer-aware `readJsonSafe()` preserving `**/*` globs & UTF-8 BOM, dirty-file & flag-keyed scan cache invalidation, monorepo subdirectory `init`/`scan`/`--protect`/`--files` parity, SHA-pinned GitHub Actions & fork-safe bot-scoped PR comment guards, plugin/marketplace/Gemini-extension & GitHub Action metadata validation, deterministic confidence classification (`HIGH`/`MEDIUM`/`LOW`/`UNKNOWN`) + module import impact, multi-level modes (`assisted`/`auto`), post-rollback `rollbackVerified` check, multi-step `verifySteps` pipelines with before/after receipt gates, zero-flag auto-detect (`npm`/`pnpm`/`yarn`/`bun`), non-ASCII UTF-8 & space-containing filename handling, staged `git rm`/`git mv` cuts, `SIGINT`/`SIGTERM` process-tree cleanup & atomic stale-lock recovery, upfront git identity validation & clean commit-error unstaging, Tarjan SCC dead-cycle detection, direct `shell: false` execution, git worktrees, and exact undo.

## License

[MIT](./LICENSE)
