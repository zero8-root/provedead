<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/logo-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="./assets/logo.png">
    <img alt="provedead logo" src="./assets/logo.png" width="140">
  </picture>
</p>

<h1 align="center">provedead</h1>

<p align="center">
  <strong>A deterministic git &amp; verification harness + lean Agent Skill for dead-code cleanup.</strong><br>
  <em>"Every cut is evidenced, verified, and reversible."</em>
</p>

<p align="center">
  <img alt="version" src="https://img.shields.io/badge/version-0.2.0-0f172a">
  <img alt="node" src="https://img.shields.io/badge/node-%3E%3D20-10b981">
  <img alt="dependencies" src="https://img.shields.io/badge/dependencies-0-10b981">
  <img alt="license" src="https://img.shields.io/badge/license-MIT-334155">
</p>

Named after the electrical safety procedure **proving dead**—verifying a circuit carries no current before cutting.

---

## Why This Exists (The Honest Version)

Before writing `SKILL.md`, we ran a benchmark on a neutral 22-file TypeScript fixture ([benchmarks/README.md](./benchmarks/README.md)):

- **`knip --fix --allow-remove-files` + `eslint --fix`** (even with a fair `knip.json`) broke unit tests and **4 of 10 hidden runtime behaviors** (dynamic `import()`, `Worker` URLs, JSON config dispatch, dynamic lookups)—while `tsc` still compiled cleanly.
- **A stock coding agent (`flash`, no skill, `n = 10` runs)** already passed **10/10** hidden runtime tests and hit **100% recall** on the small fixture—**but edited directly on `main` with `0` commits in `10/10` runs.**

So let's be straight about what `provedead` is and isn't:
- It is **not** magic prompt engineering that claims to outsmart modern models on small repos.
- It **is** a zero-dependency **deterministic safety harness** (`skills/provedead/scripts/provedead.mjs`) plus a lean `SKILL.md` that forces any dead-code cleanup to happen **off your base branch, one verified atomic commit at a time, with mechanical locks on tests/configs, automatic root-level rollback on failure, and a receipt generated directly from git.**

---

## What `provedead.mjs` Enforces Mechanically

| Guardrail | How It Works |
| :--- | :--- |
| **Clean Tree & Base Branch Tracking** | Refuses dirty working trees. Records exact `BASE_BRANCH` and `BASE_SHA` (never assumes `main`; works in git worktrees via `git rev-parse --git-path`). |
| **Baseline Gate & Stale-Build Cleanup** | Runs your `--verify` command before touching anything, with optional `--clean <dir>` (e.g., `--clean dist,.next`) that wipes untracked build output before every verify so deleted sources cannot falsely pass against stale artifacts. Refuses `--clean` on any directory containing git-tracked files. |
| **Protected-Path Lock (`+ --protect`)** | Automatically blocks and reverts any cut touching tests, snapshots, manifests/lockfiles (`package.json`, `pyproject.toml`, `go.mod`, `Cargo.toml`), build/lint/framework configs (`tsconfig*`, `eslint*`, `biome.json`, `next/vite/vitest/jest/playwright/knip`), `.github/workflows/`, `Dockerfile`, `.env*`, `migrations/`, plus any custom `--protect <path>`. |
| **Root-Level Hard Rollback** | On verification failure or protected-path violation, runs `git reset --hard <lastSha> && git clean -fd` from the repo root—correctly undoing `git add`, `git rm`, untracked files, and subdirectory edits. |
| **Rogue-Commit Detection** | Verifies `HEAD === lastRecordedSha` before every cut so stray manual/agent commits cannot silently bypass protected-path checks. |
| **Cross-Shell Git Receipt & Undo** | Computes line stats, commit SHAs, reverts, blocks, and skips directly from git + session logs, printing 2-line undo commands that work on bash, zsh, PowerShell 5.1, and cmd. |

---

## Real Output (Verbatim `PROVEDEAD RECEIPT`)

Captured from an end-to-end run on `benchmarks/fixture` (`flash` + `skills/provedead`):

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

Undo all:  git checkout main && git branch -D provedead/cut-20261210-171622
```

---

## Install & Use

```bash
npx skills add zero8-root/provedead --skill provedead
```

Works with Antigravity, Claude Code, Cursor, Codex, or standalone from the terminal without an AI agent. See [INSTALL.md](./INSTALL.md) for manual setup and CLI usage.

---

## Limitations (Read Before Running)

- **Tests passing ≠ production safety.** External webhooks, CMS/DB string dispatch, reflection, or untested runtime paths cannot be caught by local verification. The harness can only auto-revert what your `--verify` command catches.
- **Guardrail, not a security sandbox.** An adversarial agent with shell access could still modify `.git/provedead-session.json` or ignore the script; `provedead.mjs` is designed to catch honest mistakes and workflow drift, not malicious agents.
- **Dependencies & comments are out of scope in v0.2.** Unused dependencies are reported as advisory only (no lockfile churn); comments are never auto-deleted.
- **Language coverage.** The deterministic harness (`provedead.mjs`) is language-agnostic and protects JS/TS, Python, Go, Rust, and CI configs; `references/` includes dedicated triage guides for JS/TS/Node/Next.js and Python/Go/Rust.

---

## Verify This Repo

```bash
# Run real-git harness tests (9 tests: stale dist cleanup, worktrees, git add/rm rollback,
# multi-language protected paths + --protect, rogue commits, stale abort, cross-shell undo)
npm test
```

## License

[MIT](./LICENSE)
