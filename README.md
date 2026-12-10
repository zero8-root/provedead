<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/logo-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="./assets/logo.png">
    <img alt="provedead logo" src="./assets/logo.png" width="136">
  </picture>
</p>

<h1 align="center">provedead</h1>

<p align="center">
  <strong>Prove code is dead before you cut it.</strong><br>
  A zero-dependency git &amp; verification harness + Agent Skill so every dead-code cut is evidenced, verified, and reversible.
</p>

<p align="center">
  <a href="https://github.com/zero8-root/provedead/actions/workflows/test.yml"><img alt="CI Tests" src="https://github.com/zero8-root/provedead/actions/workflows/test.yml/badge.svg"></a>
  <img alt="version" src="https://img.shields.io/badge/version-0.2.0-0f172a">
  <img alt="node" src="https://img.shields.io/badge/node-%3E%3D20-10b981">
  <img alt="dependencies" src="https://img.shields.io/badge/dependencies-0-10b981">
  <img alt="license" src="https://img.shields.io/badge/license-MIT-334155">
</p>

---

## Install & Use (Zero Flags Needed)

```bash
npx skills add zero8-root/provedead
```

Then just invoke a skill inside your repo—**no flags required** (`provedead` auto-detects your verify command and build folder from `package.json`, `tsconfig.json`, `pyproject.toml`, `go.mod`, or `Cargo.toml`):

| Skill | What It Does | Claude Code / Antigravity / Cursor | OpenAI Codex |
| :--- | :--- | :---: | :---: |
| **`provedead`** | Full-repo scan, triage, isolated branch, atomic verified cuts & receipt | `/provedead` | `$provedead` |
| **`provedead-scan`** | Strictly read-only audit & trap pre-screen (zero file/git edits) | `/provedead-scan` | `$provedead-scan` |
| **`provedead-diff`** | PR / branch-scoped cleanup on changed files only (daily driver) | `/provedead-diff` | `$provedead-diff` |

> Each agent binds `name` in `SKILL.md` to its native prefix (`/` or `$`) automatically, or triggers from natural prompts like *"clean up dead code with provedead"*. See [INSTALL.md](./INSTALL.md) for manual setup and standalone CLI usage.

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

## Without vs. With `provedead`

Measured on our neutral 22-file TypeScript fixture ([benchmarks/README.md](./benchmarks/README.md)):

| Approach | Runtime Checks (11 Hidden/Unit) | Dead-Code Recall | Git Safety | Rollback |
| :--- | :--- | :---: | :--- | :--- |
| **`knip --fix` + `eslint --fix`** *(fair `knip.json`)* | **FAILED** — broke unit tests + 4 hidden runtime traps (`tsc` still passed) | 33% | Dirty on `main` | Manual |
| **Stock AI Agent** *(`flash`, no skill, `n=10`)* | Passed 10/10 runs | 100% | **Dirty on `main` (`0` commits in 10/10 runs)** | Manual |
| **`provedead`** *(`flash` + `SKILL.md` + `provedead.mjs`)* | **Passed (`11/11`)** | **100%** | **Isolated branch + 7 atomic commits + locked test/config paths** | **2-line `Undo all`** |

> **Honest note:** Modern coding agents already triage small repos well—`provedead` doesn't claim to outsmart them. It exists to enforce the mechanical git & verification safety rails that stock agents skipped in **10/10** runs, plus deterministic trap pre-screening (`scan`) and local history tracking (`board`).

---

## How It Works

```text
1. scan         Run local knip/eslint → separate [DEAD?] from [TRAP?] (dynamic import, Worker, exports, arity)
2. init         Auto-detect verify/clean → clean-tree gate → isolated branch → passing baseline check
3. commit-cut   1 cut → protected-path lock → wipe stale dist/ → verify → atomic commit (or hard-revert)
4. receipt      Real git stats + skipped false positives + cross-shell 2-line undo + log to local board
```

Named after the electrical safety procedure **proving dead**—verifying a circuit carries zero voltage before cutting a wire.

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

## What's Mechanically Locked

Any cut touching these paths is **blocked and reverted automatically** (exit code `2`):

- **Tests & snapshots:** `tests/`, `__tests__/`, `*.test.*`, `*.spec.*`, `*.snap`, `test_*.py`, `*_test.go`, `conftest.py`
- **Manifests & lockfiles:** `package.json`, `package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `pyproject.toml`, `go.mod`, `Cargo.toml`
- **Build, lint & framework configs:** `.provedead.json`, `tsconfig*`, `eslint*`, `biome.json`, `vitest/jest/playwright/knip/next/vite` configs
- **CI, infra, secrets & migrations:** `.github/workflows/`, `Dockerfile`, `Makefile`, `.env*`, `migrations/`, `prisma/migrations/`

<details>
<summary><strong>Optional: Advanced CLI flags &amp; <code>.provedead.json</code> config</strong></summary>

Most users never need CLI flags—`provedead` reads `.provedead.json` or auto-detects from your project files. If you want explicit overrides:

| Command | Optional Flags |
| :--- | :--- |
| `node provedead.mjs scan` | `--json` |
| `node provedead.mjs init` | `--verify "<cmd>"`, `--clean "dist,.next"`, `--protect "src/billing"`, `--allow-detached` |
| `node provedead.mjs commit-cut` | `--reason "<evidence>"` (required), `--target "<name>"` |
| `node provedead.mjs skip` | `--target "<name>"`, `--reason "<why live>"` |
| `node provedead.mjs receipt` | `--json`, `--close`, `--no-history` |
| `node provedead.mjs board` | `--input "<file.jsonl>"`, `--out "<file.html>"`, `--no-open` |
| `node provedead.mjs abort` | *(restores base branch &amp; cleans stale sessions)* |

Or save repo defaults once in `.provedead.json`:

```json
{
  "verify": "npm run build && npm test",
  "clean": ["dist"],
  "protect": ["src/billing"]
}
```

</details>

---

## Limitations

- **Tests passing ≠ production safety.** External webhooks, DB/CMS string dispatch, or reflection outside local tests cannot be caught by local verification.
- **Guardrail, not a sandbox.** Built to catch honest mistakes and agent workflow drift, not malicious shell scripts.
- **No auto-removal of dependencies or comments.** Unused deps are advisory only (no lockfile churn); comments are never auto-deleted.
- **`--clean` only wipes untracked directories.** Any directory containing git-tracked files is refused automatically.

---

## Verify This Repo

```bash
npm test
```

Runs 12 real-git integration tests ([tests/provedead.test.mjs](./tests/provedead.test.mjs)) on Ubuntu and Windows via GitHub Actions: zero-flag auto-detect, `.provedead.json` lock, `scan` trap pre-screening, stale `dist/` cleanup, `git add`/`git rm` rollback, git worktrees, multi-language protected paths, rogue commits, `board` HTML generation, and exact undo.

## License

[MIT](./LICENSE)
