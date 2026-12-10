#!/usr/bin/env node
/**
 * provedead v0.2.0 — Deterministic git & verification harness for safe dead-code cuts.
 * Zero external dependencies (Node.js >= 20 ESM).
 */

import { execFileSync, spawnSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const VERSION = '0.2.0';
const __dirname = dirname(fileURLToPath(import.meta.url));

const PROTECTED_PATTERNS = [
  // Harness config itself
  /(^|\/)\.provedead\.json$/i,
  // Tests & snapshots (JS/TS, Python, Go, Rust)
  /(^|\/)(tests?|__tests__|__snapshots__)\//i,
  /\.(test|spec)\.[^/]+$/i,
  /\.snap$/i,
  /(^|\/)test_[^/]+\.py$/i,
  /(^|\/)[^/]+_test\.py$/i,
  /(^|\/)conftest\.py$/i,
  /(^|\/)[^/]+_test\.go$/i,
  // Package manifests & lockfiles
  /(^|\/)package\.json$/i,
  /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?)$/i,
  /(^|\/)(pyproject\.toml|requirements[^/]*\.txt|poetry\.lock|uv\.lock)$/i,
  /(^|\/)(go\.mod|go\.sum|Cargo\.toml|Cargo\.lock)$/i,
  // Compiler, linter, test-runner, bundler & framework configs
  /(^|\/)tsconfig(\.[^/]+)?\.json$/i,
  /(^|\/)(\.eslintrc.*|eslint\.config\.[^/]+|biome\.jsonc?)$/i,
  /(^|\/)(vitest|jest|playwright|cypress)\.config\.[^/]+$/i,
  /(^|\/)(\.knip\.json|knip\.(json|jsonc|ts|js|mjs|cjs))$/i,
  /(^|\/)(next|vite|webpack|rollup|astro|nuxt)\.config\.[^/]+$/i,
  /(^|\/)(turbo\.json|pytest\.ini|mypy\.ini|\.?ruff\.toml)$/i,
  /(^|\/)scripts\/clean-dist\.[^/]+$/i,
  // CI, containers, secrets & database migrations
  /(^|\/)\.github\/workflows\//i,
  /(^|\/)(Dockerfile(\.[^/]+)?|docker-compose[^/]*\.ya?ml|Makefile)$/i,
  /(^|\/)\.env(\.[^/]+)?$/i,
  /(^|\/)(migrations?|alembic)\//i,
  /(^|\/)prisma\/migrations\//i
];

const TRIVIAL_VERIFY_PATTERNS = [
  /^\s*true\s*$/i,
  /^\s*:\s*$/,
  /^\s*exit\s+0\s*$/i,
  /^\s*echo(\s+.*)?$/i
];

const HELP_TEXT = `provedead v${VERSION} — Deterministic git & verification harness for dead-code cuts

Usage:
  node provedead.mjs <command> [options]

Commands (no flags required when auto-detectable or configured via .provedead.json):
  scan        [--json]
              Read-only scan using locally installed analyzers (knip/eslint) + trap pre-screen,
              plus auto-detected verify & clean settings. Modifies zero files.

  init        [--verify "<cmd>"] [--clean "<dir>"] [--protect "<path>"] [--allow-detached]
              Verify clean tree & passing baseline, then create isolated provedead/cut-* branch.
              Reads .provedead.json or auto-detects verify/clean if flags are omitted.

  commit-cut  --reason "<evidence>" [--target "<label>"]
              Check HEAD integrity & protected paths, clean build dirs, run verify:
              - PASS (exit 0): commit atomically with evidence trailers.
              - Protected path touched (exit 2): hard-revert at repo root & record blocked.
              - Verify failed (exit 3): hard-revert at repo root & record reverted.

  skip        --target "<label>" --reason "<why live>"
              Record an analyzer false positive that was intentionally kept.

  status      Show current session state and any dirty working-tree files.

  receipt     [--json] [--close] [--no-history]
              Print receipt computed directly from git stats and session logs.
              --close clears session metadata and appends summary to ~/.provedead/history.jsonl.

  board       [--input "<file.jsonl>"] [--out "<file.html>"] [--no-open]
              Generate the local 0V Audit Bench UI (with PNG Export Card) from real history logs.

  abort       Revert uncommitted changes, return to base branch, delete cut branch, clear session.

Flags:
  -h, --help     Show this help message
  -v, --version  Show version`;

function fail(message, code = 1) {
  console.error(`[provedead] ERROR: ${message}`);
  process.exit(code);
}

function git(args, cwd) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  }).trim();
}

function gitOk(args, cwd) {
  const res = spawnSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  return res.status === 0;
}

function getRepoRoot(startDir = process.cwd()) {
  try {
    return git(['rev-parse', '--show-toplevel'], startDir);
  } catch {
    fail('Not inside a git repository.');
  }
}

function getSessionPath(repoRoot) {
  const relOrAbs = git(['rev-parse', '--git-path', 'provedead-session.json'], repoRoot);
  return resolve(repoRoot, relOrAbs);
}

function getHistoryPath() {
  if (process.env.PROVEDEAD_HISTORY_PATH) {
    return resolve(process.env.PROVEDEAD_HISTORY_PATH);
  }
  return resolve(homedir(), '.provedead', 'history.jsonl');
}

function loadSession(repoRoot) {
  const sessionPath = getSessionPath(repoRoot);
  if (!existsSync(sessionPath)) {
    fail('No active provedead session. Run `init` first.');
  }
  return JSON.parse(readFileSync(sessionPath, 'utf8'));
}

function saveSession(repoRoot, session) {
  const sessionPath = getSessionPath(repoRoot);
  mkdirSync(dirname(sessionPath), { recursive: true });
  writeFileSync(sessionPath, JSON.stringify(session, null, 2));
}

function removeSession(repoRoot) {
  const sessionPath = getSessionPath(repoRoot);
  if (existsSync(sessionPath)) {
    rmSync(sessionPath, { force: true });
  }
}

function readJsonSafe(filePath) {
  if (!existsSync(filePath)) return null;
  try {
    // Strip basic JSONC comments if present (e.g. tsconfig.json)
    const raw = readFileSync(filePath, 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function loadProjectConfig(repoRoot) {
  const configPath = resolve(repoRoot, '.provedead.json');
  if (!existsSync(configPath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(configPath, 'utf8'));
    return {
      path: configPath,
      verify: typeof parsed.verify === 'string' ? parsed.verify.trim() : null,
      clean: Array.isArray(parsed.clean) ? parsed.clean.map(String) : parseListFlag(parsed.clean),
      protect: Array.isArray(parsed.protect) ? parsed.protect.map(String) : parseListFlag(parsed.protect)
    };
  } catch (err) {
    fail(`Invalid JSON in .provedead.json: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function detectProjectSettings(repoRoot) {
  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  let verify = null;
  const clean = [];
  let ecosystem = 'unknown';

  const pkg = readJsonSafe(resolve(repoRoot, 'package.json'));
  if (pkg) {
    ecosystem = 'js-ts';
    const scripts = pkg.scripts ?? {};
    const hasRealTest =
      typeof scripts.test === 'string' &&
      scripts.test.trim() &&
      !/no test specified/i.test(scripts.test);

    if (typeof scripts.verify === 'string' && scripts.verify.trim()) {
      verify = `${npmCmd} run verify`;
    } else if (scripts.build && hasRealTest) {
      verify = `${npmCmd} run build && ${npmCmd} test`;
    } else if (scripts.typecheck && hasRealTest) {
      verify = `${npmCmd} run typecheck && ${npmCmd} test`;
    } else if (hasRealTest) {
      verify = `${npmCmd} test`;
    } else if (scripts.build) {
      verify = `${npmCmd} run build`;
    } else if (scripts.typecheck) {
      verify = `${npmCmd} run typecheck`;
    }

    const tsconfig = readJsonSafe(resolve(repoRoot, 'tsconfig.json'));
    const outDir = tsconfig?.compilerOptions?.outDir;
    if (typeof outDir === 'string' && outDir.trim()) {
      const norm = outDir.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
      if (norm && norm !== '.' && !norm.startsWith('..')) {
        const tracked = git(['ls-files', '--', norm], repoRoot);
        if (tracked.length === 0) {
          clean.push(norm);
        }
      }
    }
  } else if (existsSync(resolve(repoRoot, 'go.mod'))) {
    ecosystem = 'go';
    verify = 'go test ./...';
  } else if (existsSync(resolve(repoRoot, 'Cargo.toml'))) {
    ecosystem = 'rust';
    verify = 'cargo test';
  } else if (
    existsSync(resolve(repoRoot, 'pyproject.toml')) ||
    existsSync(resolve(repoRoot, 'pytest.ini'))
  ) {
    ecosystem = 'python';
    verify = 'pytest';
  }

  return { ecosystem, verify, clean };
}

function resolveEffectiveSettings(repoRoot, flags) {
  const fileCfg = loadProjectConfig(repoRoot);
  const auto = detectProjectSettings(repoRoot);

  const flagVerify = typeof flags.verify === 'string' ? flags.verify.trim() : null;
  const flagClean = parseListFlag(flags.clean);
  const flagProtect = parseListFlag(flags.protect);

  const verify = flagVerify || fileCfg?.verify || auto.verify;
  const verifySource = flagVerify
    ? 'flag'
    : fileCfg?.verify
      ? '.provedead.json'
      : auto.verify
        ? 'auto-detected'
        : 'none';

  const cleanRaw =
    flagClean.length > 0
      ? flagClean
      : fileCfg?.clean?.length
        ? fileCfg.clean
        : auto.clean;

  const protect = Array.from(new Set([...(fileCfg?.protect ?? []), ...flagProtect]));

  return {
    ecosystem: auto.ecosystem,
    verify,
    verifySource,
    cleanRaw,
    protect,
    configFound: Boolean(fileCfg)
  };
}

function runShellCommand(command, cwd) {
  const started = Date.now();
  const res = spawnSync(command, {
    cwd,
    shell: true,
    encoding: 'utf8',
    timeout: 300_000
  });
  return {
    ok: res.status === 0,
    status: res.status ?? -1,
    durationMs: Date.now() - started,
    stdout: (res.stdout ?? '').trim(),
    stderr: (res.stderr ?? '').trim()
  };
}

function unquoteGitPath(p) {
  const trimmed = p.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
  }
  return trimmed;
}

function getWorkingTreeFiles(repoRoot) {
  const porcelain = execFileSync('git', ['status', '--porcelain=v1', '-uall'], {
    cwd: repoRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  }).replace(/(\r?\n)+$/, '');
  if (!porcelain) return [];
  const files = new Set();
  for (const line of porcelain.split(/\r?\n/)) {
    if (line.length < 4) continue;
    const rawPath = line.slice(3).trim();
    if (rawPath.includes(' -> ')) {
      const [fromPath, toPath] = rawPath.split(' -> ');
      files.add(unquoteGitPath(fromPath));
      files.add(unquoteGitPath(toPath));
    } else {
      files.add(unquoteGitPath(rawPath));
    }
  }
  return Array.from(files).sort();
}

function validateCleanDirs(repoRoot, rawDirs) {
  const normalized = [];
  for (const raw of rawDirs) {
    const cleaned = raw.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+|\/+$/g, '');
    if (!cleaned || cleaned === '.' || cleaned === '..' || cleaned === '.git' || cleaned.startsWith('.git/')) {
      fail(`Refusing unsafe --clean directory: "${raw}".`);
    }
    const abs = resolve(repoRoot, cleaned);
    const rel = relative(repoRoot, abs).replace(/\\/g, '/');
    if (!rel || rel.startsWith('..') || rel === '.git' || rel.startsWith('.git/')) {
      fail(`Refusing --clean path outside repository root: "${raw}".`);
    }
    const tracked = git(['ls-files', '--', rel], repoRoot);
    if (tracked.length > 0) {
      fail(
        `Refusing --clean "${rel}": directory contains git-tracked files (${tracked.split(/\r?\n/)[0]}). Only untracked build artifacts may be cleaned.`
      );
    }
    if (!normalized.includes(rel)) {
      normalized.push(rel);
    }
  }
  return normalized;
}

function cleanBuildDirs(repoRoot, cleanDirs) {
  for (const rel of cleanDirs) {
    const abs = resolve(repoRoot, rel);
    const checkRel = relative(repoRoot, abs).replace(/\\/g, '/');
    if (!checkRel || checkRel.startsWith('..') || checkRel === '.git' || checkRel.startsWith('.git/')) {
      fail(`Unsafe clean dir in session: "${rel}".`);
    }
    const tracked = git(['ls-files', '--', checkRel], repoRoot);
    if (tracked.length > 0) {
      fail(`Refusing to clean "${checkRel}": now contains git-tracked files.`);
    }
    if (existsSync(abs)) {
      rmSync(abs, { recursive: true, force: true });
    }
  }
}

function matchesExtraProtect(normalizedFile, extraProtects) {
  for (const raw of extraProtects) {
    const pat = raw.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
    if (!pat) continue;
    if (normalizedFile === pat || normalizedFile.startsWith(`${pat}/`) || normalizedFile.endsWith(`/${pat}`)) {
      return true;
    }
  }
  return false;
}

function findProtectedViolations(files, extraProtects = []) {
  return files.filter((file) => {
    const normalized = file.replace(/\\/g, '/');
    return (
      PROTECTED_PATTERNS.some((re) => re.test(normalized)) ||
      matchesExtraProtect(normalized, extraProtects)
    );
  });
}

function hardRevertTo(repoRoot, sha) {
  git(['reset', '--hard', sha], repoRoot);
  git(['clean', '-fd'], repoRoot);
}

function getNumstat(repoRoot, fromRef, toRef) {
  const args = toRef ? ['diff', '--numstat', fromRef, toRef] : ['diff', '--numstat', fromRef];
  const raw = git(args, repoRoot);
  let added = 0;
  let deleted = 0;
  let filesChanged = 0;
  for (const line of raw ? raw.split(/\r?\n/) : []) {
    if (!line) continue;
    filesChanged += 1;
    const [a, d] = line.split('\t');
    if (a !== '-' && d !== '-') {
      added += Number(a) || 0;
      deleted += Number(d) || 0;
    }
  }
  return { added, deleted, net: added - deleted, filesChanged };
}

function parseListFlag(value) {
  if (!value) return [];
  const items = Array.isArray(value) ? value : [value];
  return items
    .flatMap((v) => String(v).split(','))
    .map((s) => s.trim())
    .filter(Boolean);
}

function parseFlags(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '-h' || token === '--help') {
      flags.help = true;
    } else if (token === '-v' || token === '--version') {
      flags.version = true;
    } else if (token.startsWith('--')) {
      const key = token.slice(2);
      const next = argv[i + 1];
      const val = !next || next.startsWith('--') ? true : (i++, next);
      if (key in flags) {
        flags[key] = Array.isArray(flags[key]) ? [...flags[key], val] : [flags[key], val];
      } else {
        flags[key] = val;
      }
    }
  }
  return flags;
}

function makeTimestamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return (
    `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}-` +
    `${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`
  );
}

function undoCommandsFor(session) {
  const target = session.baseDetached ? session.baseSha : session.baseBranch;
  return [`git checkout ${target}`, `git branch -D ${session.cutBranch}`];
}

function appendHistoryEntry(repoRoot, session, totalLoc) {
  const historyPath = getHistoryPath();
  mkdirSync(dirname(historyPath), { recursive: true });
  const entry = {
    version: VERSION,
    finishedAt: new Date().toISOString(),
    startedAt: session.startedAt,
    project: basename(repoRoot),
    repoRoot,
    baseBranch: session.baseBranch ?? '(detached)',
    cutBranch: session.cutBranch,
    baseSha: session.baseSha,
    headSha: session.lastSha,
    verifyCmd: session.verifyCmd,
    loc: totalLoc,
    cutsCount: session.cuts.length,
    revertedCount: session.reverted.length,
    blockedCount: session.blocked.length,
    skippedCount: session.skipped.length,
    cuts: session.cuts.map((c) => ({
      sha: c.sha,
      target: c.target,
      reason: c.reason,
      loc: c.loc,
      verifyDurationMs: c.verifyDurationMs
    })),
    reverted: session.reverted.map((r) => ({ target: r.target, exitCode: r.exitCode })),
    blocked: session.blocked.map((b) => ({ target: b.target, violations: b.violations })),
    skipped: session.skipped.map((s) => ({ target: s.target, reason: s.reason })),
    undoCommands: undoCommandsFor(session)
  };
  appendFileSync(historyPath, `${JSON.stringify(entry)}\n`, 'utf8');
  return historyPath;
}

// --- Read-only `scan` helper (local binaries only, zero edits) ---

function collectTextFiles(dir, exts, out = []) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.git' || name === 'dist' || name === 'build' || name === '.next') {
      continue;
    }
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) {
      collectTextFiles(full, exts, out);
    } else if (exts.some((ext) => name.endsWith(ext))) {
      out.push(full);
    }
  }
  return out;
}

function findLocalBin(scanRoot, repoRoot, name) {
  const ext = process.platform === 'win32' ? '.cmd' : '';
  const localPath = resolve(scanRoot, 'node_modules', '.bin', `${name}${ext}`);
  if (existsSync(localPath)) return localPath;
  const rootPath = resolve(repoRoot, 'node_modules', '.bin', `${name}${ext}`);
  return existsSync(rootPath) ? rootPath : null;
}

function stripAnsi(str) {
  // eslint-disable-next-line no-control-regex
  return str.replace(/\x1b\[[0-9;]*m/g, '');
}

function detectTrapHints(scanRoot, filePath, srcRecords, pkgRaw, configJsonText) {
  const hints = [];
  const norm = filePath.replace(/\\/g, '/');
  const stem = basename(norm).replace(/\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/, '');
  const dir = dirname(norm);

  if (pkgRaw && new RegExp(`["'/]${stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\.[a-z]+)?["']`).test(pkgRaw)) {
    hints.push('Referenced in package.json (possible exports/bin/main/scripts entrypoint)');
  }
  if (configJsonText && new RegExp(`["']${stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["']`).test(configJsonText)) {
    hints.push('Filename stem appears in config/*.json (possible config-driven dispatch)');
  }
  if (/(^|\/)(page|layout|template|loading|error|global-error|not-found|route|default|middleware|proxy|instrumentation|sitemap|robots)\.[^/]+$/i.test(norm)) {
    hints.push('Matches framework file-convention entrypoint (Next.js/App Router)');
  }

  for (const rec of srcRecords) {
    if (rec.rel === norm) continue;
    // Match exact Worker URL targets
    const workerMatches = rec.content.matchAll(/new\s+Worker\s*\(\s*new\s+URL\s*\(\s*['"`]([^'"`]+)['"`]/g);
    for (const m of workerMatches) {
      if (m[1].includes(stem)) {
        hints.push(`Referenced via new Worker(new URL('${m[1]}')) in ${rec.rel}`);
      }
    }
    // Match dynamic template import() scoped to the caller's directory or path prefix
    const dynMatches = rec.content.matchAll(/import\s*\(\s*`([^`]*\$\{[^}]+\}[^`]*)`\s*\)/g);
    for (const m of dynMatches) {
      const tpl = m[1];
      const callerDir = dirname(rec.rel);
      const targetDir = tpl.startsWith('./')
        ? callerDir
        : resolve(scanRoot, callerDir, dirname(tpl.replace(/\$\{[^}]+\}/g, 'x')));
      const normTargetDir = targetDir.startsWith(scanRoot)
        ? relative(scanRoot, targetDir).replace(/\\/g, '/')
        : targetDir.replace(/\\/g, '/');
      if (normTargetDir === dir || tpl.includes(`/${basename(dir)}/`)) {
        hints.push(`Dynamic template import(\`${tpl}\`) in ${rec.rel} targets ${dir}/`);
      }
    }
    if (/import\.meta\.glob|require\.context/.test(rec.content)) {
      hints.push(`Caller ${rec.rel} uses import.meta.glob or require.context`);
    }
  }
  return Array.from(new Set(hints));
}

function cmdScan(flags) {
  const repoRoot = getRepoRoot();
  const cwd = process.cwd();
  const scanRoot =
    existsSync(resolve(cwd, 'package.json')) ||
    existsSync(resolve(cwd, 'pyproject.toml')) ||
    existsSync(resolve(cwd, 'go.mod')) ||
    existsSync(resolve(cwd, 'Cargo.toml'))
      ? cwd
      : repoRoot;
  const settings = resolveEffectiveSettings(scanRoot, flags);

  const pkgPath = resolve(scanRoot, 'package.json');
  const pkgRaw = existsSync(pkgPath) ? readFileSync(pkgPath, 'utf8') : '';
  const configFiles = collectTextFiles(resolve(scanRoot, 'config'), ['.json', '.yaml', '.yml']);
  const configText = configFiles.map((f) => readFileSync(f, 'utf8')).join('\n');
  const srcFiles = collectTextFiles(resolve(scanRoot, 'src'), ['.ts', '.tsx', '.mts', '.js', '.jsx', '.mjs']);
  const srcRecords = srcFiles.map((f) => ({
    abs: f,
    rel: relative(scanRoot, f).replace(/\\/g, '/'),
    content: readFileSync(f, 'utf8')
  }));
  const corpusText = srcRecords.map((r) => r.content).join('\n');

  const analyzers = { knip: null, eslint: null };
  const fileCandidates = [];
  const exportCandidates = [];
  const lintFindings = [];

  const knipBin = findLocalBin(scanRoot, repoRoot, 'knip');
  if (knipBin) {
    const res = runShellCommand(`"${knipBin}" --reporter json`, scanRoot);
    analyzers.knip = { available: true, exitCode: res.status };
    try {
      const parsed = JSON.parse(stripAnsi(res.stdout || '{}'));
      for (const f of parsed.files ?? []) {
        const hints = detectTrapHints(scanRoot, f, srcRecords, pkgRaw, configText);
        fileCandidates.push({
          file: f,
          classification: hints.length > 0 ? 'likely-trap' : 'candidate-dead',
          hints
        });
      }
      for (const issue of parsed.issues ?? []) {
        for (const exp of issue.exports ?? []) {
          const dynamicLookup = new RegExp(`\\[[^\\]]*\\$\\{|\\[[^\\]]*\\+`).test(corpusText);
          exportCandidates.push({
            file: issue.file,
            name: exp.name,
            line: exp.line,
            kind: 'export',
            classification: dynamicLookup ? 'verify-dynamic-lookup' : 'candidate-dead',
            hints: dynamicLookup ? ['Repo contains computed bracket property lookups'] : []
          });
        }
      }
    } catch {
      analyzers.knip.parseError = true;
    }
  } else {
    analyzers.knip = { available: false };
  }

  const eslintBin = findLocalBin(scanRoot, repoRoot, 'eslint');
  if (eslintBin && existsSync(resolve(scanRoot, 'src'))) {
    const res = runShellCommand(`"${eslintBin}" src --format json`, scanRoot);
    analyzers.eslint = { available: true, exitCode: res.status };
    try {
      const parsed = JSON.parse(res.stdout || '[]');
      for (const fileRes of parsed) {
        const rel = relative(scanRoot, fileRes.filePath).replace(/\\/g, '/');
        for (const msg of fileRes.messages ?? []) {
          if (
            msg.ruleId === '@typescript-eslint/no-unused-vars' ||
            msg.ruleId === 'no-unused-vars' ||
            msg.ruleId === 'no-unreachable'
          ) {
            const srcLine = (readFileSync(fileRes.filePath, 'utf8').split(/\r?\n/)[msg.line - 1] ?? '').trim();
            const hints = [];
            if (/\bawait\b|\w+\s*\(/.test(srcLine) && msg.ruleId !== 'no-unreachable') {
              hints.push('Assigned from function/await call — check for side effects before deleting statement');
            }
            if (/error|middleware|handler/i.test(rel) && /defined but never used/i.test(msg.message)) {
              hints.push('Check function arity (e.g. 4-arg Express error handler) — prefix with _ instead of removing');
            }
            lintFindings.push({
              file: rel,
              line: msg.line,
              rule: msg.ruleId,
              message: msg.message,
              source: srcLine,
              hints
            });
          }
        }
      }
    } catch {
      analyzers.eslint.parseError = true;
    }
  } else {
    analyzers.eslint = { available: false };
  }

  const report = {
    version: VERSION,
    repoRoot,
    scanRoot,
    ecosystem: settings.ecosystem,
    detected: {
      verify: settings.verify,
      verifySource: settings.verifySource,
      cleanDirs: settings.cleanRaw,
      extraProtects: settings.protect,
      configFound: settings.configFound
    },
    analyzers,
    summary: {
      candidateDeadFiles: fileCandidates.filter((c) => c.classification === 'candidate-dead').length,
      likelyTrapFiles: fileCandidates.filter((c) => c.classification === 'likely-trap').length,
      exportCandidates: exportCandidates.length,
      lintFindings: lintFindings.length
    },
    fileCandidates,
    exportCandidates,
    lintFindings
  };

  if (flags.json) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  const lines = [
    `PROVEDEAD SCAN (read-only) — ${basename(scanRoot)}`,
    '────────────────────────────────────────────────────────────',
    `Verify:    ${settings.verify ?? '(none detected — pass --verify)'} [${settings.verifySource}]`,
    `Clean:     ${settings.cleanRaw.length ? settings.cleanRaw.join(', ') : '(none)'}`,
    `Analyzers: knip=${analyzers.knip.available ? 'local' : 'not installed'}, eslint=${analyzers.eslint.available ? 'local' : 'not installed'}`,
    `Summary:   ${report.summary.candidateDeadFiles} candidate dead file(s), ${report.summary.likelyTrapFiles} likely trap file(s), ${report.summary.exportCandidates} export(s), ${report.summary.lintFindings} lint finding(s)`
  ];

  if (fileCandidates.length) {
    lines.push('', 'File Candidates:');
    for (const c of fileCandidates) {
      const tag = c.classification === 'likely-trap' ? '[TRAP?]' : '[DEAD?]';
      const detail = c.hints.length ? ` — ${c.hints.join('; ')}` : '';
      lines.push(`  ${tag} ${c.file}${detail}`);
    }
  }
  if (exportCandidates.length) {
    lines.push('', 'Export Candidates:');
    for (const e of exportCandidates) {
      const detail = e.hints.length ? ` — ${e.hints.join('; ')}` : '';
      lines.push(`  - ${e.file}:${e.line} ${e.name}${detail}`);
    }
  }
  if (lintFindings.length) {
    lines.push('', 'Lint Findings (unused/unreachable):');
    for (const l of lintFindings) {
      const detail = l.hints.length ? ` — HINT: ${l.hints.join('; ')}` : '';
      lines.push(`  - ${l.file}:${l.line} [${l.rule}] ${l.message}${detail}`);
    }
  }
  lines.push('', 'Next: run `node provedead.mjs init` to start an isolated cleanup branch.');
  console.log(lines.join('\n'));
}

function cmdInit(flags) {
  const repoRoot = getRepoRoot();
  const sessionPath = getSessionPath(repoRoot);
  if (existsSync(sessionPath)) {
    fail('A provedead session is already active. Run `receipt --close` or `abort` first.');
  }

  const settings = resolveEffectiveSettings(repoRoot, flags);
  const verifyCmd = settings.verify;
  if (!verifyCmd || typeof verifyCmd !== 'string' || !verifyCmd.trim()) {
    fail(
      'Could not auto-detect a verification command. Add `.provedead.json` or pass `--verify "<cmd>"`.'
    );
  }
  if (TRIVIAL_VERIFY_PATTERNS.some((re) => re.test(verifyCmd))) {
    fail(`Refusing trivial verification command: "${verifyCmd}". Provide a real build/test command.`);
  }

  const dirty = getWorkingTreeFiles(repoRoot);
  if (dirty.length > 0) {
    fail(
      `Working tree is dirty (${dirty.length} path(s): ${dirty.slice(0, 5).join(', ')}). Commit or stash changes before running provedead.`
    );
  }

  const cleanDirs = validateCleanDirs(repoRoot, settings.cleanRaw);
  const extraProtects = settings.protect;

  const baseBranchRaw = git(['rev-parse', '--abbrev-ref', 'HEAD'], repoRoot);
  const baseDetached = baseBranchRaw === 'HEAD';
  if (baseDetached && !flags['allow-detached']) {
    fail('HEAD is detached. Checkout a branch first or pass --allow-detached.');
  }
  const baseSha = git(['rev-parse', 'HEAD'], repoRoot);
  const cutBranch = `provedead/cut-${makeTimestamp()}`;

  git(['checkout', '-b', cutBranch], repoRoot);

  cleanBuildDirs(repoRoot, cleanDirs);
  const baseline = runShellCommand(verifyCmd, repoRoot);
  if (!baseline.ok) {
    hardRevertTo(repoRoot, baseSha);
    git(['checkout', baseDetached ? baseSha : baseBranchRaw], repoRoot);
    git(['branch', '-D', cutBranch], repoRoot);
    fail(
      `Baseline verification failed (exit ${baseline.status}). Refusing to cut an already-broken repository.\n${baseline.stderr || baseline.stdout}`
    );
  }

  const postBaselineDirty = getWorkingTreeFiles(repoRoot);
  if (postBaselineDirty.length > 0) {
    hardRevertTo(repoRoot, baseSha);
    git(['checkout', baseDetached ? baseSha : baseBranchRaw], repoRoot);
    git(['branch', '-D', cutBranch], repoRoot);
    fail(
      `Baseline verification dirtied the working tree (${postBaselineDirty.join(', ')}). Fix build/gitignore before cutting.`
    );
  }

  const session = {
    version: VERSION,
    repoRoot,
    baseBranch: baseDetached ? null : baseBranchRaw,
    baseDetached,
    baseSha,
    cutBranch,
    lastSha: baseSha,
    verifyCmd,
    verifySource: settings.verifySource,
    cleanDirs,
    extraProtects,
    startedAt: new Date().toISOString(),
    baselineDurationMs: baseline.durationMs,
    cuts: [],
    reverted: [],
    blocked: [],
    skipped: []
  };

  saveSession(repoRoot, session);
  console.log(
    JSON.stringify(
      {
        status: 'initialized',
        version: VERSION,
        repoRoot,
        baseBranch: session.baseBranch ?? '(detached)',
        baseSha,
        cutBranch,
        verifyCmd,
        verifySource: settings.verifySource,
        cleanDirs,
        extraProtects,
        baselinePassed: true,
        baselineDurationMs: baseline.durationMs
      },
      null,
      2
    )
  );
}

function assertSessionIntegrity(repoRoot, session) {
  const currentBranch = git(['rev-parse', '--abbrev-ref', 'HEAD'], repoRoot);
  if (currentBranch !== session.cutBranch) {
    fail(
      `Expected branch "${session.cutBranch}", found "${currentBranch}". Do not switch branches during a provedead session.`
    );
  }
  const currentHead = git(['rev-parse', 'HEAD'], repoRoot);
  if (currentHead !== session.lastSha) {
    fail(
      `Rogue commit detected: HEAD is ${currentHead}, expected ${session.lastSha}. Only provedead may commit on ${session.cutBranch}.`
    );
  }
}

function cmdCommitCut(flags) {
  const repoRoot = getRepoRoot();
  const session = loadSession(repoRoot);
  assertSessionIntegrity(repoRoot, session);

  const reason = typeof flags.reason === 'string' ? flags.reason.trim() : '';
  if (!reason) {
    fail('Missing required --reason "<evidence for why this code is dead>".');
  }
  const target = typeof flags.target === 'string' ? flags.target.trim() : '';

  const changedFiles = getWorkingTreeFiles(repoRoot);
  if (changedFiles.length === 0) {
    fail('No working-tree changes detected to verify or commit.');
  }

  const violations = findProtectedViolations(changedFiles, session.extraProtects ?? []);
  if (violations.length > 0) {
    hardRevertTo(repoRoot, session.lastSha);
    session.blocked.push({
      at: new Date().toISOString(),
      target: target || changedFiles.join(', '),
      reason,
      violations
    });
    saveSession(repoRoot, session);
    console.log(
      JSON.stringify(
        {
          status: 'blocked',
          revertedTo: session.lastSha,
          violations,
          message: 'Protected path touched. All staged, unstaged, and untracked changes reverted.'
        },
        null,
        2
      )
    );
    process.exit(2);
  }

  cleanBuildDirs(repoRoot, session.cleanDirs ?? []);
  const verify = runShellCommand(session.verifyCmd, repoRoot);
  if (!verify.ok) {
    hardRevertTo(repoRoot, session.lastSha);
    const entry = {
      at: new Date().toISOString(),
      target: target || changedFiles.join(', '),
      reason,
      files: changedFiles,
      exitCode: verify.status,
      errorSnippet: (verify.stderr || verify.stdout).slice(0, 500)
    };
    session.reverted.push(entry);
    saveSession(repoRoot, session);
    console.log(
      JSON.stringify(
        {
          status: 'reverted',
          revertedTo: session.lastSha,
          exitCode: verify.status,
          files: changedFiles,
          errorSnippet: entry.errorSnippet
        },
        null,
        2
      )
    );
    process.exit(3);
  }

  const postVerifyFiles = getWorkingTreeFiles(repoRoot);
  const postViolations = findProtectedViolations(postVerifyFiles, session.extraProtects ?? []);
  if (postViolations.length > 0) {
    hardRevertTo(repoRoot, session.lastSha);
    session.blocked.push({
      at: new Date().toISOString(),
      target: target || postVerifyFiles.join(', '),
      reason,
      violations: postViolations
    });
    saveSession(repoRoot, session);
    fail(`Protected paths modified during verify (${postViolations.join(', ')}). Reverted.`, 2);
  }

  git(['add', '-A'], repoRoot);
  const summaryTarget = target || postVerifyFiles[0];
  const commitMsg = `provedead: cut ${summaryTarget}\n\nProvedead-Reason: ${reason}\nProvedead-Verify: ${session.verifyCmd} (PASS, ${verify.durationMs}ms)`;
  git(['commit', '-m', commitMsg], repoRoot);

  const newSha = git(['rev-parse', 'HEAD'], repoRoot);
  const numstat = getNumstat(repoRoot, session.lastSha, newSha);
  session.lastSha = newSha;
  session.cuts.push({
    at: new Date().toISOString(),
    sha: newSha,
    target: summaryTarget,
    reason,
    files: postVerifyFiles,
    loc: numstat,
    verifyDurationMs: verify.durationMs
  });
  saveSession(repoRoot, session);

  console.log(
    JSON.stringify(
      {
        status: 'committed',
        sha: newSha,
        target: summaryTarget,
        files: postVerifyFiles,
        loc: numstat,
        verifyDurationMs: verify.durationMs
      },
      null,
      2
    )
  );
}

function cmdSkip(flags) {
  const repoRoot = getRepoRoot();
  const session = loadSession(repoRoot);
  const target = typeof flags.target === 'string' ? flags.target.trim() : '';
  const reason = typeof flags.reason === 'string' ? flags.reason.trim() : '';
  if (!target || !reason) {
    fail('Usage: skip --target "<file or symbol>" --reason "<why kept/skipped>"');
  }
  session.skipped.push({ at: new Date().toISOString(), target, reason });
  saveSession(repoRoot, session);
  console.log(JSON.stringify({ status: 'skipped-recorded', target, reason }));
}

function cmdStatus() {
  const repoRoot = getRepoRoot();
  const session = loadSession(repoRoot);
  const dirty = getWorkingTreeFiles(repoRoot);
  console.log(
    JSON.stringify(
      {
        version: session.version ?? VERSION,
        cutBranch: session.cutBranch,
        baseBranch: session.baseBranch ?? '(detached)',
        baseSha: session.baseSha,
        lastSha: session.lastSha,
        verifyCmd: session.verifyCmd,
        cleanDirs: session.cleanDirs ?? [],
        extraProtects: session.extraProtects ?? [],
        cuts: session.cuts.length,
        reverted: session.reverted.length,
        blocked: session.blocked.length,
        skipped: session.skipped.length,
        dirtyFiles: dirty
      },
      null,
      2
    )
  );
}

function cmdReceipt(flags) {
  const repoRoot = getRepoRoot();
  const session = loadSession(repoRoot);
  assertSessionIntegrity(repoRoot, session);

  const dirty = getWorkingTreeFiles(repoRoot);
  if (dirty.length > 0) {
    fail(
      `Uncommitted changes remain (${dirty.join(', ')}). Run commit-cut or abort before printing receipt.`
    );
  }

  const totalLoc = getNumstat(repoRoot, session.baseSha, session.lastSha);
  const undoCommands = undoCommandsFor(session);
  let historyPath = null;
  if (flags.close && !flags['no-history']) {
    historyPath = appendHistoryEntry(repoRoot, session, totalLoc);
  }

  if (flags.json) {
    console.log(
      JSON.stringify(
        {
          version: VERSION,
          cutBranch: session.cutBranch,
          baseBranch: session.baseBranch ?? '(detached)',
          baseSha: session.baseSha,
          headSha: session.lastSha,
          verifyCmd: session.verifyCmd,
          cleanDirs: session.cleanDirs ?? [],
          totalLoc,
          cuts: session.cuts,
          reverted: session.reverted,
          blocked: session.blocked,
          skipped: session.skipped,
          undoCommands,
          undoCmd: undoCommands.join(' && '),
          historyPath
        },
        null,
        2
      )
    );
    if (flags.close) {
      removeSession(repoRoot);
    }
    return;
  }

  const lines = [
    `PROVEDEAD RECEIPT (branch: ${session.cutBranch})`,
    '────────────────────────────────────────────────────────────',
    `Base:      ${session.baseBranch ?? '(detached)'} @ ${session.baseSha.slice(0, 8)}`,
    `Head:      ${session.cutBranch} @ ${session.lastSha.slice(0, 8)} (${session.cuts.length} atomic commit(s))`,
    `Diff:      +${totalLoc.added} / -${totalLoc.deleted} lines (net ${totalLoc.net}) across ${totalLoc.filesChanged} file(s)`,
    `Verify:    ${session.verifyCmd} (PASS on every committed cut)`,
    ...(session.cleanDirs?.length ? [`Cleaned:   ${session.cleanDirs.join(', ')} before every verify`] : []),
    `Reverted:  ${session.reverted.length} cut(s) failed verification`,
    `Blocked:   ${session.blocked.length} cut(s) touched protected paths`,
    `Skipped:   ${session.skipped.length} candidate(s) kept intentionally`
  ];

  if (session.cuts.length > 0) {
    lines.push('', 'Committed Cuts:');
    for (const c of session.cuts) {
      lines.push(`  - [${c.sha.slice(0, 7)}] ${c.target} (+${c.loc.added}/-${c.loc.deleted}) — ${c.reason}`);
    }
  }
  if (session.reverted.length > 0) {
    lines.push('', 'Auto-Reverted:');
    for (const r of session.reverted) {
      lines.push(`  - ${r.target} (exit ${r.exitCode})`);
    }
  }
  if (session.blocked.length > 0) {
    lines.push('', 'Blocked (Protected Paths):');
    for (const b of session.blocked) {
      lines.push(`  - ${b.target} -> [${b.violations.join(', ')}]`);
    }
  }
  if (session.skipped.length > 0) {
    lines.push('', 'Skipped / Kept:');
    for (const s of session.skipped) {
      lines.push(`  - ${s.target} — ${s.reason}`);
    }
  }

  lines.push('', 'Undo all:', `  ${undoCommands[0]}`, `  ${undoCommands[1]}`);
  if (historyPath) {
    lines.push('', `Logged to: ${historyPath} (run \`node provedead.mjs board\` to view dashboard)`);
  }
  console.log(lines.join('\n'));
  if (flags.close) {
    removeSession(repoRoot);
  }
}

function cmdBoard(restArgs) {
  const boardScript = resolve(__dirname, 'board.mjs');
  if (!existsSync(boardScript)) {
    fail(`Missing board generator script at ${boardScript}`);
  }
  const res = spawnSync(process.execPath, [boardScript, ...restArgs], {
    stdio: 'inherit'
  });
  process.exit(res.status ?? 0);
}

function cmdAbort() {
  const repoRoot = getRepoRoot();
  const session = loadSession(repoRoot);
  const currentBranch = git(['rev-parse', '--abbrev-ref', 'HEAD'], repoRoot);
  const baseTarget = session.baseDetached ? session.baseSha : session.baseBranch;
  const warnings = [];

  if (currentBranch === session.cutBranch) {
    hardRevertTo(repoRoot, session.lastSha);
    git(['checkout', baseTarget], repoRoot);
  } else {
    warnings.push(
      `Session was stale (current branch "${currentBranch}", expected "${session.cutBranch}"). Did not discard uncommitted edits on "${currentBranch}".`
    );
  }

  let deletedBranch = null;
  if (gitOk(['show-ref', '--verify', '--quiet', `refs/heads/${session.cutBranch}`], repoRoot)) {
    if (git(['rev-parse', '--abbrev-ref', 'HEAD'], repoRoot) !== session.cutBranch) {
      git(['branch', '-D', session.cutBranch], repoRoot);
      deletedBranch = session.cutBranch;
    }
  } else {
    warnings.push(`Branch "${session.cutBranch}" was already deleted.`);
  }

  removeSession(repoRoot);
  console.log(
    JSON.stringify(
      {
        status: 'aborted',
        restored: currentBranch === session.cutBranch ? baseTarget : currentBranch,
        deletedBranch,
        warnings
      },
      null,
      2
    )
  );
}

const argv = process.argv.slice(2);
const first = argv[0];
if (!first || first === '-h' || first === '--help' || first === 'help') {
  console.log(HELP_TEXT);
  process.exit(0);
}
if (first === '-v' || first === '--version' || first === 'version') {
  console.log(`provedead ${VERSION}`);
  process.exit(0);
}

const [cmd, ...rest] = argv;
if (cmd === 'board') {
  cmdBoard(rest);
}

const flags = parseFlags(rest);
if (flags.help) {
  console.log(HELP_TEXT);
  process.exit(0);
}
if (flags.version) {
  console.log(`provedead ${VERSION}`);
  process.exit(0);
}

switch (cmd) {
  case 'scan':
    cmdScan(flags);
    break;
  case 'init':
    cmdInit(flags);
    break;
  case 'commit-cut':
    cmdCommitCut(flags);
    break;
  case 'skip':
    cmdSkip(flags);
    break;
  case 'status':
    cmdStatus();
    break;
  case 'receipt':
    cmdReceipt(flags);
    break;
  case 'abort':
    cmdAbort();
    break;
  default:
    console.error(`[provedead] Unknown command: "${cmd}". Run with --help for usage.`);
    process.exit(2);
}
