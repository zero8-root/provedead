// Unit tests for package.json entrypoint matching (skills/provedead/scripts/lib/pkg-entries.mjs).
// "Live" here means: provedead must treat the file as referenced by package.json and never call it dead.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  joinScriptCwd,
  matchesComparablePattern,
  matchesPkgEntries,
  normalizePkgComparable,
  parsePackageEntryHints,
  wildcardMatch
} from '../../skills/provedead/scripts/lib/pkg-entries.mjs';

const entries = (pkg) => parsePackageEntryHints(pkg, true);
const live = (rel, pkg) => matchesPkgEntries(rel, entries(pkg));

test('parsePackageEntryHints collects main/module/types/typings/bin/exports and optionally scripts', () => {
  const pkg = {
    main: './dist/index.js',
    module: 'dist/index.mjs',
    types: 'dist/index.d.ts',
    typings: 'dist/legacy.d.ts',
    bin: { tool: './bin/cli.js' },
    exports: { '.': { import: './dist/index.mjs', require: './dist/index.cjs' }, './sub/*': './dist/sub/*.js' },
    scripts: { start: 'node server.js' }
  };
  const all = parsePackageEntryHints(pkg, true);
  assert.deepEqual(all.scripts, ['node server.js']);
  for (const p of ['dist/index.js', 'dist/index.mjs', 'dist/index.d.ts', 'dist/legacy.d.ts', 'bin/cli.js', 'dist/index.cjs', 'dist/sub/*.js']) {
    assert.ok(all.paths.includes(p), `${p} missing from ${JSON.stringify(all.paths)}`);
  }
  assert.deepEqual(parsePackageEntryHints(pkg, false).scripts, []);
  assert.deepEqual(parsePackageEntryHints(null, true), { paths: [], scripts: [] });
});

test('built entrypoints map back to their sources (dist/esm → src), but only at the same depth', () => {
  const pkg = { main: 'dist/esm/index.js' };
  assert.equal(live('src/index.ts', pkg), true);
  assert.equal(live('www/src/Guide/index.mjs', pkg), false, 'a nested index must not match the package main');
});

test('exports wildcards match files below the wildcard only', () => {
  const pkg = { exports: { './sub/*': './dist/sub/*.js' } };
  assert.equal(live('src/sub/widget.ts', pkg), true);
  assert.equal(live('src/other/widget.ts', pkg), false);
});

test('bare shell words in scripts never hide same-named files (vite build ≠ src/build.ts)', () => {
  const pkg = { scripts: { build: 'vite build', dev: 'node --watch', test: 'node --test' } };
  for (const rel of ['src/build.ts', 'src/node.ts', 'src/test.ts', 'src/watch.ts']) assert.equal(live(rel, pkg), false, rel);
});

test('script globs are lint/test targets, not entrypoints (eslint src/**/*.ts)', () => {
  const pkg = { scripts: { lint: 'eslint src/**/*.ts "src/**/**/**/*.ts"', test: 'node --test tests/**/*.test.mjs' } };
  for (const rel of ['src/features/billing/orphan.ts', 'src/a.ts', 'src/a/b/c/d.ts', 'tests/x/y.test.mjs']) {
    assert.equal(live(rel, pkg), false, rel);
  }
});

test('cd prefixes resolve script paths, and carry over to later segments', () => {
  const pkg = { scripts: { start: 'cd server && node main.js', seq: 'cd apps && cd web && node boot.mjs; node again.mjs' } };
  assert.equal(live('server/main.js', pkg), true);
  assert.equal(live('src/main.js', pkg), false, 'same basename outside the cd target stays dead');
  assert.equal(live('main.js', pkg), false);
  assert.equal(live('apps/web/boot.mjs', pkg), true);
  assert.equal(live('apps/web/again.mjs', pkg), true, '`cd` persists across `;` in the same shell');
});

test('--cwd/--prefix/-C apply to their own command only', () => {
  const pkg = { scripts: { gen: 'npm --prefix tools run x && node --cwd=tools gen.mjs', other: 'pnpm -C packages/a exec node run.mjs && node root.mjs' } };
  assert.equal(live('tools/gen.mjs', pkg), true);
  assert.equal(live('tools/tools/gen.mjs', pkg), false, '--prefix must not leak into the next segment');
  assert.equal(live('packages/a/run.mjs', pkg), true);
  assert.equal(live('root.mjs', pkg), true);
  assert.equal(live('packages/a/root.mjs', pkg), false);
});

test('script tokens with paths, --flag=value and extensionless requires are recognized', () => {
  const pkg = {
    scripts: {
      a: 'node --require ./scripts/preload scripts/run.mjs',
      b: 'tsx --tsconfig=tsconfig.json --import=./setup/register.ts src/cli.ts',
      c: 'node dist/tool.js'
    }
  };
  assert.equal(live('scripts/preload.js', pkg), true);
  assert.equal(live('scripts/run.mjs', pkg), true);
  assert.equal(live('setup/register.ts', pkg), true);
  assert.equal(live('src/cli.ts', pkg), true);
  assert.equal(live('src/tool.ts', pkg), true, 'built dist/tool.js maps back to src/tool.ts');
});

test('legacy array entries still work', () => {
  assert.equal(matchesPkgEntries('bin/cli.js', ['./bin/cli.js']), true);
  assert.equal(matchesPkgEntries('bin/other.js', ['./bin/cli.js']), false);
});

test('normalizePkgComparable strips ./, build-dir prefixes and JS/TS extensions', () => {
  assert.equal(normalizePkgComparable('./dist/esm/index.js'), 'index');
  assert.equal(normalizePkgComparable('src\\lib\\util.d.ts'), 'util');
  assert.equal(normalizePkgComparable('packages/a/src/x.tsx'), 'packages/a/src/x');
});

test('matchesComparablePattern: `*` is one-or-more chars (like exports subpaths), runs of `*` count once', () => {
  assert.equal(matchesComparablePattern('sub/*', 'sub/widget'), true);
  assert.equal(matchesComparablePattern('sub/*', 'sub/a/b'), true, 'exports `*` may span `/`');
  assert.equal(matchesComparablePattern('sub/*', 'sub/'), false, '`*` needs at least one char');
  assert.equal(matchesComparablePattern('a/**/**/*', 'a/b/c/d'), true);
  assert.equal(matchesComparablePattern('a/**/**/*', 'a/b/c'), false, 'each `*` segment needs a char');
  assert.equal(matchesComparablePattern('x?y/*', 'x?y/z'), true, 'a literal `?` is not a wildcard');
  assert.equal(matchesComparablePattern('x?y/*', 'xay/z'), false);
  assert.equal(matchesComparablePattern('sub/*', 'other/widget'), false);
});

test('wildcardMatch agrees with the previous regex semantics on random inputs', () => {
  let seed = 99;
  const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const alphabet = ['a', 'b', '/', '.', '*'];
  for (let i = 0; i < 5000; i += 1) {
    const mk = (n, withStar) => Array.from({ length: n }, () => alphabet[Math.floor(rand() * (withStar ? 5 : 4))]).join('');
    const pattern = `${mk(1 + Math.floor(rand() * 6), true)}*`;
    const text = mk(Math.floor(rand() * 9), false);
    const escaped = pattern.split(/\*+/).map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.+');
    const expected = text.length > 0 && new RegExp(`^${escaped}$`).test(text);
    assert.equal(wildcardMatch(pattern, text), expected, `${JSON.stringify(pattern)} vs ${JSON.stringify(text)}`);
  }
});

test('matchesComparablePattern stays fast on adversarial patterns', () => {
  const longPath = `${'deep/'.repeat(400)}file`;
  const started = performance.now();
  assert.equal(matchesComparablePattern('x/**/**/**/**/**/**/**/*y', longPath), false);
  // A crafted `exports` pattern like this one made the previous `.+/.+/…` regex run for over 30s (ReDoS).
  assert.equal(matchesComparablePattern('d*/*/*/*/*/*/*/*/*z', longPath), false);
  assert.ok(performance.now() - started < 200, 'wildcard matching must not backtrack catastrophically');
});

test('joinScriptCwd normalizes ., .., backslashes and trailing slashes', () => {
  assert.equal(joinScriptCwd('', '.'), '');
  assert.equal(joinScriptCwd('', 'server/'), 'server');
  assert.equal(joinScriptCwd('apps', '..\\tools'), 'tools');
  assert.equal(joinScriptCwd('apps/web', '../..'), '');
});

test('collectNestedPackages + matchesNestedPackageEntry resolve entries relative to each package', async () => {
  const { collectNestedPackages, matchesNestedPackageEntry, findConventionLoaders } = await import(
    '../../skills/provedead/scripts/lib/pkg-entries.mjs'
  );
  const files = new Map([
    ['package.json', '{"name":"root","workspaces":["packages/*"]}'],
    ['packages/a/package.json', JSON.stringify({ name: '@x/a', main: 'dist/index.js', bin: { a: './bin/a.js' } })],
    ['packages/b/package.json', JSON.stringify({ name: '@x/b', private: true, exports: { '.': './src/main.ts' } })],
    ['packages/broken/package.json', '{ not json'],
    ['docs/package.json', JSON.stringify({ devDependencies: { '@docusaurus/core': '3' } })]
  ]);
  const pkgs = collectNestedPackages(files);
  assert.deepEqual(pkgs.map((p) => p.dir).sort(), ['docs', 'packages/a', 'packages/b']);
  assert.equal(matchesNestedPackageEntry('packages/a/src/index.ts', pkgs)?.dir, 'packages/a');
  assert.equal(matchesNestedPackageEntry('packages/a/bin/a.js', pkgs)?.dir, 'packages/a');
  assert.equal(matchesNestedPackageEntry('packages/b/src/index.ts', pkgs), null, 'packages/a main must not leak into packages/b');
  assert.equal(matchesNestedPackageEntry('packages/b/src/main.ts', pkgs, { publicOnly: true })?.private, true);
  assert.equal(matchesNestedPackageEntry('src/index.ts', pkgs), null);
  assert.deepEqual(findConventionLoaders(pkgs.map((p) => p.manifest)), ['@docusaurus/core']);
});
