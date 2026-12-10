# provedead — Universal Agent Rules

When removing dead code, unused files, unused exports, or unused variables/imports in a repository:

1. **Scan read-only first** using locally installed analyzers (`npm run knip`, `npm run lint`, `npm run typecheck`). Never run unpinned `npx <tool>`.
2. **Confirm the verification command** before running tests or modifying files. Pass `--clean <dir>` (e.g., `--clean dist`) if the build outputs to an untracked directory so stale artifacts cannot mask deleted sources.
3. **Run every cut through `skills/provedead/scripts/provedead.mjs`:**
   - `init --verify "<cmd>" [--clean "<dir>"] [--protect "<path>"]` (enforces clean tree, isolated branch, passing baseline)
   - `commit-cut --target "<target>" --reason "<evidence>"` (one logical cut at a time; auto-reverts via `git reset --hard && git clean -fd` on failure or protected-path touch)
   - `skip --target "<target>" --reason "<why live>"` (log kept false positives)
   - `receipt --close` (print verbatim receipt from git)
4. **Never auto-delete comments or dependencies** (report unused dependencies as advisory only).
5. **Never touch protected paths** (tests, snapshots, manifests/lockfiles, build/lint/framework configs, `.github/workflows/`, `Dockerfile`, `.env*`, `migrations/`).
6. **Prove dead before cutting:** check reachability, dynamic `import()`, `new Worker(new URL(...))`, config dispatch, side-effect imports, public `exports`/`bin`, declaration types, arity-sensitive functions (`fn.length === 4`), and side-effectful calls assigned to unused variables.

See [skills/provedead/SKILL.md](./skills/provedead/SKILL.md) for full-repo cleanup, [skills/provedead-scan/SKILL.md](./skills/provedead-scan/SKILL.md) for read-only audits, and [skills/provedead-diff/SKILL.md](./skills/provedead-diff/SKILL.md) for PR/branch-scoped cleanup.
