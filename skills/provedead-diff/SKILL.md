---
name: provedead-diff
description: >-
  PR and branch-scoped dead-code cleanup before merge. Use when asked to check
  or prune dead code, unused imports, unused variables, or orphan files
  introduced in the current branch or git diff without scanning the whole repo.
---

# provedead-diff (Branch / PR Scope)

> *"Clean your own diff before opening the PR—don't touch unrelated files."*

Scopes dead-code triage strictly to files touched in the current feature branch or working diff, avoiding full-repository scan overhead.

---

## Hard Rules

1. **Diff scope only.** Only inspect and cut dead code inside files added or modified in the current diff. Never delete pre-existing unrelated files outside the diff.
2. **Respect the clean-tree contract (no contradiction with `provedead.mjs`):**
   - **If working tree is dirty (uncommitted changes):** Run in **Read-Only Diff Scan mode**. Inspect `git diff` / `git status` and report newly introduced dead code only. Do **not** invoke `provedead.mjs init` on a dirty tree; advise committing WIP first if the user wants harness-enforced cuts.
   - **If working tree is clean on a feature branch ahead of base (`<base>...HEAD`):** Inspect `git diff --name-only <base>...HEAD`. If the user approves cutting, run the sibling harness (`../provedead/scripts/provedead.mjs`) which branches cleanly off the current feature branch (preserving your original branch and SHA intact).
3. **Locally installed analyzers only.** Never run unpinned `npx <tool>`.
4. **Never auto-delete comments or dependencies.** Never weaken tests or touch protected configs.

---

## Procedure

### Step 1 — Detect Diff Scope & Tree State

1. Run `git status --porcelain` and `git rev-parse --abbrev-ref HEAD`.
2. Determine changed files:
   - **Dirty tree:** Changed + untracked source files in `git status --porcelain` → **Read-Only mode**.
   - **Clean tree on feature branch:** Detect base branch (`main` or `master`, or user-specified `<base>`) and list files via `git diff --name-only <base>...HEAD`.
   - If no source files changed, report `"No changed source files to inspect"` and stop.

### Step 2 — Scoped Analysis & Triage

1. Run local analyzers scoped to the changed files where supported (e.g., `eslint <changed-files>`, `tsc --noEmit`, `ruff check <changed-files>`, or filter `knip` output strictly to the changed-file list).
2. Apply the same 4 runtime checks before marking anything **Safe to Cut**:
   - Reachability & newly added orphan files/exports
   - Dynamic/string/worker/config references
   - Side-effect calls (`const x = await save()` → keep `await save()`) and arity-sensitive parameters (`fn.length === 4` → rename `_next`, never remove)
   - Public exports & declaration types (`declaration: true`)
3. Print a concise diff-scoped table (`Cut` vs `Keep — False Positive`).

### Step 3 — Execute Cuts (Only When Tree Is Clean & User Approves)

1. Confirm the auto-detected verify command (from `../provedead/scripts/provedead.mjs scan`) with the user.
2. Run the harness script located in the sibling `provedead` skill (`../provedead/scripts/provedead.mjs`):
   - `init` (auto-detects `verify` and untracked `clean` dir from `.provedead.json` or project files; branches off your current feature branch)
   - For each diff-scoped cut: edit 1 target → `commit-cut --target "<target>" --reason "<evidence>"`
   - Log kept false positives with `skip`
   - Print verbatim output of `receipt --close`
3. Note that the user can fast-forward merge the verified `provedead/cut-*` branch back into their feature branch—or run the printed 2-line `Undo all` to discard it completely.
