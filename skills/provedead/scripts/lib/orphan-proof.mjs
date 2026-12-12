/**
 * Extra proof required before the zero-dependency fallback scanner may rate an orphan file
 * (or an isolated dead cycle) `HIGH`, the only confidence `--mode auto` cuts.
 *
 * The orphan check itself already requires zero resolved importers AND zero mentions of the
 * file's path, basename or stem in any tracked text file. What it cannot see is code that is
 * loaded without being named: standalone scripts run by hand or by external schedulers,
 * framework directory conventions, auto-import plugins and opaque `require(variable)` loaders.
 * Each rule below returns a human-readable reason; any reason keeps the finding at `MEDIUM`.
 *
 * Part of provedead (skills/provedead/scripts/provedead.mjs). Zero dependencies; pure functions only.
 */

// Directories whose files are usually run by hand, served as-is, or picked up by a tool/framework
// convention rather than imported.
export const ENTRY_LIKE_DIR_RE =
  /(^|\/)(scripts?|bin|tools?|examples?|demos?|samples?|benchmarks?|bench|perf|playground|sandbox|docs?|dev-docs|website|e2e|cypress|playwright|mocks?|__mocks__|stories|public|static|assets|theme|layouts?|pages|templates?|generators?|blueprints?|codemods?|config|configs|\.[^/]+)\//i;

// Stems that bundlers, runtimes and frameworks treat as default entries without any config
// (webpack `src/index.js`, `main.ts`, `server.js`, service workers, extension scripts...).
export const ENTRY_LIKE_STEM_RE =
  /^(index|main|app|server|entry|entry[-.]\w+|bootstrap|polyfills?|setup[-.\w]*|globals?|cli|worker|sw|service-?worker|background|content(-script)?|preload|init|start|register|instrumentation|middleware)$/i;

const ENTRY_CONTENT_RES = [
  [/^#!/, 'has a shebang (CLI script)'],
  [/\bprocess\.argv\b/, 'reads process.argv (standalone script)'],
  [/\brequire\.main\s*===?\s*module\b|\bmodule\s*===?\s*require\.main\b/, 'checks require.main (standalone script)'],
  [/\bimport\.meta\.main\b/, 'checks import.meta.main (standalone script)'],
  [/\.listen\s*\(/, 'starts a server with .listen() (entry script)']
];

const HAS_EXPORT_RE =
  /(^|[\n;])\s*export\s+(?:default\b|async\s|function\b|const\b|let\b|var\b|class\b|enum\b|interface\b|type\b|abstract\b|declare\b|\{|\*)|\bmodule\.exports\b|\bexports\.[A-Za-z_$][\w$]*\s*=/;

// `import(x)` / `require(x)` whose argument is not a string literal. Template literals are
// left to the trap index, which resolves their static directory prefix precisely.
const OPAQUE_LOADER_RE = /(?<![\w$.])(?:import|require)\s*\(\s*(?![\s)'"`])/;

// `require('./locales/' + lang)`: a literal prefix concatenated with a value.
const CONCAT_LOADER_RE = /(?<![\w$.])(?:import|require)\s*\(\s*['"]([^'"\n]*)['"]\s*\+/g;
const DIR_LISTING_RE = /\b(?:readdirSync|readdir|opendirSync|opendir|globSync|glob|globby|fastGlob|fg|walk|walkSync|scandir)\s*\(/;
// Path segments too generic to say which directory a loader reads.
const GENERIC_SEGMENTS = new Set(['', '.', '..', 'src', 'lib', 'app', 'apps', 'packages', 'dist', 'build', 'node_modules']);

const posixDirname = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
const joinRel = (base, spec) => {
  const out = [];
  for (const seg of `${base}/${spec}`.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') out.pop();
    else out.push(seg);
  }
  return out.join('/');
};

/**
 * Where module loaders with a non-literal specifier may reach. A file a loader selects by name is
 * already protected (its name appears in the loader's text); the risk is loaders that take every
 * file of a directory, and those have to name that directory somewhere. So each opaque loader
 * blocks: its own directory subtree, plus any directory whose name appears as a string literal
 * in the loader file or the files it imports directly. `'./prefix/' + x` concatenations block
 * the prefix directory. Loaders in script/example directories are ignored unless they list
 * directories themselves (they almost always load config files or npm packages by name).
 * @param {{ rel: string, stripped?: string, codeOnly?: string }[]} records non-test code records
 * @param {(rel: string) => Iterable<string>} importsOf direct relative imports of a file
 * @returns {{ caller: string, dir: string, segments: Set<string>, prefixes: string[] }[]}
 */
export function findLoaderScopes(records, importsOf = () => []) {
  const byRel = new Map(records.map((r) => [r.rel, r]));
  const literalSegments = (text) => {
    const segs = new Set();
    for (const m of String(text ?? '').matchAll(/['"`]([^'"`\n]{1,200})['"`]/g)) {
      for (const seg of m[1].split(/[\\/]/)) {
        if (/^[\w@.-]{2,}$/.test(seg) && !GENERIC_SEGMENTS.has(seg.toLowerCase())) segs.add(seg.toLowerCase());
      }
    }
    return segs;
  };
  const scopes = [];
  for (const rec of records) {
    const code = rec.codeOnly ?? rec.stripped ?? '';
    const stripped = rec.stripped ?? code;
    const opaque = OPAQUE_LOADER_RE.test(code);
    const prefixes = [];
    for (const m of stripped.matchAll(CONCAT_LOADER_RE)) {
      const prefix = m[1];
      if (prefix.startsWith('.')) prefixes.push(joinRel(posixDirname(rec.rel), posixDirname(`${prefix}x`)));
      else prefixes.push(posixDirname(rec.rel));
    }
    if (!opaque && prefixes.length === 0) continue;
    if (ENTRY_LIKE_DIR_RE.test(rec.rel) && !DIR_LISTING_RE.test(code)) continue;
    const segments = new Set();
    if (opaque) {
      for (const s of literalSegments(stripped)) segments.add(s);
      for (const dep of importsOf(rec.rel)) for (const s of literalSegments(byRel.get(dep)?.stripped)) segments.add(s);
    }
    scopes.push({ caller: rec.rel, dir: opaque ? posixDirname(rec.rel) : null, segments, prefixes });
  }
  return scopes;
}

/** Reason a loader scope may reach `rel`, or null. */
export function loaderBlocker(rel, scopes) {
  const dir = posixDirname(rel);
  const lowerSegs = dir.toLowerCase().split('/');
  const inside = (base) => base === '' || dir === base || dir.startsWith(`${base}/`);
  for (const s of scopes) {
    if (s.caller === rel) continue;
    if (s.dir !== null && inside(s.dir)) return `${s.caller} loads modules with a non-literal import()/require() from its own directory tree`;
    const prefix = s.prefixes.find((p) => inside(p));
    if (prefix !== undefined) return `${s.caller} loads modules by concatenating a path under ${prefix || '.'}/`;
    const seg = lowerSegs.find((x) => s.segments.has(x));
    if (seg) return `${s.caller} loads modules with a non-literal import()/require() and names the "${seg}" directory`;
  }
  return null;
}

/**
 * Repo-level reason that blocks every fallback `HIGH`.
 * @param {{ conventionLoaders: string[] }} repo
 */
export function repoHighBlocker({ conventionLoaders = [] }) {
  if (conventionLoaders.length > 0) {
    return `uses ${conventionLoaders.slice(0, 3).join(', ')}, which load files by convention without an import`;
  }
  return null;
}

/**
 * File-level reason that blocks `HIGH` for one orphan/cycle member, or null when it may be proven.
 * @param {string} rel repo-relative path
 * @param {string} codeOnly lexed source with literal bodies masked (see js-lexer.mjs)
 * @param {string} raw original source (for the shebang check)
 */
export function fileHighBlocker(rel, codeOnly, raw = '') {
  const dirMatch = ENTRY_LIKE_DIR_RE.exec(rel);
  if (dirMatch) return `lives under ${dirMatch[2]}/, where files are often run directly or loaded by convention`;
  const stem = rel.split('/').pop().replace(/\.[mc]?[jt]sx?$/i, '');
  if (ENTRY_LIKE_STEM_RE.test(stem)) return `"${stem}" is a default entry name for bundlers/runtimes`;
  for (const [re, why] of ENTRY_CONTENT_RES) {
    if (re.test(re.source.startsWith('^#!') ? raw : codeOnly)) return why;
  }
  if (!HAS_EXPORT_RE.test(codeOnly)) return 'exports nothing, so it can only run as a standalone script';
  return null;
}
