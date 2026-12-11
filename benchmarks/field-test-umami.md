# Real-World Field Test: `umami-software/umami` (`71b7be5`)

**Goal:** Stress-test `provedead`'s zero-dependency read-only fallback scanner (`node provedead.mjs scan --json --no-cache`) on a large production **Next.js App Router + TypeScript + pnpm monorepo** without installing `node_modules`, `knip`, or `eslint`—measuring Next.js framework convention safety, TSX lexer precision, and real orphan detection.

- **Target repo:** [umami-software/umami](https://github.com/umami-software/umami) (`v3.5.1`)
- **Pinned commit:** `71b7be5` (`2026-12-02`, 2,204 git-tracked files)
- **Scan runtime:** ~13–14s across 2,204 files (`pnpm` auto-detected, zero `node_modules` installed, `0` files modified, `0` PRs opened)
- **Reproduce locally:**
  ```bash
  git clone --depth 1 https://github.com/umami-software/umami.git /tmp/umami
  cd /tmp/umami
  node /path/to/provedead/skills/provedead/scripts/provedead.mjs scan --no-cache
  ```

---

## 1. What `v0.5.4` Exposed & How `v0.5.5` Hardened Next.js App Router Support

Across 2,204 tracked files, `v0.5.4` produced **0 false alarms** on Next.js `page.tsx`/`layout.tsx`/`route.ts` files, caught `src/instrumentation.ts` as `LOW · KEEP_TRAP`, and hit **100% precision** on all 17 orphan TSX files and all 3 unused imports—while exposing **one real Next.js App Router blind spot**:

| Blind Spot Exposed in `v0.5.4` | Impact in `v0.5.4` | Fix Shipped in `v0.5.5` | Regression Test |
| :--- | :--- | :--- | :--- |
| **Next.js reserved exports in convention files** (`generateMetadata` in `src/app/layout.tsx:59`, `register` in `src/instrumentation.ts:2`) | File `src/instrumentation.ts` was properly caught as `LOW · TRAP`, but its reserved export `register` and `layout.tsx`'s `generateMetadata` were scored `MEDIUM · NEEDS_REVIEW` | Added `isFrameworkReservedExport()` covering Next.js App/Pages Router reserved exports (`generateMetadata`, `metadata`, `viewport`, `generateStaticParams`, `revalidate`, `dynamic`, `runtime`, `GET`/`POST`/`PUT`/`PATCH`/`DELETE`, `register`, `onRequestError`, `middleware`, `proxy`, `getServerSideProps`, etc.) inside framework convention files → classified **`LOW · KEEP_TRAP`** (`exit 2` blocked in all modes) without exempting ordinary helpers | Test #41 |

### Before vs. After on `umami-software/umami` (`71b7be5`, 2,204 files)

| Category | `v0.5.4` (Before) | **`v0.5.5` (After)** | Ground-Truth Audit (`git grep -w`) |
| :--- | :---: | :---: | :--- |
| **Framework Traps Caught (`LOW · KEEP_TRAP`)** | `1` *(file only)* | **`3`** *(1 file + 2 reserved exports)* | `src/instrumentation.ts`, `layout.tsx:59 generateMetadata`, `instrumentation.ts:2 register` — all blocked (`exit 2`) |
| **Orphan TSX Components (`MEDIUM`)** | `17` | **`17`** | **17/17 verified real orphans** (`0` imports anywhere in 2,204 files) |
| **Zero-Ref Exports (`MEDIUM`)** | `35` *(2 Next.js + 33 real)* | **`33`** | **33/33 verified 0 external refs** (`0` framework false hits left) |
| **Unused Imports (`builtin:unused-import`)** | `3` | **`3`** | **3/3 verified real unused imports** (`0` lexer false hits across 2,204 TS/TSX files) |
| **False `HIGH` Auto-Cut Candidates** | `0` | **`0`** | **0 across 2,204 files** |

---

## 2. Ground-Truth Audit of All 56 Findings (`v0.5.5`)

Every single finding was cross-checked directly against the repository with `git grep -w`:

### Verified Unused Imports (`3 / 3` true positives)
- **`src/app/(main)/websites/[websiteId]/WebsiteHeader.tsx:1`** — `Icon` and `Text` imported from `@umami/react-zen` (only `Row` is used in the 44-line component).
- **`src/components/metrics/WorldMap.tsx:1`** — `Text` imported from `@umami/react-zen` (never used anywhere in the 118-line component).

### Verified Orphan Files (`17 / 17` true positives — scored `MEDIUM · NEEDS_REVIEW`)
- **8 unreferenced App Router components (`src/app/`):** `UserDeleteButton.tsx`, `AdminWebsitePage.tsx`, `BoardShareButton.tsx`, `ProfileHeader.tsx`, `WebsiteMenu.tsx`, `WebsiteTabs.tsx`, `SessionsMetricsBar.tsx`, `ShareEditButton.tsx`.
- **5 unreferenced input components (`src/components/input/`):** `BounceFilter.tsx`, `RefreshButton.tsx`, `SegmentSaveButton.tsx`, `SettingsButton.tsx`, and **`PanelButton.tsx`** *(notable catch: `SideNav.tsx:169` defines its own local `const PanelButton` and never imports `components/input/PanelButton.tsx`!)*.
- **4 orphaned SVG icon files (`src/components/svg/`):** `Calendar.tsx`, `Clock.tsx`, `Globe.tsx`, `Moon.tsx` *(removed from `src/components/svg/index.ts` after Umami migrated those icons to `lucide-react`)*.

### Verified Zero-External-Reference Exports (`33 / 33` static matches — scored `MEDIUM · NEEDS_REVIEW`)
- Includes `toReportDates` (`packages/mcp/src/lib/dates.ts:70`), `parseAuthToken` (`src/lib/jwt.ts:26`), `getHour12` (`src/lib/lang.ts:120`), `fetchSession` (`src/lib/load.ts:20`), `isEqualsOperator` (`src/lib/params.ts:52`), `getTimestampSQL` (`src/lib/prisma.ts:132`), `renderChildren`/`countChildren` (`src/lib/react.ts`), `setReturnUrl` (`src/lib/return-url.ts:14`), 8 uncalled Prisma query helpers (`getAnnotation`, `getUserReports`, `getSegment`, `createReplayChunk`, `deleteReplaysByWebsite`, `updateReplaySaved`, `getTeamOwner`, `findTeamUser`), `CATEGORIES`/`getComponentsByCategory` (`boardComponentRegistry.tsx`), plus exported components from the orphan files above.

### Next.js App Router Framework Traps Spared (`3 / 3` — scored `LOW · KEEP_TRAP`)
- **`src/instrumentation.ts`** (Next.js instrumentation file entrypoint)
- **`src/instrumentation.ts:2`** — `register` (Next.js instrumentation hook)
- **`src/app/layout.tsx:59`** — `generateMetadata` (Next.js App Router metadata hook)
- Plus **0 false alarms** across all Next.js `page.tsx`, `layout.tsx`, and `route.ts` entrypoints.

---

## 3. Honest Limitations of This Field Test

- **Read-only `FALLBACK` scan only:** We did not install `umami`'s `pnpm` workspace dependencies, generate its Prisma client, or run Vitest/Playwright suites. This field test evaluates **static scanner precision and Next.js framework trap safety**, not live PR merge acceptance.
- **Static zero-reference ≠ "must delete":** Prisma query helpers (`src/queries/prisma/*.ts`) or library utilities (`src/lib/*.ts`) may be kept intentionally for upcoming features or external scripts, which is why fallback results stay `MEDIUM` (`NEEDS_REVIEW`) rather than `HIGH`.
- **Fallback recall ceiling:** Without local `knip` + `eslint`/`biome`, the zero-dep fallback scanner checks file/export reachability and named imports conservatively rather than full TypeScript compiler AST / JSX type resolution.
