// Unit + property tests for the zero-dependency JS/TS lexer (skills/provedead/scripts/lib/js-lexer.mjs).
// Each regression case names the bug it pins down; the property tests fuzz invariants every input must keep.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lexJsSource, splitTopLevelObjectEntries, stripJsComments } from '../../skills/provedead/scripts/lib/js-lexer.mjs';

const lex = (src) => lexJsSource(src);

test('line and block comments are removed while every newline is kept', () => {
  const src = 'a // drop me\nb /* drop\nme */ c\n';
  const { stripped, codeOnly } = lex(src);
  // a block comment becomes one space plus its newlines
  assert.equal(stripped, 'a \nb  \n c\n');
  assert.equal(codeOnly, stripped);
});

test('"/*" inside a string is not a comment (uptime-kuma: wiped live code until the next */)', () => {
  const src = 'const route = "/api/auth/*";\nimport { live } from "./x";\n/** doc */\n';
  const { stripped } = lex(src);
  assert.match(stripped, /import \{ live \} from "\.\/x";/);
  assert.match(stripped, /"\/api\/auth\/\*"/);
});

test('template literal bodies are masked in codeOnly but ${...} expressions stay code', () => {
  const src = 'const doc = `\nexport const fakeDocExport = 1;\n${realCall(1)}\n`;\n';
  const { stripped, codeOnly } = lex(src);
  assert.match(stripped, /fakeDocExport/, 'stripped keeps literal text for reference lookups');
  assert.doesNotMatch(codeOnly, /fakeDocExport/, 'codeOnly must not expose declarations inside templates');
  assert.match(codeOnly, /\$\{realCall\(1\)\}/);
});

test('nested template inside ${} is lexed correctly', () => {
  const src = 'const a = `x ${cond ? `inner ${deep}` : "s"} y`; export const after = 1;\n';
  const { codeOnly } = lex(src);
  assert.match(codeOnly, /export const after = 1;/);
  assert.match(codeOnly, /\$\{deep\}/);
});

test('regex literals containing /* or // are not comments', () => {
  for (const src of ['export default /[/*]/;\nexport const ok = 1;\n', 'const r = /https?:\\/\\//g; export const ok = 1;\n']) {
    const { stripped } = lex(src);
    assert.match(stripped, /export const ok = 1;/, src);
  }
});

test('regex after control-flow parens and after return, division after member access', () => {
  assert.match(stripJsComments('if (x) /a\\/b/.test(y); // c\nkeep();\n'), /\/a\\\/b\/\.test\(y\); \nkeep\(\);/);
  assert.match(stripJsComments('function f(){ return /x*/.test(s) }\n'), /return \/x\*\/\.test\(s\)/);
  // `obj.in / 2 / 3` is division, so the `//`-free remainder must survive untouched
  assert.equal(stripJsComments('const v = obj.in / 2 / 3; // tail\n'), 'const v = obj.in / 2 / 3; \n');
});

test('JSX closing tags, fragments and self-closing tags are not regex literals', () => {
  const src = 'const el = <div><br/></div>; const f = <></>; // c\nexport const ok = 1;\n';
  const { stripped } = lex(src);
  assert.match(stripped, /<div><br\/><\/div>; const f = <><\/>; \nexport const ok = 1;/);
});

test('CRLF line continuations inside strings keep line numbers exact', () => {
  const src = 'const s = "a\\\r\nb";\r\nexport const x = 1;\r\n';
  const { stripped, codeOnly } = lex(src);
  assert.equal(stripped.split('\n').length, src.split('\n').length);
  assert.equal(codeOnly.split('\n').length, src.split('\n').length);
  assert.match(codeOnly.split('\n')[2], /export const x = 1;/);
});

test('an unclosed quote (JSX apostrophe) does not mask the rest of the line in codeOnly', () => {
  const src = "const Page = () => <p>Don't panic</p>; module.exports = { Page };\nconst next = 1;\n";
  const { codeOnly, stripped } = lex(src);
  assert.match(codeOnly.split('\n')[0], /module\.exports = \{ Page \};/);
  assert.equal(codeOnly.length, stripped.length);
  assert.match(codeOnly.split('\n')[1], /const next = 1;/);
});

test('string bodies are masked in codeOnly with same length, quotes kept', () => {
  const { codeOnly } = lex('const a = "export const no = 1"; const b = \'x\';\n');
  assert.equal(codeOnly, 'const a = "                   "; const b = \' \';\n');
});

test('splitTopLevelObjectEntries handles nested values, methods, spreads and trailing commas', () => {
  const body = '{\n  live: () => { return 1; },\n  nested: { inner: 1, other: [1, 2] },\n  method() { return 2; },\n  ...spread,\n  last,\n};\nafter();';
  const parts = splitTopLevelObjectEntries(body, 1).map((p) => p.trim()).filter(Boolean);
  const keys = parts.map((p) => p.replace(/^(?:async\s+|get\s+|set\s+|\*\s*)/, '').split(/[\s:(=]/)[0]);
  assert.deepEqual(keys, ['live', 'nested', 'method', '...spread', 'last']);
  assert.ok(!parts.some((p) => /inner|other/.test(p)), 'nested keys must not leak into top-level entries');
});

// ---------------------------------------------------------------------------
// Property tests: seeded random programs built from tricky fragments
// ---------------------------------------------------------------------------

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const FRAGMENTS = [
  'a', 'obj.in', 'x', ' ', ' ', '\n', '\r\n', ';', '(', ')', '{', '}', '[', ']', ',', '=', '+', '*', '/', '<', '>',
  'return ', 'if (x) ', 'typeof ', 'await ', 'export const v = 1;', 'module.exports = { a, b: () => { }, c() {} };',
  '"str"', "'s'", '"/*"', "'//'", '"esc\\"q"', '"a\\\r\nb"', "Don't", '`t`', '`a ${b} c`', '`${`n${m}`}`',
  '// line comment', '/* block */', '/* multi\nline */', '/re[/*]/g', '/a\\/b/', '<div>', '</div>', '<br/>', '<></>',
  '${', '`', "'", '"', '\\'
];

function randomProgram(rand, size) {
  let s = '';
  for (let i = 0; i < size; i += 1) s += FRAGMENTS[Math.floor(rand() * FRAGMENTS.length)];
  return s;
}

const countNewlines = (s) => (s.match(/\n/g) ?? []).length;

test('property: stripped and codeOnly keep every newline and have identical per-line lengths', () => {
  const rand = mulberry32(0x5eed);
  for (let i = 0; i < 3000; i += 1) {
    const src = randomProgram(rand, 1 + Math.floor(rand() * 40));
    const { stripped, codeOnly } = lex(src);
    const ctx = `seed case #${i}: ${JSON.stringify(src)}`;
    assert.equal(countNewlines(stripped), countNewlines(src), `stripped newline count — ${ctx}`);
    assert.equal(countNewlines(codeOnly), countNewlines(src), `codeOnly newline count — ${ctx}`);
    // codeOnly is a same-shape mask of stripped, so line/column lookups agree between the two
    assert.equal(codeOnly.length, stripped.length, `codeOnly/stripped length — ${ctx}`);
    const sl = stripped.split('\n');
    const cl = codeOnly.split('\n');
    for (let k = 0; k < sl.length; k += 1) assert.equal(cl[k].length, sl[k].length, `line ${k + 1} length — ${ctx}`);
  }
});

test('property: lexing is linear-ish and never hangs on adversarial input', () => {
  const rand = mulberry32(42);
  const big = randomProgram(rand, 20000);
  const started = performance.now();
  lex(big);
  const ms = performance.now() - started;
  assert.ok(ms < 2000, `lexing ${big.length} chars took ${ms.toFixed(0)}ms`);
});

test('property: code without comments, strings, templates or regex passes through unchanged', () => {
  const rand = mulberry32(7);
  const plain = ['a', 'b1', ' ', '\n', ';', '(', ')', '{', '}', '=', '+', '-', 'return ', 'const ', '.', ','];
  for (let i = 0; i < 1000; i += 1) {
    let src = '';
    const n = 1 + Math.floor(rand() * 30);
    for (let k = 0; k < n; k += 1) src += plain[Math.floor(rand() * plain.length)];
    const { stripped, codeOnly } = lex(src);
    assert.equal(stripped, src, JSON.stringify(src));
    assert.equal(codeOnly, src, JSON.stringify(src));
  }
});
