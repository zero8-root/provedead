---
name: provedead
description: >-
  Evidence-first dead-code cleanup backed by a deterministic git and
  verification harness (scripts/provedead.mjs). Use when asked to remove
  unused files, dead exports, unused imports/variables, or unreachable code
  so every cut is evidenced, verified, atomically committed on an isolated
  branch, and cleanly reversible.
argument-hint: "[scan|assisted|auto|diff|board]"
---

# provedead

> *"I've seen 'unused' code take down prod at 3 AM. Prove it's dead, cut one target at a time, and let the harness hold `git reset`."*

`provedead` acts as a deterministic **git & verification layer** between AI edits and your repository history. It pairs static analysis triage with a zero-dependency runner script ([scripts/provedead.mjs](./scripts/provedead.mjs)) that enforces branch isolation, baseline verification, protected-path guards, explicit file staging, atomic per-cut commits, verified backup rollback on failure, and a receipt built directly from real git diffs.

**Honest scope:**
- **Static `HIGH` ≠ 100% production guarantee.** `HIGH` means zero static/local references were found in the repository; external webhooks, DB/CMS-driven plugin registries, or reflection outside local tests can still exist. Paths matching runtime-dispatch conventions (`plugins/`, `handlers/`, `webhooks/`, `jobs/`, `cron/`, `routes/`, `controllers/`, `workers/`, etc.) are capped at `MEDIUM` (`NEEDS_REVIEW`) automatically.
- **Fallback `HIGH` needs proof, not just zero references.** Without local `knip`/`eslint`, an orphan file is `HIGH` only if it exports something, lives outside script/example/docs/framework-convention directories, is not named like a default entry, and no convention-loading framework or non-literal `import()`/`require()` can reach it; otherwise it stays `MEDIUM` with a `Not proven dead in fallback mode` hint naming the reason. Exports re-exported through a public (non-private) workspace package index are `LOW` (public API).
- **Rollback restores git and local files only.** It cannot reverse external side effects (never use a verify command that mutates a production database or calls live external APIs).

---

## Mode Shorthands (Arguments to `/provedead`)

> **Fast Path (`/provedead board`):** Immediately run `node <path-to-this-skill>/scripts/provedead.mjs board`, print the returned `boardUrl` (`file:///...`) so the user can open it in one click if the terminal is sandboxed, and stop—do **not** scan the repo or read reference files.

Respect any argument passed after `/provedead`:

| Invocation | Level / Mode | Behavior |
| :--- | :--- | :--- |
| `/provedead scan` *(or `/provedead-scan`)* | **Level 1 (`scan`)** | Strictly read-only. Run `provedead.mjs scan`, report triaged candidates & traps, exit without touching files or git. |
| `/provedead` *(or `/provedead assisted`)* | **Level 2 (`assisted`, default)** | Scan first, present evidence + verify command, wait for user approval, then cut approved `HIGH`/`MEDIUM` items atomically. |
| `/provedead auto` | **Level 3 (`auto`)** | Confirm the verify command first, run `provedead.mjs init --mode auto`, and cut **only `HIGH` confidence** items. Skip all `MEDIUM`, `LOW`, and `UNKNOWN` items (`provedead.mjs` mechanically refuses non-`HIGH` cuts, runtime-dispatch paths, and framework-convention file deletions in `auto` mode). |
| `/provedead diff` *(or `/provedead-diff`)* | **PR / Branch Diff** | Follow the sibling `provedead-diff` procedure: scope triage strictly to files touched in the current branch or working diff. |
| `/provedead board` | **Local Audit UI** | Run `node <path-to-this-skill>/scripts/provedead.mjs board` to render/open the local `0V Audit Bench` (`~/.provedead/history.jsonl`). |

---

## Hard Rules

1. **Deterministic tools first, scan before cutting—and never run on untrusted repos.** Start with `provedead.mjs scan` (which computes deterministic `HIGH`/`MEDIUM`/`LOW`/`UNKNOWN` confidence and caches unchanged repo scans with 0 AI tokens). Only read source files for `MEDIUM`/`UNKNOWN` items that genuinely need review; never read the entire repository unnecessarily. Always display and confirm the detected verification command with the user before running `init`.
2. **When uncertain, don't delete.** Never cut `LOW` or `UNKNOWN` confidence candidates automatically—report them as `Keep` or `Needs Human Review`. In `auto` mode (`--mode auto`), only `HIGH` confidence cuts are permitted (`provedead.mjs` mechanically blocks anything else).
3. **Never bypass the harness.** Do not edit on the user's base branch, do not run `git commit` directly during a session, and never pass trivial verify commands (`true`, `echo`).
4. **Never run unpinned package downloads.** Only invoke locally installed tools (`./node_modules/.bin/knip`, `npm run lint`, `npm run typecheck`). Do not run unpinned `npx <tool>`.
5. **Never auto-delete comments or dependencies.** Comments can carry compiler/bundler/legal meaning (`@ts-expect-error`, `eslint-disable`, `webpackChunkName`, JSDoc types, license headers). Unused dependencies change lockfiles and require reinstalls on revert—report them as advisory only.
6. **Never touch protected paths.** Tests, snapshots, manifests/lockfiles, build/lint/framework configs, CI workflows, Dockerfiles, `.env*`, and `migrations/` are locked by `provedead.mjs` (plus any custom `--protect` paths). Never weaken a test or config to make a deletion pass.
7. **Clean build artifacts safely before verifying.** Pass `--clean dist` (or rely on auto-detected `tsconfig.json` `outDir`) so stale compiled artifacts cannot mask deleted sources. (`provedead.mjs` walks every path segment with `lstatSync`/`realpathSync` and refuses symlinks or git-tracked directories.)

---

## Workflow

### Step 1 — Read-Only Scan & Triage

1. Run the built-in read-only scanner first (uses local binaries only across JS/TS `knip`/`eslint`, Python `ruff`/`vulture`, Go `go vet`/`deadcode`, and Rust `cargo check`; auto-detects `npm`/`pnpm`/`yarn`/`bun`, `verify`, and `clean`; and pre-screens runtime traps):
   ```bash
   node <path-to-this-skill>/scripts/provedead.mjs scan
   ```
2. Before marking any finding as **Safe to Cut**, verify all four checks (load [references/never-touch.md](./references/never-touch.md), [references/lang-js-ts.md](./references/lang-js-ts.md), or [references/lang-python-go-rust.md](./references/lang-python-go-rust.md) as needed):
   - **Reachability:** Unreachable from every entrypoint (`main`, `exports`, `bin`, framework conventions, scripts). Isolated mutual cycles (`A <-> B`) with no live entry are dead.
   - **Dynamic & indirect references:** Not loaded via template `import(\`...\`)`, `new Worker(new URL(...))`, `import.meta.glob`, `require.context`, JSON/YAML config strings, or bracket property lookup (`registry[key]`).
   - **Runtime contracts & side effects:** Not imported solely for module side effects (`import './boot.js'`), not a signature whose parameter count matters at runtime (e.g., 4-arg error middleware `fn.length === 4`), and not a side-effectful call assigned to an unused variable (`const x = await save()` → drop `const x =`, keep `await save()`).
   - **Public API & declaration types:** Not part of package `exports` or referenced in emitted `.d.ts` signatures (`declaration: true`).
3. Present a concise triage table (`Cut` vs `Keep — False Positive` vs `Advisory Only`) plus the detected verify command, and ask:
   `Start provedead on a new branch using "<detected-verify-cmd>"? [y/n]`
   *(Skip the confirmation pause only if the user explicitly asked to execute cuts and approved the verify command.)*

### Step 2 — Initialize Harness

Run from anywhere inside the repository (no flags required when `.provedead.json` or auto-detection finds the verify command):

```bash
node <path-to-this-skill>/scripts/provedead.mjs init
```

*(Optional overrides if needed: `--mode assisted|auto`, `--verify "<cmd>"`, `--clean "<untracked-build-dir>"`, `--protect "<extra-path>"`, `--timeout <sec>`.)*

- Refuses dirty working trees and failing baselines automatically.
- Records exact `BASE_BRANCH` / `BASE_SHA` and checks out `provedead/cut-<timestamp>`.

### Step 3 — Atomic Cut Loop

For **each** single logical target (one dead file, one dead cycle pair, or one file's dead exports/locals/unreachable lines):

1. Make the minimal edit or file deletion.
2. Submit the cut to the harness with concrete evidence and its confidence level (`HIGH` or `MEDIUM`; `LOW`/`UNKNOWN` are blocked automatically):
   ```bash
   node <path-to-this-skill>/scripts/provedead.mjs commit-cut \
     --target "<file-or-symbol>" \
     --confidence HIGH \
     --reason "<concrete reachability/reference evidence>"
   ```
3. Handle the exit code strictly:
   - **`0` (committed):** Cut passed verification, staged only the explicit pre-verify cut files (rejecting verify-generated junk), and committed atomically. Move to the next target.
   - **`2` (blocked):** Blocked by a safety gate (protected path touched, disallowed confidence/mode, or invalid CLI flag) and reverted when applicable. Do not retry by altering tests/configs or spoofing confidence; move on.
   - **`3` (reverted):** Verification failed, timed out, or dirtied the tree with new files; tracked files reverted via `git reset --hard` and untracked files were backed up with integrity verification to `.git/provedead-backups/<timestamp>/` (never deleted if backup fails). Do not hack unrelated code to force a deletion; move on.
4. For analyzer false positives you intentionally preserved, log them for the receipt:
   ```bash
   node <path-to-this-skill>/scripts/provedead.mjs skip \
     --target "<file-or-symbol>" \
     --reason "<why it is live>"
   ```

### Step 4 — Print Deterministic Receipt

When finished, run:

```bash
node <path-to-this-skill>/scripts/provedead.mjs receipt --close
```

Output the receipt verbatim. Never invent line counts, verification statuses, or undo commands—the script computes them directly from git. If the user wants to discard everything, run `abort` (while open) or the exact `Undo all:` command printed by the receipt.
