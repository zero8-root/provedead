#!/usr/bin/env node
/**
 * provedead v0.1.0 — Deterministic git & verification harness for safe dead-code cuts.
 * Zero external dependencies (Node.js >= 20 ESM).
 */

import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';

const VERSION = '0.1.0';

const PROTECTED_PATTERNS = [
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

Commands:
  init        --verify "<cmd>" [--clean "<dir>"] [--protect "<pattern>"] [--allow-detached]
              Verify clean tree & passing baseline, then create isolated provedead/cut-* branch.
              --clean can be repeated or comma-separated (e.g. --clean dist,.next); refuses tracked paths.
              --protect adds extra protected path prefixes/filenames (repeatable or comma-separated).

  commit-cut  --reason "<evidence>" [--target "<label>"]
              Check HEAD integrity & protected paths, clean build dirs, run --verify:
              - PASS (exit 0): commit atomically with evidence trailers.
              - Protected path touched (exit 2): hard-revert at repo root & record blocked.
              - Verify failed (exit 3): hard-revert at repo root & record reverted.

  skip        --target "<label>" --reason "<why live>"
              Record an analyzer false positive that was intentionally kept.

  status      Show current session state and any dirty working-tree files.

  receipt     [--json] [--close]
              Print receipt computed directly from git stats and session logs.
              Pass --close to remove session metadata after printing (keeps cut branch).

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

function loadSession(repoRoot) {
  const sessionPath = getSessionPath(repoRoot);
  if (!existsSync(sessionPath)) {
    fail('No active provedead session. Run `init --verify "<cmd>"` first.');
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
  // Preserve leading whitespace in porcelain v1 (column 0 space = unstaged change).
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
    const cleaned = raw.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if (!cleaned || cleaned === '.' || cleaned === '..' || cleaned === '.git' || cleaned.startsWith('.git/')) {
      fail(`Refusing unsafe --clean directory: "${raw}".`);
    }
    const abs = resolve(repoRoot, cleaned);
    const rel = relative(repoRoot, abs).replace(/\\/g, '/');
    if (!rel || rel.startsWith('..') || rel === '.git' || rel.startsWith('.git/')) {
      fail(`Refusing --clean path outside repository root: "${raw}".`);
    }
    // Safety invariant: never wipe a directory containing git-tracked files.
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

function cmdInit(flags) {
  const repoRoot = getRepoRoot();
  const sessionPath = getSessionPath(repoRoot);
  if (existsSync(sessionPath)) {
    fail('A provedead session is already active. Run `receipt --close` or `abort` first.');
  }

  const verifyCmd = flags.verify;
  if (!verifyCmd || typeof verifyCmd !== 'string' || !verifyCmd.trim()) {
    fail('Missing required --verify "<command>" (e.g. --verify "npm run verify").');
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

  const cleanDirs = validateCleanDirs(repoRoot, parseListFlag(flags.clean));
  const extraProtects = parseListFlag(flags.protect);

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
          undoCmd: undoCommands.join(' && ')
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
  console.log(lines.join('\n'));
  if (flags.close) {
    removeSession(repoRoot);
  }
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
