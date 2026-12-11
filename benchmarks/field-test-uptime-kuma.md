# Real-World Field Test: `louislam/uptime-kuma` (`345293f`)

**Goal:** Stress-test `provedead`'s zero-dependency read-only fallback scanner (`node provedead.mjs scan --json --no-cache`) on a large, mature, production open-source repository **without installing `node_modules`, `knip`, or `eslint`**—report every real finding, every bug exposed in `provedead` itself, and every honest limitation.

- **Target repo:** [louislam/uptime-kuma](https://github.com/louislam/uptime-kuma) (`v3.0.0-beta.4`)
- **Pinned commit:** `345293f` (`2026-12-11`, 967 git-tracked files)
- **Scan mode:** Strictly read-only `FALLBACK` mode (`0` files modified, `0` `node_modules` installed, `0` PRs opened)
- **Reproduce locally:**
  ```bash
  git clone --depth 1 https://github.com/louislam/uptime-kuma.git /tmp/uptime-kuma
  cd /tmp/uptime-kuma
  node /path/to/provedead/skills/provedead/scripts/provedead.mjs scan --no-cache
  ```

---

## 1. What Broke First (`v0.5.2`) & How We Fixed It (`v0.5.3`)

Running `v0.5.2` on a real 967-file mixed CommonJS/ESM/TypeScript/Vue repository immediately exposed **3 real bugs** in `provedead`'s own built-in fallback scanner and protected-path patterns:

| Bug Exposed on `uptime-kuma` (`345293f`) | Impact in `v0.5.2` | Fix Shipped in `v0.5.3` | Regression Test |
| :--- | :--- | :--- | :--- |
| **1. Regex comment-stripping choked on `"/*"` inside string literals** (`"/api/auth/*"` in `server/routers/better-auth-router.ts`, `"**/node_modules/**"` in `extra/run-backend-tests.mjs`) | Wiped live code between the string and the next JSDoc `*/`, producing **29 false `builtin:unused-import` hits** (e.g., `readFileSync`, `toNodeHandler`, `Settings`) and shifting line numbers | Replaced 1-line regex in `stripJsComments()` with a zero-dep lexer that preserves strings, template literals (`${...}`), regex literals, and exact newlines | Test #38 |
| **2. Dotfile JS configs scanned as app code** (`.prettierrc.js`) | Reported **9 Prettier config keys** in `module.exports = { ... }` as unused exports | Excluded dotfile JS/TS configs (`^\.[^/]+\.(?:js\|cjs\|mjs\|ts)$`) and `knexfile.*` from fallback dead-code scanning | Test #39 |
| **3. `*_migrations/` missed by migration guard** (`db/knex_migrations/*.js`) | Emitted **65 migration files** as `LOW · TRAP` noise (only spared because `src/mixins/lang.js` used `import.meta.glob`), and `PROTECTED_PATTERNS` only matched `migrations/` & `prisma/migrations/` | Expanded both `PROTECTED_PATTERNS` (`exit 2`) and scanner skip rules to cover `(?:[a-z0-9_-]*_)?migrations?/` (including `knex_migrations/`) | Test #39 |

### Before vs. After on `louislam/uptime-kuma` (`345293f`)

| Metric | `v0.5.2` (Before) | **`v0.5.3` (After)** | Delta |
| :--- | :---: | :---: | :--- |
| **File candidates (`LOW` traps / migrations)** | `68` *(65 `knex_migrations/` + 3 files)* | **`3`** *(65 migrations skipped & protected)* | **-65 noise (-96%)** |
| **Export candidates (`MEDIUM`)** | `40` *(9 false `.prettierrc.js` + 31 real)* | **`31`** *(31/31 verified 0 external refs)* | **-9 false hits** |
| **Lint findings (`builtin:unused-import`)** | `30` *(29 false hits + 1 real)* | **`1`** *(1/1 verified real unused import)* | **-29 false hits (-97%)** |
| **False `HIGH` auto-cut candidates** | `0` | **`0`** | **0 across 967 files** |
| **Total findings** | `138` | **`35`** | **-75% noise** |

---

## 2. Ground-Truth Audit of All 35 Findings (`v0.5.3`)

Every finding from `v0.5.3` was cross-checked directly against the repository with `git grep -w`:

### Verified Unused Import (`1 / 1` true positive)
- **`server/settings.js:2`** — `const { log } = require("../src/util");`
  - Only mentioned inside two commented-out debug lines (`//log.debug(...)` on lines 32 and 35); never called in active code.

### Verified Zero-External-Reference Exports (`31 / 31` static matches — scored `MEDIUM · NEEDS_REVIEW`)
All 31 exported symbols had `0` external references anywhere in the 967 tracked files:
- **`src/auth-client.ts:18`** — `isLoggedIn()`
- **`server/util.ts:722`** — `timeObjectToLocal()`
- **`server/util.ts:757`** — `SHAKE256_LENGTH`
- **`server/util.ts:783`** — `__getPrivateFunction()` *(likely kept intentionally as a test/debug hook — illustrates why `MEDIUM` review matters)*
- **`server/config.js:40`** — `localWebSocketURL`
- **`extra/release/lib.mjs:477`** — `pressAnyKey()`
- **`extra/release/lib.mjs:698`** — `createRelease()` *(only `createReleasePR` is imported)*
- **`src/util.ts`** — `ucfirst`, `getRandomArbitrary`, `isoToUTCDateTime`, `utcToISODateTime`, `utcToLocal`, `localToUTC`, `SQL_DATE_FORMAT`, and 17 `CONSOLE_STYLE_*` ANSI constants *(utility/constant helpers that maintainers may choose to keep intentionally)*

### File Candidates (`3` files — all conservatively scored `LOW · TRAP`, blocked from auto-cut)
- **`server/modules/ping/lib/ping-sys.js`** — **Confirmed orphan file:** `server/modules/ping/index.js:3` explicitly documents `// only the parts Uptime Kuma uses are kept (ping.sys and lib/ping-pcap.js are dropped)`.
- **`extra/rebase-pr.js`** & **`extra/remove-empty-lang-keys.js`** — **One-off manual maintainer CLI scripts** (zero in-repo imports, intentionally kept `LOW` so an automated cleanup never deletes maintainer tooling).

---

## 3. Honest Limitations of This Field Test

- **Read-only `FALLBACK` scan only:** We did not install `uptime-kuma`'s dependencies or execute its full test/Playwright suite (v3 targets Node `>= 26.2.0` + container/browser tests). This field test measures **scanner precision and trap safety**, not live PR merge acceptance.
- **Static zero-reference ≠ "must delete":** Symbols like `CONSOLE_STYLE_*` or `__getPrivateFunction` have zero callers in the repo but may still be intentionally preserved by maintainers—which is why `provedead` caps fallback export findings at `MEDIUM` (`NEEDS_REVIEW`) rather than `HIGH`.
- **Conservative trap attribution:** `server/modules/ping/lib/ping-sys.js` was classified `LOW` because `src/mixins/lang.js` uses `import.meta.glob` at the repository level. Installing local `knip` + `eslint` provides full AST-level reachability per module.
