// Unit tests for the extra proof required before a fallback orphan/cycle may be rated HIGH
// (skills/provedead/scripts/lib/orphan-proof.mjs). Every blocker keeps a finding at MEDIUM.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lexJsSource } from '../../skills/provedead/scripts/lib/js-lexer.mjs';
import { fileHighBlocker, findLoaderScopes, loaderBlocker, repoHighBlocker } from '../../skills/provedead/scripts/lib/orphan-proof.mjs';

const blocker = (rel, src) => fileHighBlocker(rel, lexJsSource(src).codeOnly, src);
const rec = (rel, src) => ({ rel, ...lexJsSource(src) });

test('a plain module that exports something in an ordinary directory may be proven dead', () => {
  assert.equal(blocker('src/features/billing/UserDeleteButton.tsx', 'export function UserDeleteButton() { return null; }\n'), null);
  assert.equal(blocker('src/lib/format.cjs', 'module.exports = { formatMoney };\n'), null);
  assert.equal(blocker('src/lib/x.js', 'exports.fmt = () => 1;\n'), null);
});

test('script, example, docs, framework-convention and hidden directories block HIGH', () => {
  for (const rel of [
    'scripts/build.js',
    'examples/route-prefix.js',
    'examples/benchmark/hooks.js',
    'bin/cli.js',
    'docs/snippet.js',
    'dev-docs/src/theme/MDXComponents.js',
    'src/pages/about.tsx',
    'public/sw-helper.js',
    '.storybook/decorators.js',
    'packages/a/tools/gen.mjs'
  ]) {
    assert.match(blocker(rel, 'export const x = 1;\n') ?? '', /lives under/, rel);
  }
  assert.equal(blocker('src/app/(main)/admin/UserDeleteButton.tsx', 'export const X = 1;\n'), null, 'Next.js app/ components are not routes');
});

test('default entry stems block HIGH (webpack src/index.js needs no config)', () => {
  for (const rel of ['src/index.js', 'src/main.ts', 'server.js', 'src/sw.js', 'src/polyfills.ts', 'src/setup-env.ts', 'src/instrumentation.ts']) {
    assert.match(blocker(rel, 'export const x = 1;\n') ?? '', /default entry name/, rel);
  }
});

test('standalone-script content blocks HIGH', () => {
  assert.match(blocker('src/x.js', '#!/usr/bin/env node\nexport const a = 1;\n'), /shebang/);
  assert.match(blocker('src/x.js', 'export const a = process.argv[2];\n'), /process\.argv/);
  assert.match(blocker('src/x.js', 'export const a = 1;\nif (require.main === module) run();\n'), /require\.main/);
  assert.match(blocker('src/x.js', 'export const a = 1;\nif (import.meta.main) run();\n'), /import\.meta\.main/);
  assert.match(blocker('src/x.js', "export const a = 1;\napp.listen(3000);\n"), /listen/);
  assert.match(blocker('src/x.js', "console.log('side effect only');\n"), /exports nothing/);
});

test('exports inside strings or comments do not count as exports', () => {
  assert.match(blocker('src/x.js', "const doc = 'export const a = 1';\n// export default x\n"), /exports nothing/);
});

test('convention-loading frameworks block HIGH', () => {
  assert.match(repoHighBlocker({ conventionLoaders: ['nuxt'] }), /nuxt/);
  assert.equal(repoHighBlocker({ conventionLoaders: [] }), null);
});

test('opaque loaders block their own directory tree and directories they name', () => {
  const scopes = findLoaderScopes(
    [
      rec('src/server/loader.js', "const dir = path.join(__dirname, '..', 'handlers');\nfor (const f of fs.readdirSync(dir)) require(path.join(dir, f));\n"),
      rec('src/feature/a.js', 'export const a = 1;\n')
    ],
    () => []
  );
  assert.equal(scopes.length, 1);
  assert.match(loaderBlocker('src/server/util/x.js', scopes) ?? '', /own directory tree/);
  assert.match(loaderBlocker('src/handlers/orphan.js', scopes) ?? '', /"handlers"/);
  assert.equal(loaderBlocker('src/feature/a.js', scopes), null, 'unrelated directories stay provable');
});

test('directory names can come from a directly imported helper', () => {
  const records = [
    rec('src/openapi/contracts.ts', "import { discover } from './discover';\nconst m = await import(pathToFileURL(file).href);\n"),
    rec('src/openapi/discover.ts', "export const discover = () => walk(path.join(root, 'src', 'app', 'api'));\n")
  ];
  const scopes = findLoaderScopes(records, (rel) => (rel === 'src/openapi/contracts.ts' ? ['src/openapi/discover.ts'] : []));
  assert.match(loaderBlocker('src/app/api/users/helper.ts', scopes) ?? '', /"api"/);
  assert.equal(loaderBlocker('src/app/(main)/admin/UserDeleteButton.tsx', scopes), null, 'generic src/app segments do not block');
});

test('concatenated specifiers block the prefix directory', () => {
  const scopes = findLoaderScopes([rec('src/i18n/index.js', "export const load = (l) => require('./locales/' + l);\n")]);
  assert.match(loaderBlocker('src/i18n/locales/fr.js', scopes) ?? '', /concatenating a path under src\/i18n\/locales/);
  assert.equal(loaderBlocker('src/other/fr.js', scopes), null);
});

test('loaders in script directories are ignored unless they list directories', () => {
  assert.equal(findLoaderScopes([rec('scripts/release.js', 'const pkg = require(getPackageJsonPath(name));\n')]).length, 0);
  assert.equal(findLoaderScopes([rec('scripts/boot.js', 'for (const f of fs.readdirSync(d)) require(f);\n')]).length, 1);
});

test('literal specifiers and method calls are not opaque loaders', () => {
  const scopes = findLoaderScopes([
    rec('src/a.js', "import('./b.js'); require('./c'); require.resolve(x); loader.require(x); const t = import(`./d.js`);\n")
  ]);
  assert.equal(scopes.length, 0);
});
