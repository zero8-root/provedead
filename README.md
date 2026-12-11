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
  A zero-dependency git &amp; verification harness + Agent Skill so every dead-code cut is evidenced, verified, and reversible.
</p>

<p align="center">
  <a href="https://github.com/zero8-root/provedead/actions/workflows/test.yml"><img alt="CI Tests" src="https://github.com/zero8-root/provedead/actions/workflows/test.yml/badge.svg"></a>
  <a href="https://github.com/zero8-root/provedead/releases/latest"><img alt="version" src="https://img.shields.io/badge/version-0.5.1-0f172a?style=flat-square"></a>
  <img alt="node" src="https://img.shields.io/badge/node-%3E%3D20-10b981?style=flat-square">
  <img alt="dependencies" src="https://img.shields.io/badge/dependencies-0-10b981?style=flat-square">
  <img alt="license" src="https://img.shields.io/badge/license-MIT-334155?style=flat-square">
</p>

<p align="center">
  <sub>
    <a href="#install--use-zero-flags-needed">Install</a> &nbsp;&middot;&nbsp;
    <a href="#how-it-works">How It Works</a> &nbsp;&middot;&nbsp;
    <a href="#without-vs-with-provedead">Benchmark</a> &nbsp;&middot;&nbsp;
    <a href="#local-0v-audit-bench-provedead-board">0V Audit Bench</a> &nbsp;&middot;&nbsp;
    <a href="#team-ci-reusable-github-action">Team CI</a> &nbsp;&middot;&nbsp;
    <a href="#whats-mechanically-locked--hardened">Safety</a>
  </sub>
</p>

<p align="center">
  <img alt="provedead — Prove code is dead before you cut it" src="./assets/hero-banner.png" width="100%">
</p>

---

## Install & Use (Zero Flags Needed)

**Universal Agent Skills** *(Claude Code, Codex, Cursor, Antigravity, Windsurf, ...)*:

```bash
npx skills add zero8-root/provedead
```

**Native `/plugin` Marketplace:**

| Platform | Install | Update |
| :--- | :--- | :--- |
| **Claude Code** | `/plugin marketplace add zero8-root/provedead`<br>`/plugin install provedead@provedead` | `/plugin marketplace update provedead`<br>`claude plugin update provedead@provedead` *(then `/reload-plugins`)* |
| **OpenAI Codex** | `codex plugin marketplace add zero8-root/provedead`<br>`codex plugin add provedead@provedead` | `codex plugin marketplace upgrade provedead` |
| **GitHub Copilot CLI** | `/plugin marketplace add zero8-root/provedead`<br>`/plugin install provedead@provedead` | `/plugin update provedead` *(or `copilot plugin update provedead`)* |
| **Antigravity CLI** | `agy plugin install https://github.com/zero8-root/provedead` | `agy plugin install https://github.com/zero8-root/provedead` *(re-run)* |

> **Update & Uninstall:** For `skills` CLI, run `npx skills update` (or `npx skills remove provedead provedead-scan provedead-diff`). To uninstall a plugin, run `/plugin remove provedead` (Claude Code), `codex plugin remove provedead` (Codex), `copilot plugin uninstall provedead` (Copilot CLI), or `agy plugin uninstall provedead` (Antigravity). `provedead` never auto-updates or phones home in the background.

Invoke a skill inside any git repo—**no flags required** (`provedead` auto-detects `npm`/`pnpm`/`yarn`/`bun`, your verify command, and untracked build folder from `package.json`, `tsconfig.json`, `pyproject.toml`, `go.mod`, or `Cargo.toml`):

| Skill | What It Does | Claude Code / Antigravity / Cursor | OpenAI Codex |
| :--- | :--- | :---: | :---: |
| **`provedead`** | Full-repo scan, triage, isolated branch, atomic verified cuts & receipt | `/provedead` | `$provedead` |
| **`provedead-scan`** | Strictly read-only audit & trap pre-screen (zero file/git edits) | `/provedead-scan` | `$provedead-scan` |
| **`provedead-diff`** | PR / branch-scoped cleanup on changed files only (daily driver) | `/provedead-diff` | `$provedead-diff` |

> Each agent binds `name` in `SKILL.md` to its native prefix (`/` or `$`) automatically, or triggers from natural prompts like *"clean up dead code with provedead"*. See [INSTALL.md](./INSTALL.md) for sandboxed-agent tips, manual setup, and standalone CLI usage.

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

> **Honest note:** Modern coding agents already triage small repos well—`provedead` doesn't claim to outsmart them. The `provedead` card is an **`n=1` end-to-end workflow verification** using local `knip`/`eslint` + agent triage (not a statistical comparison against stock `n=10`, and not from the built-in fallback scanner alone). `provedead` exists to enforce the mechanical git & verification safety rails that stock agents skipped in **10/10** runs, plus deterministic trap pre-screening (`scan`) and local audit history (`board`).

<details>
<summary><strong>View full benchmark breakdown table</strong></summary>

| Approach | Runtime Checks (11 Hidden/Unit) | Dead-Code Recall | Git Safety | Rollback |
| :--- | :--- | :---: | :--- | :--- |
| **`knip --fix` + `eslint --fix`** *(fair `knip.json`)* | **FAILED** — broke unit tests + 4 hidden runtime traps (`tsc` still passed) | 33% | Dirty on `main` (13 files) | Manual |
| **Stock AI Agent** *(`flash`, no skill, `n=10`)* | Passed 10/10 runs | 100% | **Dirty on `main` (`0` commits in 10/10 runs)** | Manual |
| **`provedead`** *(`flash` + `SKILL.md` + `provedead.mjs` + local `knip`/`eslint`, `n=1` E2E)* | **Passed (`11/11`)** | **100%** | **Isolated branch + 7 atomic commits + locked test/config paths** | **2-line `Undo all`** |

</details>

---

## Local 0V Audit Bench (`provedead board`)

Every completed session (`receipt --close`) logs a 1-line record locally to `~/.provedead/history.jsonl` (100% local, zero cloud, zero dependencies). Run `provedead.mjs board` anytime to audit every atomic cut commit, inspect spared live traps, copy the 2-line rollback, or export a PNG summary card:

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

## Team CI (Reusable GitHub Action)

Run `provedead` read-only dead-code and runtime-trap screening on every Pull Request—uploads JSON & Markdown reports as workflow artifacts and maintains one idempotent PR comment:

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
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: npm ci # or pnpm/yarn/bun install so local analyzers are present
      - uses: zero8-root/provedead@v0.5.1
        with:
          post-pr-comment: 'true'
          upload-artifact: 'true'
          fail-on-dead: 'false' # set 'true' to gate PRs on dead-file candidates
```

Works across **JS/TS** (`knip`, `eslint`, or built-in zero-dep fallback scanner across any repo layout—no `src/` folder required), **Python** (`ruff`, `vulture`), **Go** (`go vet`, `deadcode`), and **Rust** (`cargo check`)—zero unpinned downloads, zero file mutations, and an explicit `UNSCANNED` banner whenever no local analyzer is installed.

---

## What's Mechanically Locked & Hardened

Any cut touching these paths is **blocked and reverted automatically** (exit code `2`):

| Category | Locked Patterns |
| :--- | :--- |
| **Tests & snapshots** | `tests/`, `__tests__/`, `*.test.*`, `*.spec.*`, `*.snap`, `test_*.py`, `*_test.py`, `*_test.go`, `conftest.py` |
| **Manifests & lockfiles** | `package.json`, `package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `bun.lock*`, `pyproject.toml`, `go.mod`, `Cargo.toml` |
| **Build, lint & configs** | `.provedead.json`, `tsconfig*`, `eslint*`, `biome.json`, `vitest/jest/playwright/knip/next/vite` configs |
| **CI, infra & migrations** | `.github/workflows/`, `Dockerfile`, `Makefile`, `.env*`, `migrations/`, `prisma/migrations/` |

**Runtime safety & confidence architecture (`v0.5.1`):**

- **Deterministic Confidence & Risk Engine (0 AI tokens):** `provedead scan` scores every candidate as `HIGH`, `MEDIUM`, `LOW`, or `UNKNOWN` (`SAFE_CANDIDATE` / `NEEDS_REVIEW` / `KEEP_TRAP`), attaches module import impact (`imports` / `importedBy`), and caches unchanged repo scans in `.git/provedead-scan-cache.json` (keyed by `HEAD` + working-tree status). Works across any repo layout via `git ls-files -z` with full non-ASCII UTF-8 safety (`core.quotepath=false`) and an honest `FALLBACK` / `UNSCANNED` status.
- **Multi-Level Modes (`scan` / `assisted` / `auto`) & Confidence Lock:** Level 1 `scan` is strictly read-only; Level 2 `assisted` (default) requires user review; Level 3 `auto` (`--mode auto`) mechanically refuses any cut without `--confidence HIGH`. In **all** modes, `LOW` and `UNKNOWN` cuts are blocked (`exit 2`)—*when uncertain, don't delete*.
- **Verified Zero-Loss Backup Rollback (`rollbackVerified`):** On failed verify, timeout, or `SIGINT`/`SIGTERM`, tracked files revert via `git reset --hard`, untracked files move to `.git/provedead-backups/<timestamp>/` with integrity checks (never deleting originals if backup fails), and `safeRevertTo()` verifies `HEAD` + working-tree cleanliness before reporting `rollbackVerified: true`.
- **Optional Multi-Step `verifySteps` & Explicit Git Staging:** Configure named gates in `.provedead.json` (`build`, `typecheck`, `lint`, `test`) with before-vs-after receipt summaries. Stages only verified cut files (supporting both unstaged `rm`/`mv` and staged `git rm`/`git mv`), validates git identity upfront in `init`, and unstages cleanly on commit/hook failures.
- **Symlink-Hardened `--clean`, Direct Execution & Signal/Timeout Tree Kill:** Walks every `--clean` segment with `lstatSync` + `realpathSync`, executes simple/array commands via `shell: false`, kills entire process trees on `--timeout` or `SIGINT`/`SIGTERM`, tail-truncates oversized failure logs, and auto-recovers stale dead-PID `.git/provedead.lock` files.

<details>
<summary><strong>Optional: Advanced CLI flags &amp; <code>.provedead.json</code> config</strong></summary>

Most users never need CLI flags—`provedead` reads `.provedead.json` or auto-detects from your project files. If you want explicit overrides:

| Command | Optional Flags |
| :--- | :--- |
| `node provedead.mjs scan` | `--json`, `--no-cache` |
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
  "protect": ["src/billing"],
  "timeoutSec": 300
}
```

</details>

---

## Limitations

- **Tests passing ≠ production safety.** External webhooks, DB/CMS string dispatch, or reflection outside local tests cannot be caught by local verification.
- **Never run on untrusted repositories.** `init` and `commit-cut` execute the repo's verification command in a shell; inspect the detected command via `scan` first and only run `provedead` on codebases you trust.
- **Guardrail, not a sandbox.** Built to catch honest mistakes and agent workflow drift, not malicious shell scripts.
- **No auto-removal of dependencies or comments.** Unused deps are advisory only (no lockfile churn); comments are never auto-deleted.
- **`--clean` only wipes untracked, non-symlink directories.** Any directory containing git-tracked files or symlink components is refused automatically.

---

## Verify This Repo

```bash
npm test
```

Runs 36 real-git integration tests ([tests/provedead.test.mjs](./tests/provedead.test.mjs)) on Ubuntu and Windows via GitHub Actions: plugin/marketplace manifest & GitHub Action metadata validation, deterministic confidence classification (`HIGH`/`MEDIUM`/`LOW`/`UNKNOWN`) + module import impact, git-keyed scan cache + auto-invalidation, multi-level modes (`assisted`/`auto`) + mechanical `LOW`/`UNKNOWN` block, post-rollback `rollbackVerified` check, multi-step `verifySteps` pipelines with before/after receipt gates, zero-flag auto-detect (`npm`/`pnpm`/`yarn`/`bun`), non-ASCII UTF-8 & space-containing filename handling, staged `git rm`/`git mv` cuts, `SIGINT`/`SIGTERM` process-tree cleanup & dead-PID stale-lock recovery, upfront git identity validation & clean commit-error unstaging, Tarjan SCC dead-cycle detection, symlink escape protection, verified untracked-file backup & failure preservation, explicit git staging (`--files` + verify-generated file guard), direct `shell: false` execution, git worktrees, `board` HTML generation, CI PR report formatting, and exact undo.

## License

[MIT](./LICENSE)
