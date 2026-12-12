# Changelog

All notable changes to `provedead` are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

Every release has a **Detection behavior changes** section. Read it before upgrading: it says whether the new version changes *what* is reported as dead or *how confident* a finding is (and therefore what `--mode auto` is allowed to cut). `scripts/release-check.mjs` refuses to release without it.

Entries before 0.6.0 were reconstructed from the git history when this changelog was introduced, so they are summaries of the commits rather than an exhaustive list.

## [Unreleased]

### Detection behavior changes
- None.

## [0.7.0] - 2026-12-12

### Detection behavior changes
- **More `HIGH` in fallback mode (no local `knip`/`eslint`).** Before, fallback could only rate isolated dead cycles `HIGH`; every orphan file was `MEDIUM`, so `--mode auto` could cut almost nothing in real repositories. An orphan file (no importer and no mention of its path, basename or stem in any tracked text file) is now `HIGH` when all of these hold: it exports something; it is not under a script, example, benchmark, docs, `pages/`, `theme/`, `public/`, hidden or similar directory; its name is not a default entry (`index`, `main`, `server`, `polyfills`, `sw`, `setup*`...); it does not look like a standalone script (shebang, `process.argv`, `require.main`, `import.meta.main`, `.listen(`); no convention-loading framework (Nuxt, Astro, SvelteKit, Remix, Gatsby, Docusaurus, VitePress, Expo Router, `@fastify/autoload`, auto-import plugins...) is declared by the root or the file's own package; and no non-literal `import()`/`require()` can reach it (its own directory tree, directories it names, or a `'./prefix/' + x` concatenation). Otherwise the file stays `MEDIUM` with a `Not proven dead in fallback mode (capped at MEDIUM): <reason>` hint. On the pinned corpus this moves umami from 2/23 to 20/23 verified dead files at `HIGH`, with 0 false `HIGH`.
- **Isolated dead cycles** in fallback mode now need the same proof: a cycle in a script directory, a convention-loaded package or a loader's reach is `MEDIUM` instead of `HIGH`.
- **Monorepo workspaces:** every nested `package.json` is an entrypoint for its own directory (`main`, `module`, `types`, `bin`, `exports`, scripts), so a workspace package's entry file is no longer reported as an orphan. Exports reached from a non-private package's public entry through `export * from` or `export { a } from` chains are now `LOW · KEEP_TRAP` (`Re-exported through package.json public entrypoint ...`) instead of `MEDIUM`, and files under a package that exports `"./*"` are treated as public subpaths.

### Changed
- CI and the GitHub Action now pin Node 24 releases of `actions/checkout` (v7.0.1), `actions/setup-node` (v7.2.0), `actions/cache` (v6.1.0), `actions/upload-artifact` (v7.0.2), `actions/github-script` (v9.0.0) and `actions/attest-build-provenance` (v4.2.2). Self-hosted runners need Actions Runner 2.327.1 or newer.

### Added
- 12 unit tests for the fallback `HIGH` proof rules and workspace entry matching (40 unit tests in total), and 2 integration tests for proven orphans and monorepo re-exports.
- Accuracy corpus: excalidraw labels updated: unused code in `packages/excalidraw` is labeled live because the package exports `"./*"`.

## [0.6.1] - 2026-12-12

### Detection behavior changes
- None. `exports` wildcard matching now uses a linear-time matcher instead of a generated regex; a randomized equivalence test checks it returns the same answers as before.

### Fixed
- **ReDoS:** a crafted `package.json` `exports` pattern with many wildcards (for example `d*/*/*/*/*/*/*/*/*z`) against a deep path made the old `.+/.+/…` regex backtrack for over 30 seconds; the new matcher answers in under a millisecond.

### Added
- The JS/TS lexer and the `package.json` entry matcher live in `skills/provedead/scripts/lib/` and have 28 unit and property tests (`npm run test:unit`), including seeded fuzzing that checks the lexer always keeps every newline and per-line length.
- Accuracy corpus: every scan finding in excalidraw, fastify and express at the pinned commit is now audited and labeled (14 new dead and 54 new live labels). These labels are now covered by the safety and recall gates.
- README and release notes show how to rebuild the release tarball from the tag (`git -c core.autocrlf=false archive …`); the result is byte-identical to the published asset (checked for v0.6.0 on Windows against the Linux-built tarball).

## [0.6.0] - 2026-12-12

### Detection behavior changes
- **Safety fix (knip mode):** exports of a module whose namespace is read with a computed key — `const registry = await import('./discount-registry.js'); registry[fnName]`, `import * as ns from './m'; ns[key]`, or `const m = require('./m'); m[key]` — are now `LOW · KEEP_TRAP`. Before 0.6.0 they were rated `HIGH` whenever local `knip` was installed, so `--mode auto` could delete functions that are called by name at runtime. Found by the new accuracy benchmark on the bundled trap fixture.
- The repo-wide dynamic-lookup check now also catches keys built in a variable first (`const k = \`apply${tier}\`; obj[k]`). In repos that do this, other `knip` export findings drop from `HIGH` to `MEDIUM · NEEDS_REVIEW`.
- `package.json` script tokens containing a glob (`eslint src/**/*.ts`) are no longer treated as entrypoints. Before, they could mark every nested file as live and hide real dead files. Expect **more** dead-file findings in repos with glob-style lint/test scripts.
- Scripts that change directory are resolved: `cd server && node main.js` keeps `server/main.js`, and `--cwd`/`--prefix`/`-C` apply to their own command. Files only run this way were previously reported as dead (and could be `HIGH`).
- `module.exports = { ... }` is parsed with bracket depth: keys after nested values (`a: () => { ... }, b`) and method shorthand (`run() {}`) are now reported; keys of nested objects are no longer reported as exports.
- An unclosed quote (for example the apostrophe in JSX text `<p>Don't</p>`) no longer hides `module.exports` later on the same line.

### Added
- **Accuracy benchmark** (`benchmarks/accuracy/`): scores every build against a pinned corpus — the bundled trap fixture (fallback and `knip` modes) plus `umami`, `uptime-kuma`, `express`, `fastify` and `excalidraw` at fixed commits, with synthetic dead targets and live traps injected into each real repo. **Safety gate:** every `HIGH` finding must be a verified dead target and no labeled live trap may be `HIGH`. **Recall gate:** verified dead targets found must not drop below `benchmarks/accuracy/baseline.json`. Runs in CI on every push and pull request, and before every release. Results: [benchmarks/accuracy/RESULTS.md](./benchmarks/accuracy/RESULTS.md).
- **Release pipeline** (`.github/workflows/release.yml`): on a `v*` tag it runs the version/CHANGELOG consistency check, the full test suite and the accuracy gate, then publishes a `git archive` source tarball with `SHA256SUMS` and a signed GitHub build-provenance attestation.
- `scripts/release-check.mjs` and this changelog.

### Fixed
- `--clean` now refuses a case variant of a tracked directory (`--clean TESTS` when `tests/` is tracked) on Linux too, not only on macOS and Windows. A shared `.provedead.json` can run on any teammate's checkout, and on a case-insensitive filesystem `TESTS` is the tracked `tests/` directory. This was the Linux CI failure since 0.5.7.
- Adjacent wildcards in `package.json` `exports` patterns (`**/**/*`) are collapsed, so matching cannot backtrack heavily on large repos.

## [0.5.8] - 2026-12-12

### Detection behavior changes
- JS/TS string and template literal bodies are masked before declarations are extracted, so example code inside template strings no longer produces export or import findings.
- Storybook files (`*.stories.*`, `.storybook/main|preview|manager`) are treated as framework conventions: their exports are `LOW · KEEP_TRAP` and `--mode auto` blocks deleting them.
- `package.json` entrypoint matching uses structured `main`/`module`/`types`/`bin`/`exports` fields (including `exports` wildcards) instead of substring matching; bare script words such as `build` no longer hide `src/build.ts`.
- Reported declaration line numbers are exact (blank lines above a declaration no longer shift them).

## [0.5.7] - 2026-12-12

### Detection behavior changes
- Hardened safety gates, the JS lexer and the local analyzer integrations (see the commit history for details).

### Fixed
- Board HTML escaping (XSS) and GitHub Action hardening; Gemini CLI prompts, exit codes, protected-path list and install docs.

## [0.5.6] - 2026-12-12

### Detection behavior changes
- Hardened `--mode auto`, the JS lexer, and JSON/path handling; scan cache keyed on flags and dirty files.

### Added
- `scan --diff [base]` to scope triage to a branch or pull request.

## [0.5.5] - 2026-12-11

### Detection behavior changes
- Next.js App/Pages Router reserved exports in convention files (`generateMetadata`, `register`, route handlers, …) are `LOW · KEEP_TRAP`.

## [0.5.4] - 2026-12-11

### Detection behavior changes
- None.

### Fixed
- GitHub Action handles fork and read-only pull request tokens; Actions are SHA-pinned.

## [0.5.3] - 2026-12-11

### Detection behavior changes
- Lexer-based comment stripping (no longer confused by `"/*"` inside strings), dotfile JS configs and `knexfile.*` excluded from scanning, and `*_migrations/` directories protected and skipped.

## [0.5.2] - 2026-12-11

### Detection behavior changes
- Runtime-dispatch paths (`plugins/`, `handlers/`, `webhooks/`, `jobs/`, `routes/`, …) are capped at `MEDIUM`.

### Added
- Mode shorthands, `provedead-help`, Gemini CLI support.

## [0.5.1] - 2026-12-11

### Detection behavior changes
- None.

### Added
- Plugin marketplace manifests and GitHub Action Marketplace metadata.

## [0.5.0] - 2026-12-11

### Detection behavior changes
- Introduced deterministic `HIGH`/`MEDIUM`/`LOW`/`UNKNOWN` confidence scoring.

### Added
- Scan cache, `assisted`/`auto` modes, rollback verification and multi-step `verifySteps`.

## [0.4.3] - 2026-12-11

### Detection behavior changes
- None.

### Fixed
- `git rm`/`git mv` staging, `SIGINT`/`SIGTERM` cleanup with stale-lock recovery, and git commit error handling.

## [0.4.2] - 2026-12-11

### Detection behavior changes
- Non-ASCII and space-containing file names are discovered correctly (NUL-delimited `git ls-files -z`).

## [0.4.1] - 2026-12-11

### Detection behavior changes
- Dead import cycles are detected with Tarjan SCC.

## [0.4.0] - 2026-12-11

### Detection behavior changes
- Added the zero-dependency JS/TS fallback scanner with repo-wide `git ls-files` discovery.

## [0.3.1] - 2026-12-11

### Detection behavior changes
- None.

### Fixed
- Backup-failure preservation, explicit staging and direct `shell: false` verification.

## [0.3.0] - 2026-12-11

### Detection behavior changes
- Multi-package-manager and multi-language scan.

### Added
- GitHub Action and safety hardening.

## [0.2.0] - 2026-12-11

### Detection behavior changes
- Added `scan` with zero-flag auto-detection.

### Added
- `.provedead.json`, local board UI and CI.

## [0.1.0] - 2026-12-11

### Detection behavior changes
- Initial release.

[Unreleased]: https://github.com/zero8-root/provedead/compare/v0.7.0...HEAD
[0.7.0]: https://github.com/zero8-root/provedead/compare/v0.6.1...v0.7.0
[0.6.1]: https://github.com/zero8-root/provedead/compare/v0.6.0...v0.6.1
[0.6.0]: https://github.com/zero8-root/provedead/compare/v0.5.8...v0.6.0
[0.5.8]: https://github.com/zero8-root/provedead/compare/v0.5.7...v0.5.8
[0.5.7]: https://github.com/zero8-root/provedead/compare/v0.5.6...v0.5.7
[0.5.6]: https://github.com/zero8-root/provedead/compare/v0.5.5...v0.5.6
[0.5.5]: https://github.com/zero8-root/provedead/compare/v0.5.4...v0.5.5
[0.5.4]: https://github.com/zero8-root/provedead/compare/v0.5.3...v0.5.4
[0.5.3]: https://github.com/zero8-root/provedead/compare/v0.5.2...v0.5.3
[0.5.2]: https://github.com/zero8-root/provedead/compare/v0.5.1...v0.5.2
[0.5.1]: https://github.com/zero8-root/provedead/compare/v0.5.0...v0.5.1
[0.5.0]: https://github.com/zero8-root/provedead/compare/v0.4.3...v0.5.0
[0.4.3]: https://github.com/zero8-root/provedead/compare/v0.4.2...v0.4.3
[0.4.2]: https://github.com/zero8-root/provedead/compare/v0.4.1...v0.4.2
[0.4.1]: https://github.com/zero8-root/provedead/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/zero8-root/provedead/compare/v0.3.1...v0.4.0
[0.3.1]: https://github.com/zero8-root/provedead/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/zero8-root/provedead/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/zero8-root/provedead/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/zero8-root/provedead/releases/tag/v0.1.0
