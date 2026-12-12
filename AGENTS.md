# provedead — Universal Agent Rules

When removing dead code, unused files, unused exports, or unused variables/imports in a repository:

1. **Scan read-only first** via `node <path-to-provedead-skill>/scripts/provedead.mjs scan` *(in this repo: `skills/provedead/scripts/provedead.mjs`; pass `--diff [base]` for PR/branch diff scope)* — computes deterministic `HIGH`/`MEDIUM`/`LOW`/`UNKNOWN` confidence and caches unchanged scans locally; caps runtime-dispatch paths like `plugins/`, `handlers/`, `webhooks/`, `jobs/`, `routes/` at `MEDIUM`; uses locally installed analyzers across JS/TS, Python, Go, and Rust; never runs unpinned `npx <tool>`.
2. **Confirm the detected verification command** before running tests or modifying files (never run `provedead` on untrusted repositories, and never point `verify` at a production DB or live API—rollback restores local git/files only).
3. **Run every cut through `<path-to-provedead-skill>/scripts/provedead.mjs`:**
   - `init` *(optional `--mode assisted|auto`; default `assisted`)* — enforces repo lock, clean tree, upfront git identity check, isolated branch, passing baseline, configurable `--timeout`, and symlink-hardened build dir cleanup
   - `commit-cut --target "<target>" --confidence HIGH|MEDIUM --reason "<evidence>"` — one logical cut at a time; `--mode auto` accepts `HIGH` only and mechanically blocks runtime-dispatch paths & framework-convention deletions; `LOW`/`UNKNOWN` are always blocked (`exit 2`); reverts tracked files via `git reset --hard` and backs up untracked files with integrity verification to `.git/provedead-backups/`
   - `skip --target "<target>" --reason "<why live>"` — log kept false positives
   - `receipt --close` — print verbatim receipt from git and log summary to `~/.provedead/history.jsonl` (`board` renders the local `0V Audit Bench`)
4. **Never auto-delete comments or dependencies** (report unused dependencies as advisory only).
5. **Never touch protected paths** (`.provedead.json`, tests, snapshots, manifests/lockfiles, build/lint/framework configs, `.github/workflows/`, `Dockerfile`, `.env*`, `migrations/`).
6. **Prove dead before cutting (`When uncertain, don't delete`):** static `HIGH` means zero local references found (not a 100% production guarantee). Check reachability, dynamic `import()`, `new Worker(new URL(...))`, DB/config/registry dispatch, side-effect imports, public `exports`/`bin`, declaration types, arity-sensitive functions (`fn.length === 4`), and side-effectful calls assigned to unused variables.

See [skills/provedead/SKILL.md](./skills/provedead/SKILL.md) (`/provedead [scan|assisted|auto|diff|board]`), [skills/provedead-scan/SKILL.md](./skills/provedead-scan/SKILL.md), [skills/provedead-diff/SKILL.md](./skills/provedead-diff/SKILL.md), and [skills/provedead-help/SKILL.md](./skills/provedead-help/SKILL.md).
