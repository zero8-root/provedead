/**
 * package.json entrypoint matching: structured main/module/types/bin/exports fields plus
 * script tokens (resolving `cd dir &&`, `--cwd`/`--prefix`/`-C`, and skipping globs).
 *
 * Part of provedead (skills/provedead/scripts/provedead.mjs). Zero dependencies; pure functions only,
 * so they can be unit-tested directly (tests/unit/).
 */

import { posix } from 'node:path';

export function parsePackageEntryHints(pkgObj, includeScripts = true) {
  const pathRefs = new Set();
  const scriptRefs = new Set();
  const collect = (val, bucket) => {
    if (typeof val === 'string') {
      const cleaned = val.trim().replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');
      if (cleaned) bucket.add(cleaned);
    } else if (Array.isArray(val)) {
      for (const v of val) collect(v, bucket);
    } else if (val && typeof val === 'object') {
      for (const v of Object.values(val)) collect(v, bucket);
    }
  };
  if (pkgObj) {
    collect(pkgObj.main, pathRefs);
    collect(pkgObj.module, pathRefs);
    collect(pkgObj.types, pathRefs);
    collect(pkgObj.typings, pathRefs);
    collect(pkgObj.bin, pathRefs);
    collect(pkgObj.exports, pathRefs);
    if (includeScripts) collect(pkgObj.scripts, scriptRefs);
  }
  return {
    paths: Array.from(pathRefs),
    scripts: Array.from(scriptRefs)
  };
}

export const PKG_ROOT_PREFIX_RE = /^(?:(?:dist|build|lib|es|es6|esm|cjs|types|out|src)\/)+/i;

export const PKG_EXT_RE = /\.(?:[mc]?[jt]sx?|d\.[mc]?ts)$/i;

export function normalizePkgComparable(relPath) {
  return String(relPath ?? '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^(?:\.\/)+/, '')
    .replace(PKG_ROOT_PREFIX_RE, '')
    .replace(PKG_EXT_RE, '');
}

export function matchesComparablePattern(patternComparable, targetComparable) {
  if (!patternComparable || !targetComparable) return false;
  if (patternComparable === targetComparable) return true;
  if (patternComparable.includes('*')) return wildcardMatch(patternComparable, targetComparable);
  return false;
}

/**
 * `*` matches one or more characters (including `/`, like package.json `exports` subpath patterns);
 * runs of `*` count as one. Greedy two-pointer matching with a single backtrack point is
 * O(pattern × text) in the worst case, unlike `.+/.+/.+` regexes, which can backtrack
 * exponentially on long paths taken from an untrusted package.json.
 */
export function wildcardMatch(pattern, text) {
  // Each `*` (after collapsing runs) becomes "one mandatory char" + "zero or more chars".
  // Symbols, not characters, so a literal `?` in a path is never treated as a wildcard.
  const ANY = Symbol('any');
  const STAR = Symbol('star');
  const tokens = [];
  for (const ch of pattern.replace(/\*+/g, '*')) {
    if (ch === '*') tokens.push(ANY, STAR);
    else tokens.push(ch);
  }
  let p = 0;
  let t = 0;
  let starP = -1;
  let starT = -1;
  while (t < text.length) {
    if (p < tokens.length && (tokens[p] === ANY || tokens[p] === text[t])) {
      p += 1;
      t += 1;
    } else if (p < tokens.length && tokens[p] === STAR) {
      starP = p;
      starT = t;
      p += 1;
    } else if (starP !== -1) {
      p = starP + 1;
      starT += 1;
      t = starT;
    } else {
      return false;
    }
  }
  while (p < tokens.length && tokens[p] === STAR) p += 1;
  return p === tokens.length;
}

export function joinScriptCwd(cwd, dir) {
  const next = posix.normalize(posix.join(cwd, String(dir).replace(/\\/g, '/')));
  return next === '.' ? '' : next.replace(/\/$/, '');
}

export function matchesPkgEntries(rel, entries) {
  const normRel = rel.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');
  const relNoExt = normRel.replace(PKG_EXT_RE, '');
  const relComparable = normalizePkgComparable(normRel);
  const pathEntries = Array.isArray(entries) ? entries : entries?.paths ?? [];
  const scriptEntries = Array.isArray(entries) ? [] : entries?.scripts ?? [];

  for (const rawEntry of pathEntries) {
    const entry = rawEntry.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');
    if (!entry) continue;
    if (entry === normRel || entry.replace(PKG_EXT_RE, '') === relNoExt) return true;
    if (matchesComparablePattern(normalizePkgComparable(entry), relComparable)) return true;
  }

  for (const rawScript of scriptEntries) {
    // Walk `a && cd dir && node x.js` segment by segment so `cd`/`--cwd` prefixes resolve relative paths.
    let cwd = '';
    for (const segment of rawScript.split(/&&|\|\||;|\|/)) {
      const words = segment.split(/[\s'"`()]+/).filter(Boolean);
      if (words[0] === 'cd' && words[1]) {
        cwd = joinScriptCwd(cwd, words[1]);
        continue;
      }
      // `--cwd`/`--prefix`/`-C` only apply to their own command; `cd` carries over to later segments.
      let segCwd = cwd;
      for (let w = 0; w < words.length; w += 1) {
        const word = words[w];
        if (/^(?:--cwd|--prefix|-C)$/.test(word) && words[w + 1]) {
          segCwd = joinScriptCwd(cwd, words[w + 1]);
          w += 1;
          continue;
        }
        const cwdFlag = /^--(?:cwd|prefix)=(.+)$/.exec(word);
        if (cwdFlag) {
          segCwd = joinScriptCwd(cwd, cwdFlag[1]);
          continue;
        }
        const tok = word.replace(/^--[A-Za-z0-9_-]+=/, '').replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');
        if (!tok) continue;
        // Only match script tokens that look like file paths (contain `/` or a JS/TS extension),
        // so bare shell words like `node`, `test`, `build`, `dev` never hide `src/node.ts` or `src/build.ts`.
        if (!tok.includes('/') && !PKG_EXT_RE.test(tok)) continue;
        // Globs in scripts are lint/test/format targets (`eslint src/**/*.ts`), not entrypoints:
        // treating them as patterns would mark every file live.
        if (tok.includes('*')) continue;
        // Inside `cd dir`/`--cwd dir`, the token only names a file under that directory.
        const cand = segCwd ? posix.normalize(posix.join(segCwd, tok)) : tok;
        if (cand === normRel || cand.replace(PKG_EXT_RE, '') === relNoExt) return true;
        if (matchesComparablePattern(normalizePkgComparable(cand), relComparable)) return true;
      }
    }
  }
  return false;
}

/**
 * Every nested package.json in the scanned tree (monorepo workspaces, `packages/*`, `apps/*`,
 * examples with their own manifest). `files` maps repo-relative paths to file text; the root
 * package.json (key `package.json`) is skipped because the caller already handles it.
 * Returns `{ dir, name, private, manifest, entries, publicEntries }` per package, deepest first.
 */
export function collectNestedPackages(files) {
  const pkgs = [];
  for (const [rel, text] of files) {
    if (rel === 'package.json' || !rel.endsWith('/package.json')) continue;
    let obj;
    try {
      obj = JSON.parse(String(text).replace(/^\uFEFF/, ''));
    } catch {
      continue;
    }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) continue;
    pkgs.push({
      dir: rel.slice(0, -'/package.json'.length),
      name: typeof obj.name === 'string' ? obj.name : null,
      private: obj.private === true,
      manifest: obj,
      entries: parsePackageEntryHints(obj, true),
      publicEntries: parsePackageEntryHints(obj, false)
    });
  }
  return pkgs.sort((a, b) => b.dir.length - a.dir.length);
}

/**
 * True when `rel` is an entrypoint of any nested package that contains it, matched relative to
 * that package's directory (so `packages/a/src/index.ts` matches `"main": "dist/index.js"` in
 * `packages/a/package.json`, but not the same path in `packages/b`).
 */
export function matchesNestedPackageEntry(rel, pkgs, { publicOnly = false } = {}) {
  for (const pkg of pkgs) {
    if (!rel.startsWith(`${pkg.dir}/`)) continue;
    const inner = rel.slice(pkg.dir.length + 1);
    if (matchesPkgEntries(inner, publicOnly ? pkg.publicEntries : pkg.entries)) return pkg;
  }
  return null;
}

// Dependencies whose presence means files are loaded by directory/file-name convention or
// auto-imported without an import statement anywhere in the repo.
export const CONVENTION_LOADER_DEPS = [
  'nuxt',
  'nuxt3',
  '@nuxt/kit',
  'unplugin-vue-components',
  'unplugin-auto-import',
  'astro',
  '@sveltejs/kit',
  '@remix-run/dev',
  '@react-router/dev',
  'gatsby',
  '@docusaurus/core',
  'vitepress',
  'vuepress',
  'expo-router',
  '@tanstack/router-plugin',
  '@tanstack/react-start',
  '@redwoodjs/core',
  '@fastify/autoload',
  'fastify-autoload',
  'egg',
  '@adonisjs/core',
  'sails',
  '@loopback/core',
  'require-all',
  'require-directory',
  'bulk-require'
];

/** Names of convention-loading dependencies declared by any of the given package.json objects. */
export function findConventionLoaders(pkgObjs) {
  const found = new Set();
  for (const obj of pkgObjs) {
    if (!obj || typeof obj !== 'object') continue;
    for (const field of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
      const deps = obj[field];
      if (!deps || typeof deps !== 'object') continue;
      for (const dep of CONVENTION_LOADER_DEPS) if (Object.hasOwn(deps, dep)) found.add(dep);
    }
  }
  return Array.from(found).sort();
}
