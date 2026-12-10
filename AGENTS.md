# provedead — Universal Agent Rules

When removing dead code, unused files, unused exports, or unused variables/imports in a repository:

1. **Scan read-only first** via `node skills/provedead/scripts/provedead.mjs scan` (uses locally installed analyzers across JS/TS, Python, Go, and Rust; pre-screens runtime traps; auto-detects `npm`/`pnpm`/`yarn`/`bun`, verify, and clean settings; never runs unpinned `npx <tool>`).
2. **Confirm the detected verification command** before running tests or modifying files (never run `provedead` on untrusted repositories).
3. **Run every cut through `skills/provedead/scripts/provedead.mjs`:**
   - `init` (auto-detects or reads `.provedead.json`; enforces repo lock, clean tree, isolated branch, passing baseline, configurable `--timeout`, and symlink-hardened build dir cleanup)
   - `commit-cut --target "<target>" --reason "<evidence>"` (one logical cut at a time; reverts tracked files via `git reset --hard` and backs up untracked files to `.git/provedead-backups/` on failure, timeout, or protected-path touch)
   - `skip --target "<target>" --reason "<why live>"` (log kept false positives)
   - `receipt --close` (print verbatim receipt from git and log summary to `~/.provedead/history.jsonl`)
4. **Never auto-delete comments or dependencies** (report unused dependencies as advisory only).
5. **Never touch protected paths** (`.provedead.json`, tests, snapshots, manifests/lockfiles, build/lint/framework configs, `.github/workflows/`, `Dockerfile`, `.env*`, `migrations/`).
6. **Prove dead before cutting:** check reachability, dynamic `import()`, `new Worker(new URL(...))`, config dispatch, side-effect imports, public `exports`/`bin`, declaration types, arity-sensitive functions (`fn.length === 4`), and side-effectful calls assigned to unused variables.

See [skills/provedead/SKILL.md](./skills/provedead/SKILL.md) for full-repo cleanup, [skills/provedead-scan/SKILL.md](./skills/provedead-scan/SKILL.md) for read-only audits, and [skills/provedead-diff/SKILL.md](./skills/provedead-diff/SKILL.md) for PR/branch-scoped cleanup.
