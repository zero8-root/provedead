#!/usr/bin/env node
/**
 * Release consistency gate.
 *
 *   node scripts/release-check.mjs                 # every version string matches package.json + CHANGELOG entry exists
 *   node scripts/release-check.mjs --tag v1.2.3    # ...and the git tag matches the version
 *   node scripts/release-check.mjs --notes         # print the CHANGELOG section for the current version (release notes)
 *
 * Every CHANGELOG release section must contain a non-empty `### Detection behavior changes` subsection
 * ("None." is allowed), so users can tell from the notes alone whether an upgrade changes what gets
 * classified as dead or how confident the classification is.
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8').replace(/^﻿/, '');
const REQUIRED_SECTION = '### Detection behavior changes';

function versionSites(v) {
  const json = (rel, get) => ({ rel, actual: get(JSON.parse(read(rel))) });
  const text = (rel, re) => {
    const m = re.exec(read(rel));
    return { rel: `${rel} (${re.source.slice(0, 40)}…)`, actual: m ? m[1] : null };
  };
  return [
    json('.claude-plugin/plugin.json', (j) => j.version),
    json('.codex-plugin/plugin.json', (j) => j.version),
    json('plugin.json', (j) => j.version),
    json('gemini-extension.json', (j) => j.version),
    text('skills/provedead/scripts/provedead.mjs', /const VERSION = '([^']+)'/),
    text('skills/provedead/scripts/provedead.mjs', /\* provedead v(\S+) —/),
    text('README.md', /badge\/version-([0-9][^-]*)-/),
    text('README.md', /zero8-root\/provedead@v(\S+)/),
    text('README.md', /Runtime safety & verification layer \(`v([^`]+)`\)/),
    text('INSTALL.md', /zero8-root\/provedead@v(\S+)/),
    text('tests/provedead.test.mjs', /'provedead ([0-9][^']*)'/)
  ].map((s) => ({ ...s, expected: v }));
}

export function changelogSection(changelog, version) {
  const lines = changelog.split(/\r?\n/);
  const start = lines.findIndex((l) => new RegExp(`^## \\[${version.replace(/\./g, '\\.')}\\]`).test(l));
  if (start === -1) return null;
  let end = lines.findIndex((l, i) => i > start && /^## \[/.test(l));
  if (end === -1) end = lines.length;
  return { heading: lines[start], body: lines.slice(start + 1, end).join('\n').trim() };
}

function checkSection(section, version) {
  const problems = [];
  if (!/^## \[[^\]]+\] - \d{4}-\d{2}-\d{2}$/.test(section.heading)) {
    problems.push(`CHANGELOG heading for ${version} must look like "## [${version}] - YYYY-MM-DD" (got "${section.heading}")`);
  }
  const idx = section.body.indexOf(REQUIRED_SECTION);
  if (idx === -1) {
    problems.push(`CHANGELOG ${version} is missing "${REQUIRED_SECTION}" (write "None." if detection is unchanged)`);
  } else {
    const after = section.body.slice(idx + REQUIRED_SECTION.length).split(/\n### /)[0].trim();
    if (!after) problems.push(`CHANGELOG ${version} "${REQUIRED_SECTION}" is empty (write "None." if detection is unchanged)`);
  }
  return problems;
}

function main() {
  const argv = process.argv.slice(2);
  const tagIdx = argv.indexOf('--tag');
  const tag = tagIdx === -1 ? null : argv[tagIdx + 1];
  const version = JSON.parse(read('package.json')).version;
  const changelog = read('CHANGELOG.md');
  const section = changelogSection(changelog, version);

  if (argv.includes('--notes')) {
    if (!section) throw new Error(`CHANGELOG.md has no section for ${version}`);
    process.stdout.write(`${section.body}\n`);
    return;
  }

  const problems = [];
  if (tagIdx !== -1 && !tag) problems.push('--tag needs a value');
  if (tag && tag !== `v${version}`) problems.push(`tag ${tag} does not match package.json version v${version}`);
  for (const s of versionSites(version)) {
    if (s.actual !== s.expected) problems.push(`${s.rel}: found ${s.actual ?? 'nothing'}, expected ${s.expected}`);
  }
  if (!section) problems.push(`CHANGELOG.md has no "## [${version}] - YYYY-MM-DD" section`);
  else problems.push(...checkSection(section, version));

  if (problems.length) {
    process.stderr.write(`✖ release-check failed for ${version}:\n${problems.map((p) => `  - ${p}`).join('\n')}\n`);
    process.exitCode = 1;
    return;
  }
  process.stdout.write(`✔ release-check ${version}${tag ? ` (${tag})` : ''}: versions consistent, CHANGELOG entry valid\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (err) {
    process.stderr.write(`✖ ${err.message}\n`);
    process.exitCode = 1;
  }
}
