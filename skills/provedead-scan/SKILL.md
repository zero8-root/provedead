---
name: provedead-scan
description: >-
  Strictly read-only dead-code audit and false-positive triage. Use when asked
  to inspect or scan a repository for unused files, dead exports, unused
  imports/variables, or unreachable code without modifying any files or
  creating git branches.
---

# provedead-scan (Read-Only)

> *"Measure first. Touch nothing."*

Strictly read-only dead-code triage. Do **not** edit, delete, stage, commit, or create branches during `provedead-scan`.

---

## Hard Rules

1. **Zero mutations.** Never modify or delete files, never run `--fix` flags (`knip --fix`, `eslint --fix`), and never change git state.
2. **Locally installed analyzers only.** Never download unpinned tools via `npx <tool>`. Use `./node_modules/.bin/*`, project scripts (`npm run knip`, `npm run lint`, `npm run typecheck`), or local language tools (`ruff`, `vulture`, `go vet`, `deadcode`, `cargo check`/`clippy`).
3. **Never flag comments or dependencies as auto-cut.** Report unused dependencies as **Advisory Only** (lockfile/CI/script risk). Ignore comments.

---

## Procedure

1. **Inspect project metadata:** Check `package.json` (`main`, `exports`, `bin`, `scripts`), `tsconfig.json` (`declaration`), or equivalent (`pyproject.toml`, `go.mod`, `Cargo.toml`).
2. **Run local read-only analyzers (deterministic first, 0 wasted tokens):**
   - Run `node <path-to-provedead-skill>/scripts/provedead.mjs scan` first *(located in the sibling `provedead` skill directory, e.g. `<skills-dir>/provedead/scripts/provedead.mjs`; pass `--diff [base]` to scope output to changed files)* — it computes deterministic confidence scores (`HIGH`, `MEDIUM`, `LOW`, `UNKNOWN`) and module import impact (`imports`/`importedBy`), caches unchanged scans in `.git/provedead-scan-cache.json`, auto-detects the ecosystem (`js-ts`, `python`, `go`, `rust`) and package manager (`npm`/`pnpm`/`yarn`/`bun`), invokes local analyzers or the built-in zero-dep JS/TS SCC fallback scanner, and never modifies files.
   - Focus deeper file reads ONLY on `MEDIUM`/`UNKNOWN` items that need triage instead of reading the entire repo. If `Status: UNSCANNED` is reported, state that clearly rather than claiming zero dead code.
   - Supplement with local typecheck (`npm run typecheck`, `mypy`, `cargo clippy`) when configured.
3. **Triage every candidate against runtime blind spots:**
   - Check reachability from all entrypoints (isolated mutual cycles `A <-> B` with no live entry are dead).
   - Check dynamic `import(\`...\`)`, `new Worker(new URL(...))`, `import.meta.glob`, `require.context`, JSON/YAML config dispatch, and bracket lookups (`registry[key]`).
   - Check side-effect-only imports (`import './boot.js'`), arity-sensitive handlers (`fn.length === 4` in Express error middleware), and side-effectful calls bound to unused variables (`const x = await save()` → keep call, drop binding only).
   - Check framework conventions (Next.js `page/layout/route/middleware/generateMetadata`, Django/FastAPI decorators, Go `init()`/`//go:embed`, Rust `#[cfg]`/`#[no_mangle]`).
   - Check emitted `.d.ts` exported types when `declaration: true`.
4. **Output a concise triage report:**

```markdown
### Safe to Cut (Evidenced Dead)
| Target | Type | Evidence |
| :--- | :--- | :--- |
| `path/to/file.ts` | orphan file | 0 static/dynamic/config/entrypoint refs |

### Keep (Analyzer False Positives)
| Target | Reason Kept |
| :--- | :--- |
| `src/plugins/audit.ts` | Dynamically loaded by `src/plugins/loader.ts` |

### Advisory Only (Not Auto-Cut)
- Unused dependencies or architectural items for manual review.
```

5. **End with next step:** Suggest the exact verify command detected in the repo and note that the user can invoke `provedead` to execute the safe cuts on an isolated branch with atomic verification.
