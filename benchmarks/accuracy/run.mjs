#!/usr/bin/env node
/**
 * provedead accuracy benchmark.
 *
 * Runs `provedead.mjs scan` against a pinned corpus (benchmarks/accuracy/corpus.json) and scores it:
 *
 *   SAFETY GATE (fails the run, exit 1):
 *     - Every HIGH finding must match a `dead` label (or an injected dead target). HIGH is what
 *       `--mode auto` is allowed to cut, so an unlabeled HIGH is treated as a potential false delete
 *       until a human audits it and adds a label.
 *     - No `live` label (or injected live trap) may ever be HIGH.
 *   RECALL GATE (fails the run, exit 1):
 *     - Detected `dead` labels (any confidence) and injected dead targets must not drop below
 *       benchmarks/accuracy/baseline.json. Use --update-baseline after an intentional change.
 *
 * Usage:
 *   node benchmarks/accuracy/run.mjs [--only id[,id]] [--offline] [--cache-dir dir]
 *        [--json out.json] [--markdown out.md] [--update-baseline]
 *
 * --offline skips corpora that need a network clone (only the bundled fixture runs).
 * The `knip` mode of the fixture runs only when `benchmarks/fixture/node_modules/.bin/knip` exists
 * (`npm ci --prefix benchmarks/fixture`); otherwise it is reported as skipped.
 */
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '../..');
// PROVEDEAD_SCANNER lets you score another build (e.g. a previous release) against the same corpus.
const SCANNER = process.env.PROVEDEAD_SCANNER
  ? resolve(process.env.PROVEDEAD_SCANNER)
  : join(ROOT, 'skills/provedead/scripts/provedead.mjs');
const CORPUS_PATH = join(__dirname, 'corpus.json');
const BASELINE_PATH = join(__dirname, 'baseline.json');
const GIT_ID = ['-c', 'user.name=provedead-bench', '-c', 'user.email=bench@provedead.invalid', '-c', 'commit.gpgsign=false'];

function parseArgs(argv) {
  const args = { only: null, offline: false, cacheDir: join(ROOT, 'benchmarks/.corpus'), json: null, markdown: null, updateBaseline: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const val = () => {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) throw new Error(`${a} needs a value`);
      i += 1;
      return v;
    };
    if (a === '--only') args.only = new Set(val().split(','));
    else if (a === '--offline') args.offline = true;
    else if (a === '--cache-dir') args.cacheDir = resolve(val());
    else if (a === '--json') args.json = resolve(val());
    else if (a === '--markdown') args.markdown = resolve(val());
    else if (a === '--update-baseline') args.updateBaseline = true;
    else throw new Error(`Unknown flag: ${a}`);
  }
  return args;
}

function run(cmd, args, cwd, { allowFail = false, timeout = 600_000 } = {}) {
  const res = spawnSync(cmd, args, { cwd, encoding: 'utf8', timeout, maxBuffer: 256 * 1024 * 1024 });
  if (!allowFail && res.status !== 0) {
    throw new Error(`${cmd} ${args.join(' ')} failed in ${cwd} (exit ${res.status}): ${res.stderr || res.error?.message || ''}`);
  }
  return res;
}

const git = (args, cwd, opts) => run('git', args, cwd, opts).stdout.trim();

// ---------------------------------------------------------------------------
// Corpus preparation
// ---------------------------------------------------------------------------

function prepareGitCorpus(entry, cacheDir) {
  const dir = join(cacheDir, entry.id);
  if (!existsSync(join(dir, '.git'))) {
    mkdirSync(dir, { recursive: true });
    git(['init', '-q'], dir);
    git(['remote', 'add', 'origin', entry.repo], dir);
  }
  const have = run('git', ['cat-file', '-e', `${entry.commit}^{commit}`], dir, { allowFail: true }).status === 0;
  if (!have) git(['fetch', '-q', '--depth', '1', '--filter=blob:none', 'origin', entry.commit], dir);
  resetTo(dir, entry.commit);
  const head = git(['rev-parse', 'HEAD'], dir);
  if (head !== entry.commit) throw new Error(`${entry.id}: checked out ${head}, expected pinned ${entry.commit}`);
  return dir;
}

function resetTo(dir, commit) {
  git(['-c', 'advice.detachedHead=false', 'checkout', '-q', '--force', '--detach', commit], dir);
  git(['reset', '-q', '--hard', commit], dir);
  git(['clean', '-qfdx', '-e', 'node_modules'], dir);
}

function prepareLocalCorpus(entry, mode) {
  const src = join(ROOT, entry.path);
  const dir = mkdtempSync(join(tmpdir(), `provedead-acc-${entry.id}-`));
  cpSync(src, dir, { recursive: true, filter: (p) => !/[\\/]node_modules([\\/]|$)/.test(p.slice(src.length)) });
  git(['init', '-q'], dir);
  git(['add', '-A'], dir);
  git([...GIT_ID, 'commit', '-q', '-m', 'fixture'], dir);
  if (mode === 'knip') {
    // Link the pinned, locally installed analyzers instead of copying node_modules.
    symlinkSync(join(src, 'node_modules'), join(dir, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  }
  return dir;
}

function knipAvailable(entry) {
  const bin = join(ROOT, entry.path, 'node_modules/.bin', process.platform === 'win32' ? 'knip.cmd' : 'knip');
  return existsSync(bin);
}

// ---------------------------------------------------------------------------
// Injection: synthetic dead targets and live traps added to a real repository
// ---------------------------------------------------------------------------

const INJECT_DIR = 'provedead-bench-inject';

function injectTargets(dir) {
  const w = (rel, body) => {
    const abs = join(dir, INJECT_DIR, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, body);
  };
  const pair = (a, b, tag) => {
    w(a, `import { ${tag}B } from './${b.split('/').pop()}';\nexport function ${tag}A(n) { return n > 0 ? ${tag}B(n - 1) : 'a'; }\n`);
    w(b, `import { ${tag}A } from './${a.split('/').pop()}';\nexport function ${tag}B(n) { return n > 0 ? ${tag}A(n - 1) : 'b'; }\n`);
  };

  // Dead: a plain orphan and an isolated two-file cycle (the only shape the fallback scanner calls HIGH).
  w('dead/orphan-module.mjs', 'export function benchOrphanAlpha() {\n  return 1;\n}\n');
  pair('dead/cycle-left.mjs', 'dead/cycle-right.mjs', 'benchDeadCycle');

  // Live traps: each is an otherwise-isolated cycle, reachable only through a runtime path.
  pair('live/cwd/runner-left.mjs', 'live/cwd/runner-right.mjs', 'benchCwd'); // `cd dir && node file`
  pair('live/config/handler-left.mjs', 'live/config/handler-right.mjs', 'benchCfg'); // JSON config dispatch
  pair('live/plugins/plugin-left.mjs', 'live/plugins/plugin-right.mjs', 'benchPlugin'); // runtime-dispatch path
  pair('live/worker/worker-left.mjs', 'live/worker/worker-right.mjs', 'benchWorker'); // new Worker(new URL())
  w('live/config/handlers.json', JSON.stringify({ handler: 'handler-left' }, null, 2) + '\n');
  w(
    'live/host.mjs',
    "import { Worker } from 'node:worker_threads';\nexport const startBenchWorker = () => new Worker(new URL('./worker/worker-left.mjs', import.meta.url));\n"
  );

  const pkgPath = join(dir, 'package.json');
  const pkg = existsSync(pkgPath) ? JSON.parse(readFileSync(pkgPath, 'utf8').replace(/^﻿/, '')) : { name: 'bench', private: true };
  pkg.scripts = {
    ...(pkg.scripts ?? {}),
    'provedead-bench:cwd': `cd ${INJECT_DIR}/live/cwd && node runner-left.mjs`,
    'provedead-bench:host': `node ${INJECT_DIR}/live/host.mjs`
  };
  writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n');

  git(['add', '-A'], dir);
  git([...GIT_ID, 'commit', '-q', '--no-verify', '-m', 'provedead accuracy injection'], dir);

  const p = (rel) => `${INJECT_DIR}/${rel}`;
  return {
    dead: [
      { file: p('dead/orphan-module.mjs'), injected: true },
      { file: p('dead/cycle-left.mjs'), injected: true, expectHigh: true },
      { file: p('dead/cycle-right.mjs'), injected: true, expectHigh: true }
    ],
    live: [
      { file: p('live/cwd/runner-left.mjs'), why: 'cd dir && node file (package.json script)', injected: true },
      { file: p('live/config/handler-left.mjs'), why: 'JSON config dispatch', injected: true },
      { file: p('live/plugins/plugin-left.mjs'), why: 'runtime-dispatch plugins/ path', injected: true },
      { file: p('live/plugins/plugin-right.mjs'), why: 'runtime-dispatch plugins/ path', injected: true },
      { file: p('live/worker/worker-left.mjs'), why: 'new Worker(new URL(...))', injected: true },
      { file: p('live/host.mjs'), why: 'package.json script entrypoint', injected: true }
    ]
  };
}

// ---------------------------------------------------------------------------
// Scoring
// ---------------------------------------------------------------------------

function scan(dir) {
  const started = Date.now();
  const res = run(process.execPath, [SCANNER, 'scan', '--json', '--no-cache'], dir, { allowFail: true });
  if (res.status !== 0 && !res.stdout.trim().startsWith('{')) {
    throw new Error(`scan failed in ${dir} (exit ${res.status}): ${res.stderr}`);
  }
  return { report: JSON.parse(res.stdout), ms: Date.now() - started };
}

function findingsOf(report) {
  const out = [];
  for (const f of report.fileCandidates ?? []) out.push({ kind: 'file', file: f.file, name: null, confidence: f.confidence });
  for (const e of report.exportCandidates ?? []) out.push({ kind: 'export', file: e.file, name: e.name, confidence: e.confidence });
  for (const l of report.lintFindings ?? []) {
    const name = /'([^']+)'/.exec(l.message ?? '')?.[1] ?? l.name ?? null;
    out.push({ kind: 'lint', file: l.file, name, confidence: l.confidence, line: l.line });
  }
  return out;
}

// A label matches by file (file candidates), by symbol name (exports, unused imports/locals),
// or by line for nameless lint findings such as unreachable code after `return`.
const matches = (label, finding) => {
  if (label.file !== finding.file) return false;
  if (label.name && label.name === finding.name) return true;
  if (label.line && finding.kind === 'lint' && !finding.name && label.line === finding.line) return true;
  return !label.name && !label.line && finding.kind === 'file';
};

function score(entry, mode, report, injected) {
  const findings = findingsOf(report);
  const dead = [...entry.dead, ...(injected?.dead ?? [])];
  const live = [...entry.live, ...(injected?.live ?? [])];

  const falseHigh = [];
  for (const f of findings.filter((x) => x.confidence === 'HIGH')) {
    const liveHit = live.find((l) => matches(l, f));
    const deadHit = dead.find((d) => matches(d, f));
    if (liveHit) falseHigh.push({ ...f, reason: `labeled live: ${liveHit.why ?? 'live'}` });
    else if (!deadHit) falseHigh.push({ ...f, reason: 'unlabeled HIGH (audit it, then add a dead/live label)' });
  }

  const detectedDead = dead.filter((d) => findings.some((f) => matches(d, f)));
  const highDead = dead.filter((d) => findings.some((f) => f.confidence === 'HIGH' && matches(d, f)));
  const missedExpectHigh = dead.filter((d) => d.expectHigh && !highDead.includes(d));
  const liveFlagged = live.filter((l) => findings.some((f) => matches(l, f)));
  const byConfidence = { HIGH: 0, MEDIUM: 0, LOW: 0, UNKNOWN: 0 };
  for (const f of findings) byConfidence[f.confidence] = (byConfidence[f.confidence] ?? 0) + 1;

  return {
    id: entry.id,
    mode,
    commit: entry.commit ?? 'bundled',
    scanStatus: report.scanStatus,
    findings: findings.length,
    byConfidence,
    deadLabels: dead.length,
    deadDetected: detectedDead.length,
    deadDetectedHigh: highDead.length,
    liveLabels: live.length,
    liveHigh: falseHigh.filter((f) => f.reason.startsWith('labeled live')).length,
    liveFlaggedBelowHigh: liveFlagged.length,
    falseHigh,
    missed: dead.filter((d) => !detectedDead.includes(d)).map((d) => (d.name ? `${d.file}#${d.name}` : d.file)),
    missedExpectHigh: missedExpectHigh.map((d) => d.file)
  };
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function pct(n, d) {
  return d === 0 ? 'n/a' : `${Math.round((n / d) * 1000) / 10}%`;
}

function toMarkdown(results, meta) {
  const lines = [
    `# provedead accuracy benchmark`,
    '',
    `- provedead: \`${meta.version}\` · node \`${meta.node}\` · ${meta.platform}`,
    `- Safety gate (HIGH ⊆ verified dead, no live label HIGH): **${meta.safetyPass ? 'PASS' : 'FAIL'}**`,
    `- Recall gate (vs. baseline.json): **${meta.recallPass ? 'PASS' : 'FAIL'}**`,
    '',
    '| Corpus | Mode | Pinned commit | False HIGH | Dead found (any) | Dead found at HIGH | Live traps kept from HIGH | Findings H/M/L/U | Scan |',
    '| :--- | :--- | :--- | :---: | :---: | :---: | :---: | :---: | ---: |'
  ];
  for (const r of results) {
    if (r.skipped) {
      lines.push(`| ${r.id} | ${r.mode} | — | — | — | — | — | — | skipped: ${r.skipped} |`);
      continue;
    }
    const c = r.byConfidence;
    lines.push(
      `| ${r.id} | ${r.mode} | \`${r.commit.slice(0, 7)}\` | **${r.falseHigh.length}** | ${r.deadDetected}/${r.deadLabels} (${pct(r.deadDetected, r.deadLabels)}) | ${r.deadDetectedHigh}/${r.deadLabels} | ${r.liveLabels - r.liveHigh}/${r.liveLabels} | ${c.HIGH}/${c.MEDIUM}/${c.LOW}/${c.UNKNOWN} | ${(r.ms / 1000).toFixed(1)}s |`
    );
  }
  const problems = results.filter((r) => !r.skipped && (r.falseHigh.length || r.recallRegression));
  if (problems.length) {
    lines.push('', '## Problems', '');
    for (const r of problems) {
      for (const f of r.falseHigh) lines.push(`- **${r.id}/${r.mode}** false HIGH: \`${f.file}${f.name ? `#${f.name}` : ''}\` — ${f.reason}`);
      if (r.recallRegression) lines.push(`- **${r.id}/${r.mode}** recall regression: ${r.recallRegression}`);
    }
  }
  lines.push(
    '',
    'Dead/live labels include synthetic targets injected into each real repository (`provedead-bench-inject/`): a plain orphan, an isolated dead cycle, and live cycles reachable only through `cd dir && node file`, JSON config dispatch, a `plugins/` path, or `new Worker(new URL(...))`.',
    ''
  );
  return lines.join('\n');
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const corpus = JSON.parse(readFileSync(CORPUS_PATH, 'utf8'));
  const baseline = existsSync(BASELINE_PATH) ? JSON.parse(readFileSync(BASELINE_PATH, 'utf8')) : {};
  const version = run(process.execPath, [SCANNER, '--version'], ROOT).stdout.trim();
  const results = [];

  for (const entry of corpus.corpora) {
    if (args.only && !args.only.has(entry.id)) continue;
    for (const mode of entry.modes) {
      const key = `${entry.id}/${mode}`;
      if (entry.kind === 'git' && args.offline) {
        results.push({ id: entry.id, mode, skipped: '--offline' });
        continue;
      }
      if (mode === 'knip' && !knipAvailable(entry)) {
        results.push({ id: entry.id, mode, skipped: `run \`npm ci --prefix ${entry.path}\`` });
        continue;
      }
      process.stderr.write(`▶ ${key} ... `);
      let dir;
      let tempDir = null;
      try {
        if (entry.kind === 'git') dir = prepareGitCorpus(entry, args.cacheDir);
        else dir = tempDir = prepareLocalCorpus(entry, mode);
        const injected = entry.inject ? injectTargets(dir) : null;
        const { report, ms } = scan(dir);
        if (mode === 'knip' && report.analyzers?.knip?.available !== true) {
          throw new Error('knip mode requested but the scanner did not use knip');
        }
        const r = { ...score(entry, mode, report, injected), ms };
        const base = baseline[key];
        if (base) {
          const drops = [];
          if (r.deadDetected < base.deadDetected) drops.push(`dead found ${r.deadDetected} < baseline ${base.deadDetected}`);
          if (r.deadDetectedHigh < base.deadDetectedHigh) drops.push(`dead found at HIGH ${r.deadDetectedHigh} < baseline ${base.deadDetectedHigh}`);
          if (drops.length) r.recallRegression = `${drops.join('; ')} (missed: ${r.missed.join(', ') || 'none'})`;
        }
        results.push(r);
        process.stderr.write(`falseHIGH=${r.falseHigh.length} dead=${r.deadDetected}/${r.deadLabels} (${(ms / 1000).toFixed(1)}s)\n`);
        if (entry.kind === 'git') resetTo(dir, entry.commit);
      } finally {
        if (tempDir) rmSync(tempDir, { recursive: true, force: true });
      }
    }
  }

  const ran = results.filter((r) => !r.skipped);
  const safetyPass = ran.every((r) => r.falseHigh.length === 0);
  const recallPass = ran.every((r) => !r.recallRegression);
  const meta = { version, node: process.version, platform: `${process.platform}-${process.arch}`, safetyPass, recallPass };
  const totals = {
    falseHigh: ran.reduce((s, r) => s + r.falseHigh.length, 0),
    deadLabels: ran.reduce((s, r) => s + r.deadLabels, 0),
    deadDetected: ran.reduce((s, r) => s + r.deadDetected, 0),
    liveLabels: ran.reduce((s, r) => s + r.liveLabels, 0),
    liveHigh: ran.reduce((s, r) => s + r.liveHigh, 0)
  };

  const md = toMarkdown(results, meta);
  process.stdout.write(`\n${md}\n`);
  if (args.markdown) writeFileSync(args.markdown, md);
  if (args.json) {
    // Strip timing so committed results stay diff-stable across runs.
    const stable = results.map(({ ms, ...rest }) => rest);
    writeFileSync(args.json, JSON.stringify({ ...meta, totals, results: stable }, null, 2) + '\n');
  }
  if (args.updateBaseline) {
    const next = { ...baseline };
    for (const r of ran) next[`${r.id}/${r.mode}`] = { deadDetected: r.deadDetected, deadDetectedHigh: r.deadDetectedHigh };
    writeFileSync(BASELINE_PATH, JSON.stringify(next, null, 2) + '\n');
    process.stderr.write(`Updated ${BASELINE_PATH}\n`);
  }

  if (!safetyPass) process.stderr.write('\n✖ SAFETY GATE FAILED: a HIGH (auto-cut eligible) finding is not a verified dead target.\n');
  if (!recallPass) process.stderr.write('\n✖ RECALL GATE FAILED: fewer verified dead targets found than baseline.json.\n');
  process.exitCode = safetyPass && recallPass ? 0 : 1;
}

try {
  main();
} catch (err) {
  process.stderr.write(`\n${err.stack || err.message}\n`);
  process.exitCode = 2;
}
