#!/usr/bin/env node
/**
 * provedead v0.6.0 — Deterministic git & verification harness for safe dead-code cuts.
 * Zero external dependencies (Node.js >= 20 ESM).
 */

import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  closeSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, posix, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const VERSION = '0.6.0';
const DEFAULT_TIMEOUT_SEC = 300;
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
  /(^|\/)tsconfig([.-][^/]+)?\.json$/i,
  /(^|\/)(\.eslintrc.*|\.eslintignore|eslint\.config\.[^/]+|biome\.jsonc?|\.prettierrc.*|\.prettierignore|prettier\.config\.[^/]+|\.babelrc.*|babel\.config\.[^/]+)$/i,
  /(^|\/)(vitest|jest|playwright|cypress)\.config\.[^/]+$/i,
  /(^|\/)(\.knip\.jsonc?|knip(\.config)?\.(json|jsonc|ts|js|mjs|cjs))$/i,
  /(^|\/)(next|vite|webpack|rollup|astro|nuxt|svelte|remix|tailwind|postcss|drizzle|tsup|esbuild)\.config\.[^/]+$/i,
  /(^|\/)(turbo\.json|pytest\.ini|mypy\.ini|\.?ruff\.toml|wrangler\.(toml|jsonc?)|prisma\/schema\.prisma)$/i,
  /(^|\/)scripts\/clean-dist\.[^/]+$/i,
  // CI, containers, secrets & database migrations
  /(^|\/)\.github\/workflows\//i,
  /(^|\/)(Dockerfile([.-][^/]+)?|[^/]+\.Dockerfile|docker-compose[^/]*\.ya?ml|Makefile)$/i,
  /(^|\/)\.env([._-][^/]+|rc)?$/i,
  /(^|\/)(?:[a-z0-9_-]*_)?migrations?\//i,
  /(^|\/)alembic\//i
];

function splitShellCommands(cmd) {
  const segments = [];
  let cur = '';
  let quote = null;
  let op = 'start';
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];
    if (quote) {
      cur += ch;
      if (ch === '\\' && quote === '"' && i + 1 < cmd.length) {
        cur += cmd[++i];
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '\\' && i + 1 < cmd.length) {
      cur += ch + cmd[++i];
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
      continue;
    }
    if ((ch === '&' && cmd[i + 1] === '&') || (ch === '|' && cmd[i + 1] === '|')) {
      const nextOp = ch + cmd[i + 1];
      if (cur.trim()) segments.push({ op, cmd: cur.trim() });
      op = nextOp;
      cur = '';
      i += 1;
      continue;
    }
    if (ch === ';') {
      if (cur.trim()) segments.push({ op, cmd: cur.trim() });
      op = ';';
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) segments.push({ op, cmd: cur.trim() });
  return segments;
}

function isSingleTrivialCommand(seg) {
  let s = String(seg ?? '').trim();
  while (s.startsWith('(') && s.endsWith(')')) {
    const inner = s.slice(1, -1).trim();
    if (!inner || inner === s) break;
    s = inner;
  }
  if (!s) return true;
  return /^(?:(?:\/(?:usr\/)?bin\/)?true(?:\s+.*)?|:|exit(?:\s+0)?|echo(?:\.|\s+.*)?)$/i.test(s);
}

function isTrivialVerifyCommand(disp) {
  const trimmed = String(disp ?? '').trim();
  if (!trimmed) return true;
  const segments = splitShellCommands(trimmed);
  if (segments.length === 0) return true;
  if (segments.every((seg) => isSingleTrivialCommand(seg.cmd))) return true;
  // A trailing `|| true` / `; true` / `|| exit 0` unconditionally masks verification failures.
  const last = segments[segments.length - 1];
  if ((last.op === '||' || last.op === ';') && isSingleTrivialCommand(last.cmd)) return true;
  return false;
}

const HELP_TEXT = `provedead v${VERSION} — Deterministic git & verification harness for dead-code cuts

Usage:
  node provedead.mjs <command> [options]

Commands (no flags required when auto-detectable or configured via .provedead.json):
  scan        [--json] [--no-cache] [--diff [base]]
              Level 1 (Read-Only): run local analyzers (or built-in zero-dep JS/TS SCC fallback)
              across git ls-files with deterministic confidence scoring (HIGH/MEDIUM/LOW/UNKNOWN),
              module import impact, and git-keyed local caching. Use --diff [base] to scope output
              to changed files while preserving repo-wide reachability. Modifies zero files.

  init        [--mode assisted|auto] [--verify "<cmd>"] [--clean "<dir>"] [--protect "<path>"]
              [--timeout <sec>] [--allow-detached]
              Verify git identity, clean tree & passing baseline (or multi-step verifySteps),
              then create isolated provedead/cut-* branch. Default mode: assisted.

  commit-cut  --reason "<evidence>" [--target "<label>"] [--files "<a,b>"]
              [--confidence HIGH|MEDIUM|LOW|UNKNOWN]
              Enforce mode/confidence policy (auto requires HIGH; LOW/UNKNOWN always refused),
              HEAD integrity & protected paths, symlink-safe clean, and verify pipeline:
              - PASS (exit 0): explicit stage & atomic commit with evidence/confidence trailers.
              - Blocked (exit 2): protected path or disallowed confidence; verified rollback.
              - Verify failed / timed out / dirtied tree (exit 3): kill tree & verified rollback.

  skip        --target "<label>" --reason "<why live>"
              Record an analyzer false positive that was intentionally kept.

  status      Show current session state and any dirty working-tree files.

  receipt     [--json] [--close] [--no-history]
              Print receipt computed directly from git stats and session logs.
              --close clears session metadata and appends summary to ~/.provedead/history.jsonl.

  board       [--input "<file.jsonl>"] [--out "<file.html>"] [--no-open]
              Generate the local 0V Audit Bench UI (with PNG Export Card) from real history logs.

  abort       Revert uncommitted changes (backing up untracked files), return to base branch,
              delete cut branch, and clear session.

Flags:
  -h, --help     Show this help message
  -v, --version  Show version

Security note: verify commands execute project scripts in a shell. Never run provedead on
untrusted repositories; inspect the detected command via \`scan\` before running \`init\`.`;

function fail(message, code = 1) {
  console.error(`[provedead] ERROR: ${message}`);
  process.exit(code);
}

function gitRaw(args, cwd) {
  return execFileSync('git', ['-c', 'core.quotepath=false', ...args], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe']
  });
}

function git(args, cwd) {
  return gitRaw(args, cwd).trim();
}

function gitOk(args, cwd) {
  const res = spawnSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  return res.status === 0;
}

function canonicalPath(p) {
  try {
    return typeof realpathSync.native === 'function' ? realpathSync.native(p) : realpathSync(p);
  } catch {
    return resolve(p);
  }
}

function getRepoRoot(startDir = process.cwd()) {
  try {
    return canonicalPath(git(['rev-parse', '--show-toplevel'], startDir));
  } catch {
    fail('Not inside a git repository.');
  }
}

function getGitPath(repoRoot, name) {
  const relOrAbs = git(['rev-parse', '--git-path', name], repoRoot);
  return resolve(repoRoot, relOrAbs);
}

function getSessionPath(repoRoot) {
  return getGitPath(repoRoot, 'provedead-session.json');
}

function getHistoryPath() {
  if (process.env.PROVEDEAD_HISTORY_PATH) {
    return resolve(process.env.PROVEDEAD_HISTORY_PATH);
  }
  return resolve(homedir(), '.provedead', 'history.jsonl');
}

const activeRuntime = {
  childPid: null,
  rollback: null,
  releaseLock: null,
  cleaningUp: false
};

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return Boolean(err && err.code === 'EPERM');
  }
}

function handleTerminationSignal(signal) {
  if (activeRuntime.cleaningUp) return;
  activeRuntime.cleaningUp = true;
  console.error(`[provedead] Received ${signal}. Terminating active verify process tree and cleaning up...`);
  if (activeRuntime.childPid) {
    killProcessTree(activeRuntime.childPid);
    activeRuntime.childPid = null;
  }
  if (typeof activeRuntime.rollback === 'function') {
    try {
      activeRuntime.rollback();
    } catch (err) {
      console.error(`[provedead] Rollback cleanup warning: ${err instanceof Error ? err.message : String(err)}`);
    }
    activeRuntime.rollback = null;
  }
  if (typeof activeRuntime.releaseLock === 'function') {
    activeRuntime.releaseLock();
    activeRuntime.releaseLock = null;
  }
  process.exit(signal === 'SIGINT' ? 130 : 143);
}

process.on('SIGINT', () => handleTerminationSignal('SIGINT'));
process.on('SIGTERM', () => handleTerminationSignal('SIGTERM'));

function assertGitCommitIdentity(repoRoot) {
  try {
    git(['var', 'GIT_AUTHOR_IDENT'], repoRoot);
    git(['var', 'GIT_COMMITTER_IDENT'], repoRoot);
  } catch (err) {
    const detail = (err && err.stderr ? String(err.stderr).trim() : '') || (err instanceof Error ? err.message : String(err));
    fail(
      `Git commit identity is not configured (missing user.name or user.email). Set \`git config user.name "..."\` and \`git config user.email "..."\` before running provedead.${detail ? `\n${detail}` : ''}`
    );
  }
}

function tryAcquireLockFd(lockPath) {
  const fd = openSync(lockPath, 'wx');
  try {
    writeFileSync(fd, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
    return fd;
  } catch (err) {
    try {
      closeSync(fd);
    } catch {
      // ignore
    }
    try {
      unlinkSync(lockPath);
    } catch {
      // ignore
    }
    throw err;
  }
}

async function withRepoLock(repoRoot, fn) {
  const lockPath = getGitPath(repoRoot, 'provedead.lock');
  mkdirSync(dirname(lockPath), { recursive: true });
  let fd;
  try {
    fd = tryAcquireLockFd(lockPath);
  } catch (err) {
    if (err && err.code === 'EEXIST') {
      // Atomic stale-lock recovery: inspect -> rename to unique reap path -> verify -> unlink -> acquire.
      // Prevents TOCTOU race where two waiters could unlink each other's live lock.
      let recovered = false;
      try {
        const st = lstatSync(lockPath);
        const raw = readFileSync(lockPath, 'utf8').trim();
        let staleLabel = null;
        if (!raw) {
          if (Date.now() - st.mtimeMs > 2000) staleLabel = 'empty crashed lock';
        } else {
          const existing = JSON.parse(raw);
          const heldPid = Number(existing?.pid);
          if (Number.isInteger(heldPid) && heldPid > 0 && !isProcessAlive(heldPid)) {
            staleLabel = `dead process (pid ${heldPid})`;
          }
        }
        if (staleLabel) {
          const reapPath = `${lockPath}.reap-${process.pid}-${Date.now()}`;
          renameSync(lockPath, reapPath);
          const tryRestoreReaped = () => {
            try {
              if (!existsSync(lockPath)) renameSync(reapPath, lockPath);
            } catch {
              // ignore — never overwrite another holder's lock
            }
          };
          try {
            const reapStat = lstatSync(reapPath);
            const reapedRaw = readFileSync(reapPath, 'utf8').trim();
            if (!reapedRaw) {
              if (Date.now() - reapStat.mtimeMs <= 2000) {
                tryRestoreReaped();
              } else {
                console.error(`[provedead] Removing stale lock from ${staleLabel}.`);
                unlinkSync(reapPath);
                fd = tryAcquireLockFd(lockPath);
                recovered = true;
              }
            } else {
              const reapedPid = Number(JSON.parse(reapedRaw)?.pid);
              if (Number.isInteger(reapedPid) && reapedPid > 0 && isProcessAlive(reapedPid)) {
                tryRestoreReaped();
              } else {
                console.error(`[provedead] Removing stale lock from ${staleLabel}.`);
                unlinkSync(reapPath);
                fd = tryAcquireLockFd(lockPath);
                recovered = true;
              }
            }
          } catch {
            // Partial JSON from a fresh concurrent writer: restore if fresh instead of deleting live lock.
            try {
              const reapStat = lstatSync(reapPath);
              if (Date.now() - reapStat.mtimeMs <= 2000) {
                tryRestoreReaped();
              } else {
                unlinkSync(reapPath);
              }
            } catch {
              // ignore
            }
          }
        }
      } catch {
        // Lock unreadable or raced with another writer — fall through to refusal
      }
      if (!recovered) {
        fail(
          `Another provedead process holds the lock (${lockPath}). Wait for it to finish or remove the stale lock file.`
        );
      }
    } else {
      throw err;
    }
  }
  let released = false;
  const releaseLock = () => {
    if (released) return;
    released = true;
    try {
      closeSync(fd);
    } catch {
      // ignore
    }
    try {
      unlinkSync(lockPath);
    } catch {
      // ignore
    }
  };
  activeRuntime.releaseLock = releaseLock;
  process.once('exit', releaseLock);
  try {
    return await fn();
  } finally {
    process.removeListener('exit', releaseLock);
    activeRuntime.releaseLock = null;
    releaseLock();
  }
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
  const tmpPath = `${sessionPath}.tmp-${process.pid}`;
  writeFileSync(tmpPath, JSON.stringify(session, null, 2));
  renameSync(tmpPath, sessionPath);
}

function removeSession(repoRoot) {
  const sessionPath = getSessionPath(repoRoot);
  if (existsSync(sessionPath)) {
    rmSync(sessionPath, { force: true });
  }
}

function stripJsonTrailingCommas(text) {
  let out = '';
  let inStr = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inStr) {
      out += ch;
      if (ch === '\\' && i + 1 < text.length) {
        out += text[++i];
      } else if (ch === '"') {
        inStr = false;
      }
      continue;
    }
    if (ch === '"') {
      inStr = true;
      out += ch;
      continue;
    }
    if (ch === ',') {
      let j = i + 1;
      while (j < text.length && /\s/.test(text[j])) j++;
      if (text[j] === '}' || text[j] === ']') continue;
    }
    out += ch;
  }
  return out;
}

function readJsonSafe(filePath) {
  if (!existsSync(filePath)) return null;
  try {
    const raw = readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    return JSON.parse(stripJsonTrailingCommas(stripJsComments(raw)));
  } catch {
    return null;
  }
}

const PROJECT_MANIFEST_FILES = [
  '.provedead.json',
  'package.json',
  'pyproject.toml',
  'pytest.ini',
  'setup.py',
  'go.mod',
  'Cargo.toml'
];

function findProjectRoot(cwd, repoRoot) {
  const normRoot = canonicalPath(repoRoot);
  let cur = canonicalPath(cwd);
  while (true) {
    if (PROJECT_MANIFEST_FILES.some((f) => existsSync(resolve(cur, f)))) {
      return cur;
    }
    if (cur === normRoot) break;
    const parent = dirname(cur);
    if (!parent || parent === cur) break;
    const relToRoot = relative(normRoot, parent).replace(/\\/g, '/');
    if (relToRoot.startsWith('..') || isAbsolute(relToRoot)) break;
    cur = parent;
  }
  return normRoot;
}

function toRepoRelPath(baseDir, repoRoot, rawPath) {
  const raw = String(rawPath ?? '').trim().replace(/\\/g, '/').replace(/^\/+/, '').replace(/^(?:\.\/)+/, '');
  if (!raw) return '';
  if (canonicalPath(baseDir) === canonicalPath(repoRoot)) {
    return raw.replace(/\/+$/, '');
  }
  const rel = relative(canonicalPath(repoRoot), resolve(baseDir, raw)).replace(/\\/g, '/').replace(/\/+$/, '');
  return rel && !rel.startsWith('..') && !isAbsolute(rel) ? rel : raw.replace(/\/+$/, '');
}

function parseConfigListField(raw, fieldName) {
  if (raw === undefined || raw === null) return [];
  if (typeof raw === 'string') {
    return raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }
  if (Array.isArray(raw)) {
    const out = [];
    for (const item of raw) {
      if (typeof item !== 'string') {
        fail(`Invalid \`${fieldName}\` in .provedead.json: every element must be a string.`);
      }
      const trimmed = item.trim();
      if (trimmed) out.push(trimmed);
    }
    return out;
  }
  fail(`Invalid \`${fieldName}\` in .provedead.json: must be a string or array of strings.`);
}

function parseVerifySpecValue(raw, label) {
  if (typeof raw === 'string') {
    const t = raw.trim();
    return t || null;
  }
  if (Array.isArray(raw)) {
    const parts = raw.map((p) => (typeof p === 'string' ? p.trim() : '')).filter(Boolean);
    if (parts.length !== raw.length || parts.length === 0) {
      fail(`Invalid \`${label}\` array in .provedead.json: every element must be a non-empty string.`);
    }
    return parts;
  }
  if (raw !== undefined && raw !== null) {
    fail(`Invalid \`${label}\` in .provedead.json: must be a string or an array of strings.`);
  }
  return null;
}

function loadProjectConfig(projectDir, repoRoot = projectDir) {
  const localCfg = resolve(projectDir, '.provedead.json');
  const rootCfg = resolve(repoRoot, '.provedead.json');
  const configPath = existsSync(localCfg) ? localCfg : existsSync(rootCfg) ? rootCfg : null;
  if (!configPath) return null;
  const cfgDir = dirname(configPath);
  const toRepoRel = (p) => toRepoRelPath(cfgDir, repoRoot, p);
  try {
    const parsed = JSON.parse(readFileSync(configPath, 'utf8').replace(/^\uFEFF/, ''));
    let timeoutSec = null;
    if (parsed.timeoutSec !== undefined && parsed.timeoutSec !== null) {
      if (typeof parsed.timeoutSec !== 'number' || !Number.isFinite(parsed.timeoutSec) || parsed.timeoutSec < 1) {
        fail(`Invalid \`timeoutSec\` "${parsed.timeoutSec}" in .provedead.json. Must be a number >= 1.`);
      }
      timeoutSec = parsed.timeoutSec;
    }
    const verify = parseVerifySpecValue(parsed.verify, 'verify');
    let verifySteps = null;
    if (parsed.verifySteps !== undefined && parsed.verifySteps !== null) {
      if (!Array.isArray(parsed.verifySteps) || parsed.verifySteps.length === 0) {
        fail('Invalid `verifySteps` in .provedead.json: must be a non-empty array of { name, cmd } objects.');
      }
      verifySteps = parsed.verifySteps.map((step, idx) => {
        const name = typeof step?.name === 'string' ? step.name.trim() : '';
        const cmd = parseVerifySpecValue(step?.cmd, `verifySteps[${idx}].cmd`);
        if (!name || !cmd) {
          fail(`Invalid verifySteps[${idx}] in .provedead.json: requires non-empty "name" and "cmd".`);
        }
        return { name, cmd };
      });
    }
    let mode = null;
    if (parsed.mode !== undefined && parsed.mode !== null) {
      const m = String(parsed.mode).trim().toLowerCase();
      if (m !== 'assisted' && m !== 'auto') {
        fail(`Invalid \`mode\` "${parsed.mode}" in .provedead.json. Must be "assisted" or "auto".`);
      }
      mode = m;
    }
    const hasClean = parsed.clean !== undefined && parsed.clean !== null;
    const rawClean = parseConfigListField(parsed.clean, 'clean');
    const rawProtect = parseConfigListField(parsed.protect, 'protect');
    const toCleanEntry = (p) => {
      const trimmed = String(p ?? '').trim();
      if (isAbsolute(trimmed)) return trimmed;
      return toRepoRel(trimmed);
    };
    return {
      path: configPath,
      mode,
      verify,
      verifySteps,
      hasClean,
      clean: rawClean.map(toCleanEntry).filter(Boolean),
      protect: rawProtect.map(toRepoRel).filter(Boolean),
      timeoutSec
    };
  } catch (err) {
    fail(`Invalid JSON in .provedead.json: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function detectPackageManager(projectDir, pkg, repoRoot = projectDir) {
  const rootPkg = canonicalPath(projectDir) !== canonicalPath(repoRoot) ? readJsonSafe(resolve(repoRoot, 'package.json')) : null;
  const pmField = (
    typeof pkg?.packageManager === 'string'
      ? pkg.packageManager
      : typeof rootPkg?.packageManager === 'string'
        ? rootPkg.packageManager
        : ''
  ).toLowerCase();
  const win = process.platform === 'win32';
  const hasLock = (name) => existsSync(resolve(projectDir, name)) || existsSync(resolve(repoRoot, name));
  if (pmField.startsWith('pnpm@') || hasLock('pnpm-lock.yaml')) {
    return { name: 'pnpm', run: (s) => `${win ? 'pnpm.cmd' : 'pnpm'} run ${s}`, test: `${win ? 'pnpm.cmd' : 'pnpm'} test` };
  }
  if (pmField.startsWith('yarn@') || hasLock('yarn.lock')) {
    return { name: 'yarn', run: (s) => `${win ? 'yarn.cmd' : 'yarn'} ${s}`, test: `${win ? 'yarn.cmd' : 'yarn'} test` };
  }
  if (pmField.startsWith('bun@') || hasLock('bun.lock') || hasLock('bun.lockb')) {
    return { name: 'bun', run: (s) => `bun run ${s}`, test: 'bun test' };
  }
  const npm = win ? 'npm.cmd' : 'npm';
  return { name: 'npm', run: (s) => `${npm} run ${s}`, test: `${npm} test` };
}

function detectProjectSettings(projectDir, repoRoot) {
  let verify = null;
  const clean = [];
  let ecosystem = 'unknown';
  let packageManager = null;

  const pkg = readJsonSafe(resolve(projectDir, 'package.json'));
  if (pkg) {
    ecosystem = 'js-ts';
    const pm = detectPackageManager(projectDir, pkg, repoRoot);
    packageManager = pm.name;
    const scripts = pkg.scripts ?? {};
    const hasRealTest =
      typeof scripts.test === 'string' &&
      scripts.test.trim() &&
      !/no test specified/i.test(scripts.test);

    if (typeof scripts.verify === 'string' && scripts.verify.trim()) {
      verify = pm.run('verify');
    } else if (scripts.build && hasRealTest) {
      verify = `${pm.run('build')} && ${pm.test}`;
    } else if (scripts.typecheck && hasRealTest) {
      verify = `${pm.run('typecheck')} && ${pm.test}`;
    } else if (hasRealTest) {
      verify = pm.test;
    } else if (scripts.build) {
      verify = pm.run('build');
    } else if (scripts.typecheck) {
      verify = pm.run('typecheck');
    }

    const tsconfig = readJsonSafe(resolve(projectDir, 'tsconfig.json'));
    const outDir = tsconfig?.compilerOptions?.outDir;
    if (typeof outDir === 'string' && outDir.trim()) {
      const norm = outDir.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
      if (norm && norm !== '.' && !norm.startsWith('..')) {
        const relFromRepo = relative(repoRoot, resolve(projectDir, norm)).replace(/\\/g, '/');
        if (relFromRepo && !relFromRepo.startsWith('..') && !hasGitSegment(relFromRepo)) {
          if (!findTrackedFileUnder(repoRoot, relFromRepo)) {
            clean.push(relFromRepo);
          }
        }
      }
    }
  } else if (existsSync(resolve(projectDir, 'go.mod'))) {
    ecosystem = 'go';
    verify = 'go test ./...';
  } else if (existsSync(resolve(projectDir, 'Cargo.toml'))) {
    ecosystem = 'rust';
    verify = 'cargo test';
  } else if (
    existsSync(resolve(projectDir, 'pyproject.toml')) ||
    existsSync(resolve(projectDir, 'pytest.ini')) ||
    existsSync(resolve(projectDir, 'setup.py'))
  ) {
    ecosystem = 'python';
    verify = 'pytest';
  }

  return { ecosystem, packageManager, verify, clean };
}

function requireSingleStringFlag(flags, name) {
  if (!(name in flags) || flags[name] === undefined) return null;
  const val = flags[name];
  if (Array.isArray(val)) {
    fail(`Flag "--${name}" cannot be specified more than once.`, 2);
  }
  if (typeof val !== 'string' || !val.trim()) {
    fail(`Flag "--${name}" requires a non-empty value.`, 2);
  }
  return val.trim();
}

function parseValidatedListFlag(flags, name) {
  if (!(name in flags) || flags[name] === undefined) return { present: false, items: [] };
  const raw = flags[name];
  const entries = Array.isArray(raw) ? raw : [raw];
  const out = [];
  for (const entry of entries) {
    if (typeof entry !== 'string') {
      fail(`Flag "--${name}" requires a non-empty value.`, 2);
    }
    const parts = entry
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length === 0) {
      fail(`Flag "--${name}" requires a non-empty value.`, 2);
    }
    out.push(...parts);
  }
  return { present: true, items: out };
}

function resolveEffectiveSettings(projectDir, repoRoot, flags) {
  const fileCfg = loadProjectConfig(projectDir, repoRoot);
  const auto = detectProjectSettings(projectDir, repoRoot);

  const flagVerify = requireSingleStringFlag(flags, 'verify');
  const parsedCleanFlag = parseValidatedListFlag(flags, 'clean');
  const hasFlagClean = parsedCleanFlag.present;
  const flagClean = parsedCleanFlag.items
    .map((p) => {
      const trimmed = String(p ?? '').trim();
      if (isAbsolute(trimmed)) return trimmed;
      return toRepoRelPath(projectDir, repoRoot, trimmed);
    })
    .filter(Boolean);
  const flagProtect = parseValidatedListFlag(flags, 'protect').items
    .map((p) => toRepoRelPath(projectDir, repoRoot, p))
    .filter(Boolean);
  const rawFlagMode = requireSingleStringFlag(flags, 'mode');
  const flagMode = rawFlagMode ? rawFlagMode.toLowerCase() : null;
  let flagTimeout = null;
  if ('timeout' in flags && flags.timeout !== undefined) {
    const rawT = requireSingleStringFlag(flags, 'timeout');
    const parsedT = Number(rawT);
    if (!Number.isFinite(parsedT) || parsedT < 1) {
      fail(`Invalid --timeout value "${rawT}". Must be a number >= 1 second.`, 2);
    }
    flagTimeout = parsedT;
  }

  const mode = flagMode || fileCfg?.mode || 'assisted';
  if (mode !== 'assisted' && mode !== 'auto') {
    fail(`Invalid --mode "${flags.mode}". Must be "assisted" or "auto".`, 2);
  }

  let verifySteps = null;
  let verify = null;
  let verifySource = 'none';
  if (flagVerify) {
    verify = flagVerify;
    verifySteps = [{ name: 'verify', cmd: flagVerify }];
    verifySource = 'flag';
  } else if (fileCfg?.verifySteps?.length) {
    verifySteps = fileCfg.verifySteps;
    verify = fileCfg.verifySteps.map((s) => `${s.name}: ${formatVerifyDisplay(s.cmd)}`).join(' && ');
    verifySource = '.provedead.json';
  } else if (fileCfg?.verify) {
    verify = fileCfg.verify;
    verifySteps = [{ name: 'verify', cmd: fileCfg.verify }];
    verifySource = '.provedead.json';
  } else if (auto.verify) {
    verify = auto.verify;
    verifySteps = [{ name: 'verify', cmd: auto.verify }];
    verifySource = 'auto-detected';
  }

  const cleanRaw = hasFlagClean
    ? flagClean
    : fileCfg?.hasClean
      ? fileCfg.clean
      : auto.clean;

  const protect = Array.from(new Set([...(fileCfg?.protect ?? []), ...flagProtect]));
  const timeoutSec = flagTimeout ?? fileCfg?.timeoutSec ?? DEFAULT_TIMEOUT_SEC;
  if (!Number.isFinite(timeoutSec) || timeoutSec < 1) {
    fail(`Invalid --timeout value "${flags.timeout ?? fileCfg?.timeoutSec}". Must be >= 1 second.`, 2);
  }

  return {
    ecosystem: auto.ecosystem,
    packageManager: auto.packageManager,
    mode,
    verify,
    verifySteps,
    verifySource,
    cleanRaw,
    protect,
    timeoutSec,
    configFound: Boolean(fileCfg)
  };
}

const SHELL_META_RE = /[&|;<>()$`"'\\*?[\]!~#\r\n]/;
const WIN_SHELL_DANGEROUS_RE = /[&|;<>()$`"'%^!\r\n]/;
const WIN_BATCH_BIN_RE = /(\.(cmd|bat)$|(^|[\\/])(npm|pnpm|yarn|npx|pnpx|yarnpkg|corepack)$)/i;

function formatVerifyDisplay(verifySpec) {
  if (!verifySpec) return '';
  if (Array.isArray(verifySpec)) return verifySpec.join(' ');
  return String(verifySpec).trim();
}

function planVerifyExecution(verifySpec) {
  const win = process.platform === 'win32';
  if (Array.isArray(verifySpec)) {
    const [bin, ...args] = verifySpec;
    // On Windows Node >= 20.12.2, spawning .cmd/.bat with shell:false throws EINVAL;
    // keep shell:false for all native executables and all POSIX binaries.
    if (win && WIN_BATCH_BIN_RE.test(bin)) {
      if (verifySpec.some((part) => WIN_SHELL_DANGEROUS_RE.test(part))) {
        fail('Refusing verify array containing shell metacharacters with a Windows batch wrapper.');
      }
      const quoted = verifySpec.map((p) => (/\s/.test(p) ? `"${p}"` : p)).join(' ');
      return { mode: 'shell', command: quoted };
    }
    return { mode: 'direct', bin, args };
  }

  const trimmed = String(verifySpec ?? '').trim();
  if (trimmed && !SHELL_META_RE.test(trimmed)) {
    const parts = trimmed.split(/\s+/).filter(Boolean);
    if (parts.length > 0 && !(win && WIN_BATCH_BIN_RE.test(parts[0]))) {
      return { mode: 'direct', bin: parts[0], args: parts.slice(1) };
    }
  }
  return { mode: 'shell', command: trimmed };
}

function killProcessTree(pid) {
  if (!pid) return;
  if (process.platform === 'win32') {
    try {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
    } catch {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // ignore
      }
    }
    return;
  }
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // ignore
    }
  }
}

function runVerifyCommand(verifySpec, cwd, timeoutSec = DEFAULT_TIMEOUT_SEC) {
  return new Promise((resolvePromise) => {
    const started = Date.now();
    const plan = planVerifyExecution(verifySpec);
    const isWin = process.platform === 'win32';
    const opts = {
      cwd,
      shell: plan.mode === 'shell',
      detached: !isWin,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    };
    const child =
      plan.mode === 'direct'
        ? spawn(plan.bin, plan.args, opts)
        : spawn(plan.command, opts);

    activeRuntime.childPid = child.pid ?? null;

    const MAX_CAPTURE_BYTES = 4 * 1024 * 1024;
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let spawnErr = '';
    let settled = false;

    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (chunk) => {
      if (stdout.length < MAX_CAPTURE_BYTES) {
        stdout += chunk;
      } else {
        stdout = stdout.slice(-Math.floor(MAX_CAPTURE_BYTES / 2)) + chunk;
      }
    });
    child.stderr?.on('data', (chunk) => {
      if (stderr.length < MAX_CAPTURE_BYTES) {
        stderr += chunk;
      } else {
        stderr = stderr.slice(-Math.floor(MAX_CAPTURE_BYTES / 2)) + chunk;
      }
    });

    const finish = (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (activeRuntime.childPid === child.pid) {
        activeRuntime.childPid = null;
      }
      resolvePromise({
        ok: !timedOut && !spawnErr && code === 0,
        timedOut,
        mode: plan.mode,
        status: timedOut ? 124 : (code ?? -1),
        durationMs: Date.now() - started,
        stdout: stdout.trim(),
        stderr: timedOut
          ? `Verification command timed out after ${timeoutSec}s (process tree terminated).`
          : (stderr.trim() || spawnErr)
      });
    };

    const timeoutMs = Math.min(Math.max(1, Math.round(timeoutSec * 1000)), 2_147_483_647);
    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child.pid);
      // Safety fallback in case a stdio pipe takes a moment to drain after kill
      setTimeout(() => finish(124), 500).unref();
    }, timeoutMs);
    timer.unref();

    child.on('error', (err) => {
      spawnErr = err.message;
      finish(-1);
    });
    child.on('close', (code) => {
      finish(code);
    });
  });
}

async function runVerifyPipeline(steps, cwd, timeoutSec = DEFAULT_TIMEOUT_SEC) {
  const started = Date.now();
  const results = [];
  let failedStep = null;
  let lastOut = '';
  let lastErr = '';
  let exitStatus = 0;
  let timedOut = false;
  let primaryMode = 'direct';

  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    const r = await runVerifyCommand(step.cmd, cwd, timeoutSec);
    if (i === 0 || r.mode === 'shell') primaryMode = r.mode;
    results.push({
      name: step.name,
      cmd: formatVerifyDisplay(step.cmd),
      status: r.ok ? 'pass' : r.timedOut ? 'timeout' : 'fail',
      exitCode: r.status,
      mode: r.mode,
      durationMs: r.durationMs
    });
    if (!r.ok) {
      failedStep = step.name;
      timedOut = r.timedOut;
      exitStatus = r.status;
      lastOut = r.stdout;
      lastErr = r.stderr;
      for (let j = i + 1; j < steps.length; j++) {
        results.push({
          name: steps[j].name,
          cmd: formatVerifyDisplay(steps[j].cmd),
          status: 'skipped',
          exitCode: null,
          mode: planVerifyExecution(steps[j].cmd).mode,
          durationMs: 0
        });
      }
      break;
    }
  }

  return {
    ok: failedStep === null,
    timedOut,
    status: exitStatus,
    mode: primaryMode,
    failedStep,
    steps: results,
    durationMs: Date.now() - started,
    stdout: lastOut,
    stderr: lastErr
  };
}

function getWorkingTreeEntries(repoRoot) {
  // Use -z (NUL-delimited, unquoted raw UTF-8) + core.quotepath=false so non-ASCII,
  // spaces, and special characters in filenames are never octal-escaped or mangled.
  const raw = gitRaw(['status', '--porcelain=v1', '-uall', '-z'], repoRoot);
  if (!raw) return { all: [], untracked: [], stagedNew: [], tracked: [] };
  const tokens = raw.split('\0');
  const all = new Set();
  const untracked = new Set();
  const stagedNew = new Set();
  const tracked = new Set();

  for (let i = 0; i < tokens.length; i++) {
    const entry = tokens[i];
    if (entry.length < 4) continue;
    const statusCode = entry.slice(0, 2);
    const pathA = entry.slice(3);
    const paths = [pathA];
    if (
      (statusCode[0] === 'R' || statusCode[0] === 'C' || statusCode[1] === 'R' || statusCode[1] === 'C') &&
      i + 1 < tokens.length
    ) {
      const pathB = tokens[++i];
      if (pathB) paths.push(pathB);
    }
    for (const p of paths) {
      all.add(p);
      if (statusCode === '??') {
        untracked.add(p);
      } else {
        tracked.add(p);
        if (statusCode[0] === 'A' && p === pathA) {
          stagedNew.add(p);
        }
      }
    }
  }
  return {
    all: Array.from(all).sort(),
    untracked: Array.from(untracked).sort(),
    stagedNew: Array.from(stagedNew).sort(),
    tracked: Array.from(tracked).sort()
  };
}

function getWorkingTreeFiles(repoRoot) {
  return getWorkingTreeEntries(repoRoot).all;
}

const IS_CASE_INSENSITIVE_FS = process.platform === 'win32' || process.platform === 'darwin';

function hasGitSegment(relPath) {
  return relPath
    .replace(/\\/g, '/')
    .split('/')
    .some((seg) => /^\.git\.?$/i.test(seg));
}

function findTrackedFileUnder(repoRoot, relPath) {
  const norm = relPath.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+|\/+$/g, '');
  if (!norm) return null;
  const raw = gitRaw(['--literal-pathspecs', 'ls-files', '-z'], repoRoot);
  if (!raw) return null;
  // Always case-fold, even on case-sensitive Linux: this only ever decides what to REFUSE to delete,
  // and the same `.provedead.json` / `--clean TESTS` may run on a teammate's macOS or Windows checkout,
  // where `TESTS` is the tracked `tests/` directory.
  const target = norm.toLowerCase();
  const prefix = `${target}/`;
  for (const file of raw.split('\0')) {
    if (!file) continue;
    const normFile = file.replace(/\\/g, '/');
    const cmp = normFile.toLowerCase();
    if (cmp === target || cmp.startsWith(prefix)) {
      return normFile;
    }
  }
  return null;
}

function findNestedSymlink(dirAbs, realRoot) {
  let entries;
  try {
    entries = readdirSync(dirAbs);
  } catch {
    return null;
  }
  for (const name of entries) {
    const child = join(dirAbs, name);
    let lst;
    try {
      lst = lstatSync(child);
    } catch {
      continue;
    }
    if (lst.isSymbolicLink()) {
      return relative(realRoot, child).replace(/\\/g, '/');
    }
    if (lst.isDirectory()) {
      const nested = findNestedSymlink(child, realRoot);
      if (nested) return nested;
    }
  }
  return null;
}

/**
 * Symlink-hardened & case-insensitive-FS-safe path validator: walks every path segment from
 * repoRoot to target, rejects symlinks (including nested symlinks), `.git` segments (any case/depth),
 * non-directories, and any git-tracked files (literal pathspecs + case-folded on Windows/macOS).
 */
function assertSafeCleanPath(repoRoot, rawDir, { throwOnError = false } = {}) {
  const reject = (msg) => {
    if (throwOnError) throw new Error(msg);
    fail(msg);
  };
  const cleaned = rawDir.trim().replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').replace(/^\/+|\/+$/g, '');
  if (!cleaned || cleaned === '.' || cleaned === '..' || hasGitSegment(cleaned)) {
    reject(`Refusing unsafe --clean directory: "${rawDir}".`);
  }
  if (isAbsolute(rawDir.trim())) {
    reject(`Refusing absolute --clean path: "${rawDir}". Use a repo-relative path.`);
  }

  const realRoot = canonicalPath(repoRoot);
  const abs = resolve(realRoot, cleaned);
  const rel = relative(realRoot, abs).replace(/\\/g, '/');
  if (!rel || rel.startsWith('..') || isAbsolute(rel) || hasGitSegment(rel)) {
    reject(`Refusing --clean path outside repository root: "${rawDir}".`);
  }

  // Walk every segment from realRoot down to abs and forbid symlinks at any level (including broken symlinks).
  const segments = rel.split('/').filter(Boolean);
  let cursor = realRoot;
  let leafStat = null;
  let canonicalRel = rel;
  for (let idx = 0; idx < segments.length; idx++) {
    cursor = join(cursor, segments[idx]);
    let lst = null;
    try {
      lst = lstatSync(cursor);
    } catch {
      break;
    }
    if (lst.isSymbolicLink()) {
      reject(`Refusing --clean "${rawDir}": path component "${relative(realRoot, cursor).replace(/\\/g, '/')}" is a symlink.`);
    }
    const realCur = canonicalPath(cursor);
    const relReal = relative(realRoot, realCur).replace(/\\/g, '/');
    if (!relReal || relReal.startsWith('..') || isAbsolute(relReal) || hasGitSegment(relReal)) {
      reject(`Refusing --clean "${rawDir}": resolved real path escapes repository root or targets .git.`);
    }
    if (idx === segments.length - 1) {
      leafStat = lst;
      canonicalRel = relReal;
    }
  }

  if (leafStat && !leafStat.isDirectory()) {
    reject(`Refusing --clean "${rawDir}": target is not a directory.`);
  }

  const trackedFile = findTrackedFileUnder(repoRoot, canonicalRel) || findTrackedFileUnder(repoRoot, rel);
  if (trackedFile) {
    reject(
      `Refusing --clean "${canonicalRel}": directory contains git-tracked files (${trackedFile}). Only untracked build artifacts may be cleaned.`
    );
  }

  if (leafStat && leafStat.isDirectory()) {
    const nestedLink = findNestedSymlink(resolve(realRoot, canonicalRel), realRoot);
    if (nestedLink) {
      reject(`Refusing --clean "${rawDir}": contains nested symlink "${nestedLink}".`);
    }
  }
  return canonicalRel;
}

function validateCleanDirs(repoRoot, rawDirs) {
  const normalized = [];
  for (const raw of rawDirs) {
    const rel = assertSafeCleanPath(repoRoot, raw);
    if (!normalized.includes(rel)) normalized.push(rel);
  }
  return normalized;
}

function cleanBuildDirs(repoRoot, cleanDirs, opts = {}) {
  const realRoot = canonicalPath(repoRoot);
  for (const rel of cleanDirs) {
    const safeRel = assertSafeCleanPath(repoRoot, rel, opts);
    const abs = resolve(realRoot, safeRel);
    if (existsSync(abs)) {
      // Double-check leaf is a real directory right before deletion
      const lst = lstatSync(abs);
      if (lst.isSymbolicLink() || !lst.isDirectory()) {
        const msg = `Refusing to clean non-directory or symlink "${safeRel}".`;
        if (opts.throwOnError) throw new Error(msg);
        fail(msg);
      }
      rmSync(abs, { recursive: true, force: true });
    }
  }
}

function matchesExtraProtect(normalizedFile, extraProtects) {
  const cmpFile = IS_CASE_INSENSITIVE_FS ? normalizedFile.toLowerCase() : normalizedFile;
  for (const raw of extraProtects) {
    const pat = raw.trim().replace(/\\/g, '/').replace(/^\/+/, '').replace(/^(?:\.\/)+/, '').replace(/\/+$/, '');
    if (!pat) continue;
    const cmpPat = IS_CASE_INSENSITIVE_FS ? pat.toLowerCase() : pat;
    if (cmpFile === cmpPat || cmpFile.startsWith(`${cmpPat}/`) || cmpFile.endsWith(`/${cmpPat}`)) {
      return true;
    }
  }
  return false;
}

function isProtectedPath(file, extraProtects = [], scanRoot = null, repoRoot = null) {
  const norm = normalizeRelPath(file);
  if (!norm) return false;
  const candidates = [norm];
  if (scanRoot && repoRoot && canonicalPath(scanRoot) !== canonicalPath(repoRoot)) {
    const repoRel = toRepoRelPath(scanRoot, repoRoot, norm);
    if (repoRel && repoRel !== norm) candidates.push(repoRel);
  }
  return candidates.some(
    (c) => PROTECTED_PATTERNS.some((re) => re.test(c)) || matchesExtraProtect(c, extraProtects)
  );
}

function findProtectedViolations(files, extraProtects = []) {
  return files.filter((file) => isProtectedPath(file, extraProtects));
}

function verifyBackupIntegrity(dst, expectedSize) {
  try {
    const dstStat = lstatSync(dst);
    if (expectedSize !== null) {
      return dstStat.isFile() && dstStat.size === expectedSize;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Safe rollback: backs up untracked AND newly staged (`A `) files into a verified
 * recovery folder inside `.git/provedead-backups/<timestamp>/` BEFORE running
 * `git reset --hard <sha>`. If backup fails for any file that would collide with `<sha>`,
 * `git reset --hard` is skipped so user data is never silently overwritten.
 */
function safeRevertTo(repoRoot, sha) {
  const { untracked, stagedNew } = getWorkingTreeEntries(repoRoot);
  const toBackup = Array.from(new Set([...untracked, ...stagedNew])).sort();
  let backupDir = null;
  const backedUp = [];
  const failedBackups = [];

  if (toBackup.length > 0) {
    const stamp = `${makeTimestamp()}-${process.pid}`;
    backupDir = getGitPath(repoRoot, `provedead-backups/${stamp}`);
    let dirReady = false;
    let dirErrMsg = '';
    try {
      mkdirSync(backupDir, { recursive: true });
      dirReady = true;
    } catch (err) {
      dirErrMsg = err instanceof Error ? err.message : String(err);
    }

    for (const rel of toBackup) {
      const src = resolve(repoRoot, rel);
      let srcStat;
      try {
        srcStat = lstatSync(src);
      } catch {
        continue;
      }

      if (!dirReady) {
        failedBackups.push({ file: rel, error: `Could not create backup directory: ${dirErrMsg}` });
        continue;
      }

      const expectedSize = srcStat.isFile() ? srcStat.size : null;
      const dst = resolve(backupDir, rel);
      let moved = false;
      try {
        mkdirSync(dirname(dst), { recursive: true });
        renameSync(src, dst);
        moved = true;
        if (!verifyBackupIntegrity(dst, expectedSize)) {
          failedBackups.push({ file: rel, error: 'Backup integrity check failed after move.' });
          backedUp.push(rel);
        } else {
          backedUp.push(rel);
        }
      } catch (renameErr) {
        if (moved) {
          failedBackups.push({ file: rel, error: renameErr instanceof Error ? renameErr.message : String(renameErr) });
          continue;
        }
        // Cross-device or lock fallback: copy -> verify integrity -> ONLY THEN remove original.
        try {
          mkdirSync(dirname(dst), { recursive: true });
          cpSync(src, dst, { recursive: true, force: true });
          if (!verifyBackupIntegrity(dst, expectedSize)) {
            throw new Error('Backup copy integrity verification failed (size mismatch or missing).');
          }
          rmSync(src, { recursive: true, force: true });
          backedUp.push(rel);
        } catch (copyErr) {
          // CRITICAL: Never delete `src` when backup fails! Leave original file intact.
          const msg = copyErr instanceof Error ? copyErr.message : String(renameErr);
          failedBackups.push({ file: rel, error: msg });
        }
      }
    }
  }

  // Check whether any failed-backup file is a staged-new (`A `) entry (which `git reset --hard`
  // would unconditionally unlink!) OR collides with a path/prefix in `sha`.
  let resetCollision = false;
  if (failedBackups.length > 0) {
    const stagedNewSet = new Set(stagedNew.map((p) => (IS_CASE_INSENSITIVE_FS ? p.toLowerCase() : p)));
    for (const fb of failedBackups) {
      const cmp = IS_CASE_INSENSITIVE_FS ? fb.file.toLowerCase() : fb.file;
      if (stagedNewSet.has(cmp)) {
        resetCollision = true;
        break;
      }
    }
    if (!resetCollision) {
      try {
        const treeFiles = gitRaw(['--literal-pathspecs', 'ls-tree', '-r', '--name-only', '-z', sha], repoRoot)
          .split('\0')
          .filter(Boolean)
          .map((p) => (IS_CASE_INSENSITIVE_FS ? p.toLowerCase() : p));
        for (const fb of failedBackups) {
          const cmp = IS_CASE_INSENSITIVE_FS ? fb.file.toLowerCase() : fb.file;
          if (
            treeFiles.some(
              (tf) => tf === cmp || tf.startsWith(`${cmp}/`) || cmp.startsWith(`${tf}/`)
            )
          ) {
            resetCollision = true;
            break;
          }
        }
      } catch {
        resetCollision = true;
      }
    }
  }

  let resetErr = null;
  if (!resetCollision) {
    try {
      git(['reset', '--hard', sha], repoRoot);
    } catch (err) {
      resetErr = err instanceof Error ? err.message : String(err);
    }
  }

  // Only prune empty leftover untracked directories when ZERO untracked files remain and ZERO backups failed.
  if (failedBackups.length === 0 && !resetErr) {
    try {
      const remaining = getWorkingTreeEntries(repoRoot).untracked;
      if (remaining.length === 0) {
        git(['clean', '-fd'], repoRoot);
      }
    } catch {
      // verified below via postEntries
    }
  }

  // Post-rollback verification: never report rollback succeeded without checking HEAD & working tree.
  let postHead = '';
  let postEntries = { all: [], untracked: [], stagedNew: [], tracked: [] };
  try {
    postHead = git(['rev-parse', 'HEAD'], repoRoot);
    postEntries = getWorkingTreeEntries(repoRoot);
  } catch {
    // leave empty -> rollbackVerified will be false
  }
  const headMatches = postHead === sha;
  const trackedClean = postEntries.tracked.length === 0;
  const untrackedClean = postEntries.untracked.length === 0;
  const rollbackVerified =
    !resetCollision && !resetErr && headMatches && trackedClean && failedBackups.length === 0 && untrackedClean;

  return {
    backupDir: backedUp.length > 0 ? backupDir : null,
    backedUp,
    failedBackups,
    rollbackVerified,
    headMatches,
    trackedClean,
    untrackedClean,
    remainingTracked: postEntries.tracked,
    remainingUntracked: postEntries.untracked
  };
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

const ALLOWED_FLAGS_BY_CMD = {
  scan: new Set(['help', 'version', 'json', 'no-cache', 'diff', 'mode', 'verify', 'clean', 'protect', 'timeout']),
  init: new Set(['help', 'version', 'mode', 'verify', 'clean', 'protect', 'timeout', 'allow-detached']),
  'commit-cut': new Set(['help', 'version', 'reason', 'target', 'files', 'confidence']),
  skip: new Set(['help', 'version', 'target', 'reason']),
  status: new Set(['help', 'version']),
  receipt: new Set(['help', 'version', 'json', 'close', 'no-history']),
  board: new Set(['help', 'version', 'input', 'out', 'no-open']),
  abort: new Set(['help', 'version'])
};

const BOOLEAN_FLAGS = new Set([
  'help',
  'version',
  'json',
  'no-cache',
  'allow-detached',
  'close',
  'no-history',
  'no-open'
]);

const OPTIONAL_VALUE_FLAGS = new Set(['diff']);

function parseFlags(argv) {
  const flags = {};
  const addFlag = (key, val) => {
    if (BOOLEAN_FLAGS.has(key) && key in flags) {
      fail(`Flag "--${key}" cannot be specified more than once.`, 2);
    }
    if (key in flags) {
      flags[key] = Array.isArray(flags[key]) ? [...flags[key], val] : [flags[key], val];
    } else {
      flags[key] = val;
    }
  };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '-h' || token === '--help') {
      flags.help = true;
    } else if (token === '-v' || token === '--version') {
      flags.version = true;
    } else if (token.startsWith('--')) {
      const body = token.slice(2);
      const eqIdx = body.indexOf('=');
      if (eqIdx !== -1) {
        const key = body.slice(0, eqIdx);
        const rawVal = body.slice(eqIdx + 1);
        if (BOOLEAN_FLAGS.has(key)) {
          const lower = rawVal.trim().toLowerCase();
          if (lower === 'true' || lower === '1') addFlag(key, true);
          else if (lower === 'false' || lower === '0') addFlag(key, false);
          else fail(`Invalid boolean value "${rawVal}" for flag "--${key}".`, 2);
        } else {
          addFlag(key, rawVal);
        }
      } else if (BOOLEAN_FLAGS.has(body)) {
        addFlag(body, true);
      } else if (OPTIONAL_VALUE_FLAGS.has(body)) {
        const next = argv[i + 1];
        if (next === undefined || next.startsWith('--') || next === '-h' || next === '-v') {
          addFlag(body, true);
        } else {
          i += 1;
          addFlag(body, next);
        }
      } else {
        const next = argv[i + 1];
        if (next === undefined || next.startsWith('--') || next === '-h' || next === '-v') {
          fail(`Flag "--${body}" requires a value.`, 2);
        }
        i += 1;
        addFlag(body, next);
      }
    } else if (token.startsWith('-') && token.length > 1) {
      fail(`Unknown short flag "${token}". Run with --help for usage.`, 2);
    }
  }
  return flags;
}

function assertAllowedFlags(cmd, flags) {
  const allowed = ALLOWED_FLAGS_BY_CMD[cmd];
  if (!allowed) return;
  for (const key of Object.keys(flags)) {
    if (!allowed.has(key)) {
      fail(`Unknown flag "--${key}" for command "${cmd}". Run with --help for usage.`, 2);
    }
  }
}

function shellQuoteIfNeeded(arg) {
  const s = String(arg ?? '');
  if (!s || /^[A-Za-z0-9_./:-]+$/.test(s)) return s;
  return `'${s.replace(/'/g, `'\\''`)}'`;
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
  return [`git checkout ${shellQuoteIfNeeded(target)}`, `git branch -D ${shellQuoteIfNeeded(session.cutBranch)}`];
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

// --- Read-only multi-language `scan` (JS/TS, Python, Go, Rust; local binaries only) ---

function collectTextFiles(dir, exts, out = []) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (
      name === 'node_modules' ||
      name === '.git' ||
      name === 'dist' ||
      name === 'build' ||
      name === '.next' ||
      name === 'target' ||
      name === '.venv' ||
      name === 'venv' ||
      name === '__pycache__'
    ) {
      continue;
    }
    const full = join(dir, name);
    let lst;
    try {
      lst = lstatSync(full);
    } catch {
      continue;
    }
    if (lst.isSymbolicLink()) continue;
    if (lst.isDirectory()) {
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

function commandExists(cmd) {
  const checker = process.platform === 'win32' ? 'where' : 'which';
  const res = spawnSync(checker, [cmd], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  return res.status === 0;
}

function stripAnsi(str) {
  // eslint-disable-next-line no-control-regex
  return str.replace(/\x1b\[[0-9;]*m/g, '');
}

function tailLines(text, maxLines = 40) {
  const raw = String(text ?? '').trim();
  if (!raw) return '';
  const lines = raw.split(/\r?\n/);
  if (lines.length <= maxLines) return raw;
  return `(... ${lines.length - maxLines} earlier line(s) omitted ...)\n${lines.slice(-maxLines).join('\n')}`;
}

const JS_TS_EXTS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];
const BINARY_EXT_RE = /\.(png|jpe?g|gif|webp|ico|svg|woff2?|ttf|eot|pdf|zip|tar|gz|mp4|mp3|wav|lockb)$/i;
const SKIP_SCAN_DIR_RE = /(^|\/)(node_modules|\.git|dist|build|\.next|out|coverage|vendor|\.venv|venv|__pycache__|target)(\/|$)/i;
const TEST_OR_CONFIG_FILE_RE =
  /(^|\/)(tests?|__tests__|__snapshots__|fixtures?|(?:[a-z0-9_-]*_)?migrations?|alembic)\/|(\.(test|spec|stories|d)\.[^/]+$)|(\.(config)\.[^/]+$)|(^|\/)(test_[^/]+\.py|[^/]+_test\.(py|go)|conftest\.py|\.[^/]+\.(?:js|cjs|mjs|ts)|\.?storybook\/(?:main|preview|manager)\.[^/]+|knip\.[^/]+|knexfile\.[^/]+)$/i;

function listTrackedFilesInDir(scanRoot) {
  try {
    const out = gitRaw(['ls-files', '-z'], scanRoot);
    if (!out) return [];
    return out
      .split('\0')
      .map((s) => s.replace(/\\/g, '/'))
      .filter((rel) => rel && !SKIP_SCAN_DIR_RE.test(rel) && existsSync(resolve(scanRoot, rel)));
  } catch {
    return collectTextFiles(scanRoot, [...JS_TS_EXTS, '.json', '.yaml', '.yml', '.md', '.sh', '.py', '.go', '.rs']).map(
      (abs) => relative(scanRoot, abs).replace(/\\/g, '/')
    );
  }
}

const REGEX_PREFIX_WORDS = new Set([
  'return',
  'throw',
  'case',
  'default',
  'in',
  'of',
  'typeof',
  'void',
  'delete',
  'await',
  'yield',
  'new',
  'else',
  'do',
  'instanceof'
]);

const CONTROL_PAREN_WORDS = new Set(['if', 'while', 'for', 'with']);

function lexJsSource(source) {
  const len = source.length;
  let out = '';
  let code = '';
  let i = 0;
  let lastSig = '';
  let lastWord = '';
  let prevWord = '';
  let canRegexAfterParen = false;
  const parenControlStack = [];
  const templateBraceDepths = [];

  const canStartRegex = () => {
    if (!lastSig) return true;
    if (lastSig === ')' && canRegexAfterParen) return true;
    if ('(,=:[!&|?;{}+-*%^~<>'.includes(lastSig)) return true;
    if (REGEX_PREFIX_WORDS.has(lastWord)) return true;
    return false;
  };

  const scanTemplateBody = () => {
    while (i < len) {
      const ch = source[i];
      if (ch === '\\' && source[i + 1] === '\r' && source[i + 2] === '\n') {
        out += '\\\r\n';
        code += ' \r\n';
        i += 3;
        continue;
      }
      if (ch === '\\' && i + 1 < len) {
        const nxt = source[i + 1];
        out += ch + nxt;
        code += nxt === '\n' ? ' \n' : '  ';
        i += 2;
        continue;
      }
      if (ch === '`') {
        out += ch;
        code += ch;
        i += 1;
        lastSig = '`';
        prevWord = lastWord;
        lastWord = '';
        canRegexAfterParen = false;
        return;
      }
      if (ch === '$' && source[i + 1] === '{') {
        out += '${';
        code += '${';
        i += 2;
        lastSig = '{';
        prevWord = lastWord;
        lastWord = '';
        canRegexAfterParen = false;
        templateBraceDepths.push(0);
        return;
      }
      out += ch;
      code += ch === '\n' ? '\n' : ' ';
      i += 1;
    }
  };

  while (i < len) {
    const ch = source[i];
    const next = source[i + 1];

    // Single- or double-quoted string literal (handles CRLF line continuations)
    if (ch === "'" || ch === '"') {
      const quote = ch;
      const quoteStart = i;
      const codeStart = code.length;
      out += ch;
      code += ch;
      i += 1;
      let closed = false;
      while (i < len) {
        const c = source[i];
        if (c === '\\' && source[i + 1] === '\r' && source[i + 2] === '\n') {
          out += '\\\r\n';
          code += ' \r\n';
          i += 3;
          continue;
        }
        if (c === '\\' && i + 1 < len) {
          const nxt = source[i + 1];
          out += c + nxt;
          code += nxt === '\n' ? ' \n' : '  ';
          i += 2;
          continue;
        }
        out += c;
        code += c === quote || c === '\n' ? c : ' ';
        i += 1;
        if (c === quote) {
          closed = true;
          break;
        }
        if (c === '\n') break;
      }
      if (!closed) {
        // A JS string cannot span a raw newline, so an unclosed quote is not a string at all
        // (e.g. the apostrophe in JSX text `<p>Don't</p>`). Unmask that span in `codeOnly` so
        // declarations later on the same line are still seen. Every source char maps to exactly
        // one `code` char here, so lengths (and line numbers) stay identical. `stripped` keeps
        // its previous behavior so reference lookups are unchanged.
        code = code.slice(0, codeStart) + ' ' + source.slice(quoteStart + 1, i);
      }
      lastSig = quote;
      prevWord = lastWord;
      lastWord = '';
      canRegexAfterParen = false;
      continue;
    }

    // Template literal
    if (ch === '`') {
      out += ch;
      code += ch;
      i += 1;
      scanTemplateBody();
      continue;
    }

    // Track braces inside template literal `${ ... }`
    if (templateBraceDepths.length > 0) {
      if (ch === '{') {
        templateBraceDepths[templateBraceDepths.length - 1] += 1;
      } else if (ch === '}') {
        if (templateBraceDepths[templateBraceDepths.length - 1] === 0) {
          templateBraceDepths.pop();
          out += '}';
          code += '}';
          i += 1;
          scanTemplateBody();
          continue;
        }
        templateBraceDepths[templateBraceDepths.length - 1] -= 1;
      }
    }

    // Line comment `// ...` (preserve newline)
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < len && source[i] !== '\n') i += 1;
      continue;
    }

    // Block comment `/* ... */` (preserve newlines so line numbers remain exact)
    if (ch === '/' && next === '*') {
      out += ' ';
      code += ' ';
      i += 2;
      while (i < len) {
        if (source[i] === '*' && source[i + 1] === '/') {
          i += 2;
          break;
        }
        if (source[i] === '\n') {
          out += '\n';
          code += '\n';
        }
        i += 1;
      }
      continue;
    }

    // Regex literal `/.../flags` (never treat JSX closing `</Tag>`, `</>` or self-closing `/>` as regex)
    if (ch === '/' && next && next !== '/' && next !== '*' && next !== '>' && source[i - 1] !== '<' && canStartRegex()) {
      out += ch;
      code += ch;
      i += 1;
      let inClass = false;
      while (i < len) {
        const c = source[i];
        if (c === '\\' && i + 1 < len) {
          const nxt = source[i + 1];
          out += c + nxt;
          code += nxt === '\n' ? ' \n' : '  ';
          i += 2;
          continue;
        }
        if (c === '[') inClass = true;
        else if (c === ']') inClass = false;
        out += c;
        const closing = (c === '/' && !inClass) || c === '\n';
        code += closing ? c : ' ';
        i += 1;
        if (closing) break;
      }
      lastSig = '/';
      prevWord = lastWord;
      lastWord = '';
      canRegexAfterParen = false;
      continue;
    }

    // Identifiers (property names after `.` like `obj.in` are NOT keyword regex prefixes)
    if (/[A-Za-z_$]/.test(ch)) {
      let word = ch;
      i += 1;
      while (i < len && /[A-Za-z0-9_$]/.test(source[i])) {
        word += source[i];
        i += 1;
      }
      out += word;
      code += word;
      const isMemberProp = lastSig === '.';
      prevWord = lastWord;
      lastWord = isMemberProp ? '' : word;
      lastSig = word[word.length - 1];
      canRegexAfterParen = false;
      continue;
    }

    out += ch;
    code += ch;
    if (!/\s/.test(ch)) {
      if (ch === '(') {
        const isControlParen =
          CONTROL_PAREN_WORDS.has(lastWord) || (lastWord === 'await' && prevWord === 'for');
        parenControlStack.push(isControlParen);
        canRegexAfterParen = false;
      } else if (ch === ')') {
        canRegexAfterParen = Boolean(parenControlStack.pop());
      } else {
        canRegexAfterParen = false;
      }
      lastSig = ch;
      prevWord = lastWord;
      lastWord = '';
    }
    i += 1;
  }

  return { stripped: out, codeOnly: code };
}

function stripJsComments(source) {
  return lexJsSource(source).stripped;
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function identifierRegex(name, flags = '') {
  return new RegExp(`(?<![A-Za-z0-9_$])${escapeRegExp(name)}(?![A-Za-z0-9_$])`, flags);
}

function lineNumberAt(text, index) {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i++) {
    if (text.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

function parsePackageEntryHints(pkgObj, includeScripts = true) {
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

const PKG_ROOT_PREFIX_RE = /^(?:(?:dist|build|lib|es|es6|esm|cjs|types|out|src)\/)+/i;
const PKG_EXT_RE = /\.(?:[mc]?[jt]sx?|d\.[mc]?ts)$/i;

function normalizePkgComparable(relPath) {
  return String(relPath ?? '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^(?:\.\/)+/, '')
    .replace(PKG_ROOT_PREFIX_RE, '')
    .replace(PKG_EXT_RE, '');
}

function matchesComparablePattern(patternComparable, targetComparable) {
  if (!patternComparable || !targetComparable) return false;
  if (patternComparable === targetComparable) return true;
  if (patternComparable.includes('*')) {
    // Collapse runs of `*` (`**`, `**/*`) into one `.+` so adjacent wildcards cannot backtrack catastrophically.
    const regexStr = `^${patternComparable.split(/\*+/).map(escapeRegExp).join('.+')}$`;
    return new RegExp(regexStr).test(targetComparable);
  }
  return false;
}

// Splits the body of an object literal (starting right after its `{`) into top-level entries.
// Expects `codeOnly` text, where string/template/regex bodies are already masked, so only
// real `{[(` / `)]}` brackets affect depth.
function splitTopLevelObjectEntries(text, start) {
  const parts = [];
  let depth = 0;
  let current = '';
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '{' || ch === '[' || ch === '(') {
      // Brackets never belong to a key: `method() {}` must read as `method`, not `method)`.
      if (depth === 0) current += ' ';
      depth += 1;
      continue;
    }
    if (ch === '}' || ch === ']' || ch === ')') {
      if (depth === 0) {
        parts.push(current);
        return parts;
      }
      depth -= 1;
      continue;
    }
    if (ch === ',' && depth === 0) {
      parts.push(current);
      current = '';
      continue;
    }
    // Only depth-0 text matters: an entry's key always sits before any nested bracket.
    if (depth === 0) current += ch;
  }
  parts.push(current);
  return parts;
}

function joinScriptCwd(cwd, dir) {
  const next = posix.normalize(posix.join(cwd, String(dir).replace(/\\/g, '/')));
  return next === '.' ? '' : next.replace(/\/$/, '');
}

function matchesPkgEntries(rel, entries) {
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

function isPackagedFile(rel, pkgObj) {
  if (!Array.isArray(pkgObj?.files)) return false;
  for (const raw of pkgObj.files) {
    const entry = String(raw).trim().replace(/\\/g, '/').replace(/^\.\//, '');
    if (!entry || entry.startsWith('!')) continue;
    const trimmed = entry.replace(/\/+$/, '');
    if (rel === trimmed || rel.startsWith(`${trimmed}/`)) return true;
  }
  return false;
}

function resolveRelativeModule(scanRoot, fromRel, spec, codeFileSet) {
  if (!spec || (spec !== '.' && spec !== '..' && !spec.startsWith('./') && !spec.startsWith('../'))) return null;
  const fromDir = dirname(resolve(scanRoot, fromRel));
  const rawTarget = resolve(fromDir, spec);
  const relRaw = relative(scanRoot, rawTarget).replace(/\\/g, '/');
  if (relRaw.startsWith('..')) return null;
  if (relRaw && codeFileSet.has(relRaw)) return relRaw;
  if (!relRaw || relRaw === '.') {
    for (const idx of ['index.ts', 'index.tsx', 'index.mts', 'index.cts', 'index.js', 'index.jsx', 'index.mjs', 'index.cjs']) {
      if (codeFileSet.has(idx)) return idx;
    }
    return null;
  }
  const noExt = relRaw.replace(/\.(js|jsx|mjs|cjs|ts|tsx|mts|cts)$/, '');
  const tryExts = [
    '.ts',
    '.tsx',
    '.mts',
    '.cts',
    '.js',
    '.jsx',
    '.mjs',
    '.cjs',
    '/index.ts',
    '/index.tsx',
    '/index.mts',
    '/index.cts',
    '/index.js',
    '/index.jsx',
    '/index.mjs',
    '/index.cjs'
  ];
  for (const ext of tryExts) {
    const cand = `${noExt}${ext}`;
    if (codeFileSet.has(cand)) return cand;
  }
  return null;
}

function findStronglyConnectedComponents(nodes, adjMap) {
  let index = 0;
  const indices = new Map();
  const lowlink = new Map();
  const onStack = new Set();
  const stack = [];
  const sccs = [];

  function strongConnect(v) {
    indices.set(v, index);
    lowlink.set(v, index);
    index += 1;
    stack.push(v);
    onStack.add(v);

    for (const w of adjMap.get(v) ?? []) {
      if (!indices.has(w)) {
        strongConnect(w);
        lowlink.set(v, Math.min(lowlink.get(v), lowlink.get(w)));
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v), indices.get(w)));
      }
    }

    if (lowlink.get(v) === indices.get(v)) {
      const comp = [];
      let w;
      do {
        w = stack.pop();
        onStack.delete(w);
        comp.push(w);
      } while (w !== v);
      sccs.push(comp);
    }
  }

  for (const n of nodes) {
    if (!indices.has(n)) strongConnect(n);
  }
  return sccs;
}

/**
 * Built-in zero-dependency JS/TS static fallback scanner.
 * Activates automatically when neither local knip nor local eslint is installed,
 * scanning all git-tracked JS/TS files across the repository (no hardcoded `src/` required),
 * including Tarjan SCC detection for isolated mutual dead cycles (A <-> B).
 */
function scanJsBuiltIn(
  scanRoot,
  trackedFiles,
  textMap,
  srcRecords,
  jsImportGraph,
  trapIndex,
  pkgObj,
  pkgRaw,
  configText,
  fileCandidates,
  exportCandidates,
  lintFindings,
  isProtected = () => false
) {
  const nonTestCode = srcRecords.filter((r) => !TEST_OR_CONFIG_FILE_RE.test(r.rel) && !isProtected(r.rel));
  const strippedByRel = new Map(srcRecords.map((r) => [r.rel, r.stripped]));
  const allPkgEntries = parsePackageEntryHints(pkgObj, true);
  const publicPkgEntries = parsePackageEntryHints(pkgObj, false);
  const dynamicLookup = trapIndex.hasDynamicLookup;
  const flaggedFiles = new Set();

  const matchesPkgEntry = (rel) => matchesPkgEntries(rel, allPkgEntries);
  const matchesPublicPkgEntry = (rel) => matchesPkgEntries(rel, publicPkgEntries);

  // 1a. Orphan file check across resolved import graph AND ALL tracked text files
  //     (using comment-stripped JS/TS code so commented-out imports never hide dead files)
  for (const rec of nonTestCode) {
    const rel = rec.rel;
    const base = basename(rel);
    const stem = base.replace(/\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/, '');
    const escStem = escapeRegExp(stem);
    const stemRefRe = stem.length >= 2 ? new RegExp(`['"\`/]${escStem}(?:\\.[a-z0-9]+)?(?=['"\`/?#\\s]|$)`) : null;

    let hasRuntimeRef = matchesPkgEntry(rel) || (jsImportGraph.importedByMap.get(rel)?.size ?? 0) > 0;
    const docRefs = [];

    if (!hasRuntimeRef) {
      for (const [other, content] of textMap.entries()) {
        if (other === rel) continue;
        const searchable = strippedByRel.get(other) ?? content;
        const matched =
          other === 'package.json'
            ? searchable.includes(rel)
            : searchable.includes(rel) ||
              searchable.includes(base) ||
              (stemRefRe !== null && stemRefRe.test(searchable));
        if (!matched) continue;
        if (other.endsWith('.md') || other.startsWith('docs/')) {
          docRefs.push(other);
        } else {
          hasRuntimeRef = true;
          break;
        }
      }
    }

    if (!hasRuntimeRef) {
      const hints = detectJsTrapHints(scanRoot, rel, trapIndex, pkgRaw, configText, allPkgEntries);
      if (docRefs.length > 0) {
        hints.push(`Referenced in documentation (${docRefs.slice(0, 2).join(', ')}) — possible manual CLI or release script`);
      }
      if (isPackagedFile(rel, pkgObj)) {
        hints.push('Included in package.json "files" — may be shipped as a standalone hook/plugin/CLI');
      }
      flaggedFiles.add(rel);
      const hasDirectTrap = hints.some((h) => !GLOBAL_DYNAMIC_HINT_RE.test(h));
      fileCandidates.push({
        file: rel,
        classification: hasDirectTrap ? 'likely-trap' : hints.length > 0 ? 'needs-review' : 'candidate-dead',
        hints
      });
    }
  }

  // 1b. Isolated mutual dead-cycle detection via Tarjan SCC (catches A <-> B with 0 external callers)
  // Reuse precomputed jsImportGraph.importsMap instead of re-stripping and re-parsing every module.
  const nonTestSet = new Set(nonTestCode.map((r) => r.rel));
  const nonTestNodes = nonTestCode.map((r) => r.rel);
  const nonTestAdj = new Map();
  for (const rel of nonTestNodes) {
    nonTestAdj.set(
      rel,
      Array.from(jsImportGraph.importsMap.get(rel) ?? []).filter((t) => nonTestSet.has(t))
    );
  }

  const sccs = findStronglyConnectedComponents(nonTestNodes, nonTestAdj);
  for (const comp of sccs) {
    if (comp.length < 2) continue;
    const compSet = new Set(comp);

    // A cycle component is isolated ONLY if ZERO files outside `comp` reference any member
    // (including via barrel index.ts imports!), and ZERO members are entrypoints, packaged files,
    // shebang CLIs, or direct trap targets.
    let hasExternalCaller = false;
    const globalHints = new Set();
    for (const rel of comp) {
      if (flaggedFiles.has(rel)) {
        hasExternalCaller = true;
        break;
      }
      for (const caller of jsImportGraph.importedByMap.get(rel) ?? []) {
        if (!compSet.has(caller)) {
          hasExternalCaller = true;
          break;
        }
      }
      if (hasExternalCaller) break;
      const contentSelf = textMap.get(rel) ?? '';
      if (matchesPkgEntry(rel) || isPackagedFile(rel, pkgObj) || contentSelf.startsWith('#!')) {
        hasExternalCaller = true;
        break;
      }
      const trapHints = detectJsTrapHints(scanRoot, rel, trapIndex, pkgRaw, configText, allPkgEntries);
      const directTraps = trapHints.filter((h) => !GLOBAL_DYNAMIC_HINT_RE.test(h));
      if (directTraps.length > 0) {
        hasExternalCaller = true;
        break;
      }
      for (const gh of trapHints) globalHints.add(gh);
      const base = basename(rel);
      const stem = base.replace(/\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/, '');
      const stemRefRe = stem.length >= 2 ? new RegExp(`['"\`/]${escapeRegExp(stem)}(?:\\.[a-z0-9]+)?(?=['"\`/?#\\s]|$)`) : null;
      for (const [other, oc] of textMap.entries()) {
        if (compSet.has(other)) continue;
        const searchable = strippedByRel.get(other) ?? oc;
        const matchedOther =
          other === 'package.json'
            ? searchable.includes(rel)
            : searchable.includes(rel) ||
              searchable.includes(base) ||
              (stemRefRe !== null && stemRefRe.test(searchable));
        if (matchedOther) {
          hasExternalCaller = true;
          break;
        }
      }
      if (hasExternalCaller) break;
    }

    if (!hasExternalCaller) {
      const sorted = [...comp].sort();
      for (const rel of sorted) {
        flaggedFiles.add(rel);
        const peers = sorted.filter((p) => p !== rel).join(', ');
        const hints = [`Isolated mutual cycle with ${peers} (0 external references)`, ...globalHints];
        fileCandidates.push({
          file: rel,
          classification: globalHints.size > 0 ? 'needs-review' : 'candidate-dead',
          hints
        });
      }
    }
  }

  // 2. Unused exports, unused imports, and unused top-level local functions
  // Extract declarations from `codeOnly` (string/template/regex literal bodies masked) so example code
  // inside template strings never triggers false findings, while keeping `stripped` for reference lookups.
  // Use `^[ \t]*` (not `^\s*`) so blank lines above a declaration never shift the reported line number.
  const exportDeclRe = /^[ \t]*export\s+(?:async\s+)?(?:function|const|let|var|class)\s+([A-Za-z_$][A-Za-z0-9_$]*)/gm;
  // Matches only the opening `{`; the object body is walked with brace depth so nested
  // `() => { ... }` / `{ a: { b } }` values never cut the key list short or leak inner keys.
  const cjsExportsRe = /module\.exports\s*=\s*\{/g;
  const importNamedRe = /^[ \t]*import\s+(?:type\s+)?\{([^}]+)\}\s+from\s+['"][^'"]+['"]/gm;
  const reqNamedRe = /^[ \t]*const\s+\{([^}]+)\}\s*=\s*require\(['"][^'"]+['"]\)/gm;
  const localFnRe = /^(?:async\s+)?function\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*\(/gm;

  for (const rec of nonTestCode) {
    const stripped = rec.stripped;
    const codeOnly = rec.codeOnly ?? stripped;

    // 2a. Unused runtime exports (only flag when 0 external refs AND 0 internal uses after declaration)
    const exportedSyms = new Map(); // name -> line
    const cjsExportedNames = new Set();
    exportDeclRe.lastIndex = 0;
    let m;
    while ((m = exportDeclRe.exec(codeOnly)) !== null) {
      exportedSyms.set(m[1], lineNumberAt(codeOnly, m.index));
    }
    cjsExportsRe.lastIndex = 0;
    while ((m = cjsExportsRe.exec(codeOnly)) !== null) {
      const baseLine = lineNumberAt(codeOnly, m.index);
      for (const part of splitTopLevelObjectEntries(codeOnly, m.index + m[0].length)) {
        const key = part
          .trim()
          .replace(/^(?:async\s+|get\s+|set\s+|\*\s*)/, '')
          .split(/[\s:(=]/)[0];
        if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key)) {
          cjsExportedNames.add(key);
          if (!exportedSyms.has(key)) {
            exportedSyms.set(key, baseLine);
          }
        }
      }
    }

    for (const [sym, line] of exportedSyms.entries()) {
      const wordRe = identifierRegex(sym);
      let externalRef = false;
      for (const [other, oc] of textMap.entries()) {
        if (other === rec.rel) continue;
        const searchable = strippedByRel.get(other) ?? oc;
        if (wordRe.test(searchable)) {
          externalRef = true;
          break;
        }
      }
      if (!externalRef) {
        const selfMatches = (stripped.match(identifierRegex(sym, 'g')) ?? []).length;
        const minSelf = cjsExportedNames.has(sym) ? 2 : 1;
        if (selfMatches <= minSelf) {
          const expHints = [];
          if (matchesPublicPkgEntry(rec.rel)) {
            expHints.push('Exported from package.json public entrypoint (verify external consumers)');
          }
          if (dynamicLookup) {
            expHints.push('Repo contains computed bracket property lookups');
          }
          const nsHint = dynamicNamespaceHint(trapIndex, rec.rel);
          if (nsHint) expHints.push(nsHint);
          exportCandidates.push({
            file: rec.rel,
            name: sym,
            line,
            kind: 'export',
            classification: nsHint ? 'likely-trap' : expHints.length > 0 ? 'verify-dynamic-lookup' : 'candidate-dead',
            hints: expHints
          });
        }
      }
    }

    // 2b. Unused named imports
    for (const re of [importNamedRe, reqNamedRe]) {
      re.lastIndex = 0;
      while ((m = re.exec(codeOnly)) !== null) {
        const line = lineNumberAt(codeOnly, m.index);
        const names = m[1]
          .split(',')
          .map((s) => s.trim().replace(/^type\s+/, ''))
          .filter(Boolean)
          .map((s) => {
            if (/\s+as\s+/.test(s)) return s.split(/\s+as\s+/)[1].trim();
            if (s.includes(':')) return s.split(':')[1].trim();
            return s;
          });
        for (const name of names) {
          if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) || name.startsWith('_')) continue;
          const count = (stripped.match(identifierRegex(name, 'g')) ?? []).length;
          if (count <= 1) {
            lintFindings.push({
              file: rec.rel,
              line,
              rule: 'builtin:unused-import',
              message: `'${name}' is imported but never used.`,
              hints: []
            });
          }
        }
      }
    }

    // 2c. Unused top-level local functions (not exported and never referenced in own file)
    localFnRe.lastIndex = 0;
    while ((m = localFnRe.exec(codeOnly)) !== null) {
      const name = m[1];
      if (exportedSyms.has(name) || name.startsWith('_')) continue;
      const count = (stripped.match(identifierRegex(name, 'g')) ?? []).length;
      if (count <= 1) {
        const line = lineNumberAt(codeOnly, m.index);
        lintFindings.push({
          file: rec.rel,
          line,
          rule: 'builtin:unused-local-fn',
          message: `Local function '${name}' appears unreferenced in this file.`,
          hints: []
        });
      }
    }
  }
}

const GLOBAL_DYNAMIC_HINT_RE = /import\.meta\.glob|require\.context/i;

function buildJsTrapIndex(scanRoot, srcRecords) {
  const workers = [];
  const dynImports = [];
  const globalDynamicCallers = [];
  let hasDynamicLookup = false;
  // module rel -> first caller rel that reads its namespace with a computed key (`ns[fnName]`)
  const dynamicNamespaceTargets = new Map();
  const codeFileSet = new Set(srcRecords.map((r) => r.rel));
  // Require template interpolation or string concatenation inside `[...]` so numeric `arr[i + 1]` is not treated as dynamic dispatch.
  const dynamicLookupRe = /\[[^\]]*(?:\$\{|['"`][^\]'"]*['"`]\s*\+|\+\s*['"`])/;
  // A key built first and used later: `const fnName = `apply${tier}Discount`; registry[fnName]`.
  const builtKeyRe = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:`[^`]*\$\{|['"][^'"\n]*['"]\s*\+|[A-Za-z_$][\w$.]*\s*\+\s*['"`])/g;
  // Namespace bindings whose exports can be reached by name at runtime.
  const namespaceBindingRes = [
    /import\s*\*\s*as\s+([A-Za-z_$][\w$]*)\s+from\s*['"]([^'"]+)['"]/g,
    /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*\(?\s*(?:await\s+)?import\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*require\s*\(\s*['"]([^'"]+)['"]\s*\)/g
  ];

  for (const rec of srcRecords) {
    if (TEST_OR_CONFIG_FILE_RE.test(rec.rel)) continue;
    const stripped = rec.stripped;
    if (!hasDynamicLookup && dynamicLookupRe.test(stripped)) {
      hasDynamicLookup = true;
    }
    if (!hasDynamicLookup) {
      for (const km of stripped.matchAll(builtKeyRe)) {
        if (new RegExp(`\\[\\s*${escapeRegExp(km[1])}\\s*\\]`).test(stripped)) {
          hasDynamicLookup = true;
          break;
        }
      }
    }
    for (const re of namespaceBindingRes) {
      for (const nm of stripped.matchAll(re)) {
        const target = resolveRelativeModule(scanRoot, rec.rel, nm[2], codeFileSet);
        if (!target || dynamicNamespaceTargets.has(target)) continue;
        // Computed key that is not a plain string/number literal: `ns[name]`, `ns?.[`a${b}`]`.
        const computedAccessRe = new RegExp(
          `(?<![\\w$.])${escapeRegExp(nm[1])}\\s*(?:\\?\\.)?\\[\\s*(?!['"][^'"\\]]*['"]\\s*\\])(?!\\d+\\s*\\])`
        );
        if (computedAccessRe.test(stripped)) dynamicNamespaceTargets.set(target, rec.rel);
      }
    }
    for (const m of stripped.matchAll(/new\s+Worker\s*\(\s*new\s+URL\s*\(\s*['"`]([^'"`]+)['"`]/g)) {
      workers.push({ rel: rec.rel, spec: m[1] });
    }
    for (const m of stripped.matchAll(/import\s*\(\s*`([^`]*\$\{[^}]+\}[^`]*)`\s*\)/g)) {
      const tpl = m[1];
      const callerDir = dirname(rec.rel);
      const placeholderPath = tpl.replace(/\$\{[^}]+\}/g, '__PROVEDEAD_DYN__');
      const rawDir = dirname(placeholderPath);
      const hasDynamicDirSegment = rawDir.includes('__PROVEDEAD_DYN__');
      let staticPrefix = rawDir;
      if (hasDynamicDirSegment) {
        const segs = rawDir.split('/');
        const idx = segs.findIndex((s) => s.includes('__PROVEDEAD_DYN__'));
        staticPrefix = idx > 0 ? segs.slice(0, idx).join('/') : '.';
      }
      const targetDir = resolve(scanRoot, callerDir, staticPrefix);
      const normRel = relative(scanRoot, targetDir).replace(/\\/g, '/');
      const normTargetDir = normRel === '' ? '.' : normRel;
      dynImports.push({ rel: rec.rel, tpl, normTargetDir, recursive: hasDynamicDirSegment });
    }
    if (/(?:import\.meta\.glob|require\.context)\s*\(/.test(stripped)) {
      globalDynamicCallers.push(rec.rel);
    }
  }
  return { workers, dynImports, globalDynamicCallers, hasDynamicLookup, dynamicNamespaceTargets };
}

// Exports of a module whose namespace is read with a computed key are reachable by name at runtime.
function dynamicNamespaceHint(trapIndex, rel) {
  const caller = trapIndex?.dynamicNamespaceTargets?.get(normalizeRelPath(rel));
  return caller ? `Module namespace read with a computed key in ${caller} (exports reachable by name at runtime)` : null;
}

function detectJsTrapHints(scanRoot, filePath, trapIndex, pkgRaw, configJsonText, pkgEntries = []) {
  const hints = [];
  const norm = filePath.replace(/\\/g, '/');
  const stem = basename(norm).replace(/\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/, '');
  const dir = dirname(norm);
  const escStem = escapeRegExp(stem);

  if (
    pkgRaw &&
    (matchesPkgEntries(norm, pkgEntries) ||
      (stem.length > 2 && stem !== 'index' && new RegExp(`["'/]${escStem}(?:\\.[a-z]+)?["']`).test(pkgRaw)))
  ) {
    hints.push('Referenced in package.json (possible exports/bin/main/scripts entrypoint)');
  }
  if (configJsonText && new RegExp(`["']${escStem}["']`).test(configJsonText)) {
    hints.push('Filename stem appears in config/*.json (possible config-driven dispatch)');
  }
  if (isNextJsConventionFile(norm)) {
    hints.push('Matches framework file-convention entrypoint (Next.js/App Router)');
  }
  if (isStorybookConventionFile(norm)) {
    hints.push('Matches framework file-convention entrypoint (Storybook)');
  }

  for (const w of trapIndex.workers) {
    if (w.rel === norm) continue;
    if (w.spec.includes(stem)) {
      hints.push(`Referenced via new Worker(new URL('${w.spec}')) in ${w.rel}`);
    }
  }
  for (const d of trapIndex.dynImports) {
    if (d.rel === norm) continue;
    const matchesTarget =
      d.normTargetDir === dir ||
      (d.recursive && (d.normTargetDir === '.' || dir.startsWith(`${d.normTargetDir}/`)));
    if (matchesTarget) {
      hints.push(`Dynamic template import(\`${d.tpl}\`) in ${d.rel} targets ${dir}/`);
    }
  }
  for (const callerRel of trapIndex.globalDynamicCallers) {
    if (callerRel === norm) continue;
    hints.push(`Caller ${callerRel} uses import.meta.glob or require.context`);
  }
  return Array.from(new Set(hints));
}

function isAnalyzerWorking(v) {
  return Boolean(v?.available && !v?.parseError && !v?.error && !v?.timedOut);
}

async function scanPython(scanRoot, analyzers, lintFindings, exportCandidates, isProtected = () => false) {
  const pyFiles = collectTextFiles(scanRoot, ['.py']);
  const corpus = pyFiles.map((f) => readFileSync(f, 'utf8')).join('\n');
  const hasDynamicImport = /importlib\.import_module|__import__/.test(corpus);

  if (commandExists('ruff')) {
    const res = await runVerifyCommand(['ruff', 'check', '--select', 'F401,F841', '--output-format', 'json', '.'], scanRoot, 60);
    analyzers.ruff = { available: true, exitCode: res.status };
    if (res.timedOut) {
      analyzers.ruff.timedOut = true;
      analyzers.ruff.error = true;
    } else if (res.status >= 2 || (!res.stdout.trim() && res.status !== 0)) {
      analyzers.ruff.error = true;
    } else {
      try {
        const items = JSON.parse(stripAnsi(res.stdout || '[]'));
        if (!Array.isArray(items)) {
          analyzers.ruff.parseError = true;
        } else {
          for (const it of items) {
            const rel = relative(scanRoot, it.filename).replace(/\\/g, '/');
            if (isProtected(rel)) continue;
            const hints = [];
            if (rel.endsWith('__init__.py')) hints.push('Re-export in __init__.py — check public package API');
            if (it.code === 'F841') {
              let hasCall = true;
              try {
                const srcLine = (readFileSync(it.filename, 'utf8').split(/\r?\n/)[(it.location?.row ?? 1) - 1] ?? '').trim();
                hasCall = /\(|await\b/.test(srcLine);
              } catch {
                // default to conservative hint when unreadable
              }
              if (hasCall) hints.push('Check for side effects on right-hand call before deleting line');
            }
            lintFindings.push({
              file: rel,
              line: it.location?.row ?? 1,
              rule: `ruff:${it.code}`,
              message: it.message,
              hints
            });
          }
        }
      } catch {
        analyzers.ruff.parseError = true;
      }
    }
  } else {
    analyzers.ruff = { available: false };
  }

  if (commandExists('vulture')) {
    const res = await runVerifyCommand(
      [
        'vulture',
        '.',
        '--min-confidence',
        '80',
        '--exclude',
        '.venv,venv,node_modules,dist,build,.git,__pycache__,migrations,alembic,tests,test'
      ],
      scanRoot,
      60
    );
    analyzers.vulture = { available: true, exitCode: res.status };
    if (res.timedOut) {
      analyzers.vulture.timedOut = true;
      analyzers.vulture.error = true;
    } else if (res.status === 2 || (res.status !== 0 && res.status !== 3 && !res.stdout.trim())) {
      analyzers.vulture.error = true;
    } else {
      for (const line of (res.stdout || '').split(/\r?\n/)) {
        const m = line.match(/^(.+?):(\d+):\s+unused\s+(\w+)\s+'([^']+)'/);
        if (m) {
          const rel = m[1].replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');
          if (isProtected(rel)) continue;
          const hints = [];
          if (hasDynamicImport) hints.push('Repo uses importlib.import_module / __import__');
          exportCandidates.push({
            file: rel,
            line: Number(m[2]),
            name: m[4],
            kind: m[3],
            classification: hints.length ? 'likely-trap' : 'candidate-dead',
            hints
          });
        }
      }
    }
  } else {
    analyzers.vulture = { available: false };
  }
}

async function scanGo(scanRoot, analyzers, exportCandidates, lintFindings, isProtected = () => false) {
  const goFiles = collectTextFiles(scanRoot, ['.go']).filter((f) => !/_test\.go$/i.test(f));
  const corpus = goFiles.map((f) => readFileSync(f, 'utf8')).join('\n');
  const hasReflect = /reflect\.ValueOf|MethodByName|\/\/go:embed/.test(corpus);

  if (commandExists('go')) {
    const res = await runVerifyCommand(['go', 'vet', './...'], scanRoot, 90);
    analyzers.goVet = { available: true, exitCode: res.status };
    let rawMatches = 0;
    if (res.timedOut) {
      analyzers.goVet.timedOut = true;
      analyzers.goVet.error = true;
    } else {
      const combined = `${res.stdout}\n${res.stderr}`;
      const isBuildFailure =
        res.status !== 0 &&
        /(?:^#\s+\S|:\d+:\d+:\s+(?:undefined:|syntax error|cannot use|imported and not used|build failed))/m.test(res.stderr || '');
      if (isBuildFailure) {
        analyzers.goVet.error = true;
      } else {
        for (const line of combined.split(/\r?\n/)) {
          const m = line.match(/^([^:\s]+\.go):(\d+):(?:\d+:)?\s+(.+)$/);
          if (m) {
            rawMatches += 1;
            const rel = m[1].replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');
            if (isProtected(rel)) continue;
            lintFindings.push({ file: rel, line: Number(m[2]), rule: 'go-vet', message: m[3], hints: [] });
          }
        }
        if (res.status !== 0 && rawMatches === 0) {
          analyzers.goVet.error = true;
        }
      }
    }
  } else {
    analyzers.goVet = { available: false };
  }

  if (commandExists('deadcode')) {
    const res = await runVerifyCommand(['deadcode', './...'], scanRoot, 90);
    analyzers.deadcode = { available: true, exitCode: res.status };
    if (res.timedOut) {
      analyzers.deadcode.timedOut = true;
      analyzers.deadcode.error = true;
    } else if (res.status !== 0 && !res.stdout.trim()) {
      analyzers.deadcode.error = true;
    } else {
      for (const line of (res.stdout || '').split(/\r?\n/)) {
        const m = line.match(/^([^:\s]+\.go):(\d+):\d+:\s+unreachable func:\s+(.+)$/);
        if (m) {
          const rel = m[1].replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');
          if (isProtected(rel)) continue;
          const hints = [];
          if (hasReflect) hints.push('Repo uses reflection or //go:embed — verify dynamic callers');
          if (/(?:^|\.)[A-Z]/.test(m[3])) hints.push('Exported Go identifier — check external module consumers');
          exportCandidates.push({
            file: rel,
            line: Number(m[2]),
            name: m[3],
            kind: 'func',
            classification: hints.length ? 'likely-trap' : 'candidate-dead',
            hints
          });
        }
      }
    }
  } else {
    analyzers.deadcode = { available: false };
  }
}

async function scanRust(scanRoot, analyzers, exportCandidates, lintFindings, isProtected = () => false) {
  if (!commandExists('cargo')) {
    analyzers.cargoCheck = { available: false };
    return;
  }
  const res = await runVerifyCommand(['cargo', 'check', '--all-targets', '--message-format=json'], scanRoot, 120);
  analyzers.cargoCheck = { available: true, exitCode: res.status };
  if (res.timedOut) {
    analyzers.cargoCheck.timedOut = true;
    analyzers.cargoCheck.error = true;
    return;
  }
  if (res.status !== 0) {
    analyzers.cargoCheck.error = true;
    return;
  }
  for (const line of (res.stdout || '').split(/\r?\n/)) {
    if (!line.startsWith('{')) continue;
    try {
      const msg = JSON.parse(line);
      const code = msg?.message?.code?.code;
      if (code === 'dead_code' || code === 'unused_imports' || code === 'unused_variables') {
        const span = msg.message.spans?.[0];
        if (!span) continue;
        const rawFile = span.file_name.replace(/\\/g, '/');
        const rel = isAbsolute(rawFile) ? relative(scanRoot, rawFile).replace(/\\/g, '/') : rawFile.replace(/^(?:\.\/)+/, '');
        if (isProtected(rel)) continue;
        const hints = [];
        let contextText = (span.text?.[0]?.text ?? '').trim();
        try {
          const fileLines = readFileSync(resolve(scanRoot, rel), 'utf8').split(/\r?\n/);
          const startIdx = Math.max(0, (span.line_start ?? 1) - 4);
          const endIdx = Math.min(fileLines.length, span.line_start ?? 1);
          contextText = `${fileLines.slice(startIdx, endIdx).join('\n')}\n${contextText}`;
        } catch {
          // fall back to span.text only
        }
        if (/no_mangle|export_name|extern\s+"C"|cfg\(/.test(contextText)) {
          hints.push('Feature-gated or FFI item — check Cargo features / targets before cutting');
        }
        if (code === 'dead_code') {
          exportCandidates.push({
            file: rel,
            line: span.line_start,
            name: msg.message.message,
            kind: 'rust-dead-code',
            classification: hints.length ? 'likely-trap' : 'candidate-dead',
            hints
          });
        } else {
          lintFindings.push({
            file: rel,
            line: span.line_start,
            rule: `rustc:${code}`,
            message: msg.message.message,
            hints
          });
        }
      }
    } catch {
      // ignore non-json lines
    }
  }
}

function buildJsImportGraph(scanRoot, srcRecords) {
  const codeFileSet = new Set(srcRecords.map((r) => r.rel));
  const importsMap = new Map();
  const importedByMap = new Map();
  for (const r of srcRecords) {
    importsMap.set(r.rel, new Set());
    importedByMap.set(r.rel, new Set());
  }
  const importSpecRe =
    /(?:(?:import|export)\s+(?:[^'";]*?\s+from\s+)?['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\)|require\s*\(\s*['"]([^'"]+)['"]\s*\))/g;
  for (const rec of srcRecords) {
    const stripped = rec.stripped ?? lexJsSource(rec.content).stripped;
    importSpecRe.lastIndex = 0;
    let m;
    while ((m = importSpecRe.exec(stripped)) !== null) {
      const spec = m[1] || m[2] || m[3];
      const target = resolveRelativeModule(scanRoot, rec.rel, spec, codeFileSet);
      if (target && target !== rec.rel) {
        importsMap.get(rec.rel).add(target);
        importedByMap.get(target).add(rec.rel);
      }
    }
  }
  return { importsMap, importedByMap };
}

const RUNTIME_DISPATCH_PATH_RE =
  /(^|\/)(plugins?|handlers?|webhooks?|jobs?|crons?|tasks?|listeners?|subscribers?|routes?|controllers?|middlewares?|workers?|commands?)\//i;

const JS_TS_EXT_RE = /\.(?:[mc]?[jt]sx?)$/i;
const NEXTJS_APP_ROUTER_FILE_RE =
  /(^|\/)(?:src\/)?app\/(?:.*\/)?(?:page|layout|template|loading|error|global-error|not-found|route|default|sitemap|robots|manifest|icon|apple-icon|opengraph-image|twitter-image)\.(?:[mc]?[jt]sx?)$/i;
const NEXTJS_ROOT_CONVENTION_FILE_RE =
  /^(?:(?:apps|packages)\/[^/]+\/)?(?:src\/)?(?:middleware|proxy|instrumentation)\.(?:[mc]?[jt]sx?)$/i;
const NEXTJS_PAGES_CONVENTION_FILE_RE =
  /(^|\/)(?:src\/)?pages\/(?:_app|_document|_error|404|500|api\/.+)\.(?:[mc]?[jt]sx?)$/i;

const STORYBOOK_CONVENTION_FILE_RE =
  /(?:^|\/)(?:\.?storybook\/(?:main|preview|manager)\.(?:[mc]?[jt]sx?)|[^/]+\.stories\.(?:[mc]?[jt]sx?))$/i;

function isStorybookConventionFile(filePath) {
  return STORYBOOK_CONVENTION_FILE_RE.test(normalizeRelPath(filePath));
}

function isNextJsConventionFile(filePath) {
  const norm = normalizeRelPath(filePath);
  if (!JS_TS_EXT_RE.test(norm)) return false;
  return (
    NEXTJS_APP_ROUTER_FILE_RE.test(norm) ||
    NEXTJS_ROOT_CONVENTION_FILE_RE.test(norm) ||
    NEXTJS_PAGES_CONVENTION_FILE_RE.test(norm)
  );
}

const NEXTJS_RESERVED_EXPORTS = new Set([
  'metadata',
  'generateMetadata',
  'viewport',
  'generateViewport',
  'generateStaticParams',
  'generateImageMetadata',
  'generateSitemaps',
  'dynamic',
  'dynamicParams',
  'revalidate',
  'fetchCache',
  'runtime',
  'preferredRegion',
  'maxDuration',
  'experimental_ppr',
  'GET',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'HEAD',
  'OPTIONS',
  'register',
  'onRequestError',
  'middleware',
  'proxy',
  'config',
  'getServerSideProps',
  'getStaticProps',
  'getStaticPaths'
]);

function isFrameworkReservedExport(filePath, symbolName) {
  const norm = normalizeRelPath(filePath);
  if (!JS_TS_EXT_RE.test(norm)) return false;
  if (isStorybookConventionFile(norm)) return true;
  if (!NEXTJS_RESERVED_EXPORTS.has(symbolName)) return false;
  if (isNextJsConventionFile(norm)) return true;
  if (
    /(^|\/)(?:src\/)?pages\//i.test(norm) &&
    /^(getServerSideProps|getStaticProps|getStaticPaths|config)$/.test(symbolName)
  ) {
    return true;
  }
  return false;
}

function classifyConfidence({
  isFallback,
  hasTraps,
  hasGlobalDynamic,
  hasDynamicLookup,
  isRuntimeDispatchPath,
  isIsolatedCycle,
  isUnscanned
}) {
  if (isUnscanned) return { confidence: 'UNKNOWN', action: 'NEEDS_REVIEW' };
  if (hasTraps) return { confidence: 'LOW', action: 'KEEP_TRAP' };
  if (hasGlobalDynamic) return { confidence: 'UNKNOWN', action: 'NEEDS_REVIEW' };
  if (hasDynamicLookup || isRuntimeDispatchPath) return { confidence: 'MEDIUM', action: 'NEEDS_REVIEW' };
  if (isFallback && !isIsolatedCycle) return { confidence: 'MEDIUM', action: 'NEEDS_REVIEW' };
  return { confidence: 'HIGH', action: 'SAFE_CANDIDATE' };
}

function resolveDiffScope(repoRoot, scanRoot, diffFlag) {
  if (diffFlag === undefined || diffFlag === null || diffFlag === false) return null;
  if (Array.isArray(diffFlag)) {
    fail('Flag "--diff" cannot be specified more than once.', 2);
  }
  let base = null;
  if (typeof diffFlag === 'string') {
    const requested = diffFlag.trim();
    if (!requested) {
      fail('Flag "--diff" requires a non-empty base ref (or omit the value to auto-detect).', 2);
    }
    if (!gitOk(['rev-parse', '--verify', '--quiet', `${requested}^{commit}`], repoRoot)) {
      fail(`Invalid --diff base ref "${requested}". Provide a valid branch, tag, or commit SHA.`);
    }
    base = requested;
  } else {
    for (const cand of ['main', 'master', 'origin/main', 'origin/master']) {
      if (gitOk(['rev-parse', '--verify', '--quiet', `${cand}^{commit}`], repoRoot)) {
        base = cand;
        break;
      }
    }
  }

  const changedRepoRel = new Set();
  for (const p of getWorkingTreeEntries(repoRoot).all) {
    changedRepoRel.add(normalizeRelPath(p));
  }
  if (base) {
    try {
      // Exclude deleted files (--diff-filter=d) so removed files do not appear as diff targets.
      const raw = gitRaw(['diff', '--name-only', '--diff-filter=d', '-z', `${base}...HEAD`], repoRoot);
      for (const p of raw.split('\0').filter(Boolean)) {
        changedRepoRel.add(normalizeRelPath(p));
      }
    } catch (err) {
      console.error(
        `[provedead] WARNING: git diff against "${base}" failed (possible shallow clone or unrelated history); scoping to working-tree changes only (${err instanceof Error ? err.message : String(err)}).`
      );
    }
  }

  const scanPrefix = relative(repoRoot, scanRoot).replace(/\\/g, '/');
  const scopedFiles = [];
  for (const repoRel of changedRepoRel) {
    let localRel = null;
    if (!scanPrefix || scanPrefix === '.') {
      localRel = repoRel;
    } else if (repoRel.startsWith(`${scanPrefix}/`)) {
      localRel = repoRel.slice(scanPrefix.length + 1);
    }
    if (localRel && existsSync(resolve(scanRoot, localRel))) {
      scopedFiles.push(localRel);
    }
  }
  scopedFiles.sort();
  return {
    base: base ?? '(working-tree)',
    files: scopedFiles,
    fileSet: new Set(scopedFiles)
  };
}

function computeScanCacheKey(scanRoot, repoRoot, settings, diffScope = null) {
  const h = createHash('sha256');
  const diffSig = diffScope ? `${diffScope.base}:${diffScope.files.join(',')}` : '';
  h.update(
    `${VERSION}\0${scanRoot}\0${settings.ecosystem}\0${settings.packageManager ?? ''}\0${formatVerifyDisplay(settings.verify)}\0${settings.verifySource}\0${settings.mode}\0${settings.timeoutSec}\0${settings.configFound}\0${settings.cleanRaw.join(',')}\0${settings.protect.join(',')}\0${diffSig}\0`
  );
  try {
    h.update(git(['rev-parse', 'HEAD'], repoRoot));
  } catch {
    h.update('NO-HEAD');
  }
  h.update('\0');
  try {
    h.update(gitRaw(['status', '--porcelain=v1', '-uall', '-z'], repoRoot));
  } catch {
    // ignore
  }
  // Hash actual contents (or stats for large files) of every dirty/untracked file so
  // repeated edits to an already-modified file always invalidate the cache.
  try {
    const dirtyEntries = getWorkingTreeEntries(repoRoot);
    for (const rel of dirtyEntries.all) {
      const abs = resolve(repoRoot, rel);
      try {
        const st = lstatSync(abs);
        if (st.isFile() && st.size <= 512 * 1024) {
          h.update(`\0dirty:${rel}:`);
          h.update(readFileSync(abs));
        } else {
          h.update(`\0dirty:${rel}:${st.size}:${Math.floor(st.mtimeMs)}`);
        }
      } catch {
        h.update(`\0dirty:${rel}:deleted`);
      }
    }
  } catch {
    // ignore
  }
  const configNames = [
    'package.json',
    '.provedead.json',
    'tsconfig.json',
    'knip.json',
    'knip.jsonc',
    '.knip.json',
    'knip.config.ts',
    'knip.config.js',
    'knip.config.mjs',
    'eslint.config.mjs',
    'eslint.config.js',
    'eslint.config.cjs',
    'eslint.config.ts',
    'pyproject.toml',
    'ruff.toml',
    'Cargo.toml',
    'go.mod'
  ];
  for (const name of configNames) {
    const p = resolve(scanRoot, name);
    try {
      const st = lstatSync(p);
      h.update(`\0${name}:${st.size}:${Math.floor(st.mtimeMs)}`);
    } catch {
      h.update(`\0${name}:none`);
    }
  }
  if (canonicalPath(scanRoot) !== canonicalPath(repoRoot)) {
    const rootCfg = resolve(repoRoot, '.provedead.json');
    try {
      const st = lstatSync(rootCfg);
      h.update(`\0rootCfg:${st.size}:${Math.floor(st.mtimeMs)}`);
    } catch {
      h.update('\0rootCfg:none');
    }
  }
  if (settings.ecosystem === 'js-ts') {
    for (const bin of ['knip', 'eslint']) {
      h.update(`\0bin:${bin}:${findLocalBin(scanRoot, repoRoot, bin) ?? 'none'}`);
    }
  } else if (settings.ecosystem === 'python') {
    h.update(`\0py:${commandExists('ruff')}:${commandExists('vulture')}`);
  } else if (settings.ecosystem === 'go') {
    h.update(`\0go:${commandExists('go')}:${commandExists('deadcode')}`);
  } else if (settings.ecosystem === 'rust') {
    h.update(`\0rs:${commandExists('cargo')}`);
  }
  return h.digest('hex');
}

function formatScanText(report) {
  const analyzerSummary = Object.entries(report.analyzers ?? {})
    .map(([k, v]) => {
      if (!v?.available) return `${k}=not installed`;
      if (v.timedOut) return `${k}=timeout (exit ${v.exitCode})`;
      if (v.parseError) return `${k}=error (parse failed, exit ${v.exitCode})`;
      if (v.error) return `${k}=error (exit ${v.exitCode})`;
      return `${k}=${k === 'builtin' ? 'zero-dep fallback' : 'local'}`;
    })
    .join(', ');

  const statusLine =
    report.scanStatus === 'ok'
      ? 'OK (local analyzer(s) active)'
      : report.scanStatus === 'fallback'
        ? 'FALLBACK (built-in zero-dep JS/TS scanner — install local knip/eslint for full AST precision)'
        : `UNSCANNED (no local analyzers installed for ${report.ecosystem} — 0 counts do not mean clean)`;

  const bc = report.summary?.byConfidence ?? { HIGH: 0, MEDIUM: 0, LOW: 0, UNKNOWN: 0 };
  const reviewPart = report.summary?.needsReviewFiles ? `, ${report.summary.needsReviewFiles} needs-review file(s)` : '';
  const lines = [
    `PROVEDEAD SCAN (read-only${report.cached ? ', cached' : ''}) — ${basename(report.scanRoot)} [${report.ecosystem}${report.packageManager ? '/' + report.packageManager : ''}]`,
    '────────────────────────────────────────────────────────────',
    `Status:     ${statusLine}`,
    ...(report.diffScope
      ? [`Diff scope: ${report.diffScope.base} (${report.diffScope.filesCount} changed file(s))`]
      : []),
    `Verify:     ${report.detected?.verify ?? '(none detected — pass --verify)'} [${report.detected?.verifySource ?? 'none'}, mode ${report.detected?.verifyMode ?? 'n/a'}, timeout ${report.detected?.timeoutSec ?? DEFAULT_TIMEOUT_SEC}s]`,
    `Clean:      ${report.detected?.cleanDirs?.length ? report.detected.cleanDirs.join(', ') : '(none)'}`,
    `Analyzers:  ${analyzerSummary || '(none)'}`,
    `Summary:    ${report.summary.candidateDeadFiles} candidate dead file(s)${reviewPart}, ${report.summary.likelyTrapFiles} likely trap file(s), ${report.summary.exportCandidates} export/symbol(s), ${report.summary.lintFindings} lint finding(s)`,
    `Confidence: HIGH=${bc.HIGH} · MEDIUM=${bc.MEDIUM} · LOW=${bc.LOW} · UNKNOWN=${bc.UNKNOWN}`
  ];

  if (report.fileCandidates.length) {
    lines.push('', 'File Candidates:');
    for (const c of report.fileCandidates) {
      const tag =
        c.classification === 'likely-trap'
          ? `[${c.confidence} · TRAP]`
          : c.confidence === 'UNKNOWN'
            ? `[${c.confidence} · REVIEW]`
            : `[${c.confidence} · DEAD?]`;
      const detail = c.hints.length ? ` — ${c.hints.join('; ')}` : '';
      lines.push(`  ${tag} ${c.file}${detail}`);
    }
  }
  if (report.exportCandidates.length) {
    lines.push('', 'Export / Symbol Candidates:');
    for (const e of report.exportCandidates) {
      const detail = e.hints.length ? ` — ${e.hints.join('; ')}` : '';
      lines.push(`  [${e.confidence}] ${e.file}:${e.line} ${e.name}${detail}`);
    }
  }
  if (report.lintFindings.length) {
    lines.push('', 'Lint Findings (unused/unreachable):');
    for (const l of report.lintFindings) {
      const detail = l.hints.length ? ` — HINT: ${l.hints.join('; ')}` : '';
      lines.push(`  [${l.confidence}] ${l.file}:${l.line} [${l.rule}] ${l.message}${detail}`);
    }
  }
  lines.push('', 'Next: review the Verify command & Confidence tags above, then run `node provedead.mjs init` on a clean repo.');
  return lines.join('\n');
}

async function cmdScan(flags) {
  const repoRoot = getRepoRoot();
  const scanRoot = findProjectRoot(process.cwd(), repoRoot);
  const settings = resolveEffectiveSettings(scanRoot, repoRoot, flags);
  const diffScope = resolveDiffScope(repoRoot, scanRoot, flags.diff);

  const cachePath = getGitPath(repoRoot, 'provedead-scan-cache.json');
  const cacheKey = computeScanCacheKey(scanRoot, repoRoot, settings, diffScope);
  if (!flags['no-cache'] && existsSync(cachePath)) {
    try {
      const cached = JSON.parse(readFileSync(cachePath, 'utf8'));
      if (cached && cached.cacheKey === cacheKey && cached.report) {
        const outReport = { ...cached.report, cached: true };
        if (flags.json) console.log(JSON.stringify(outReport, null, 2));
        else console.log(formatScanText(outReport));
        return;
      }
    } catch {
      // Ignore corrupt cache and recompute fresh
    }
  }

  const analyzers = {};
  let fileCandidates = [];
  let exportCandidates = [];
  let lintFindings = [];
  let jsImportGraph = null;
  const isProtected = (rel) => isProtectedPath(rel, settings.protect, scanRoot, repoRoot);

  if (settings.ecosystem === 'js-ts') {
    const pkgPath = resolve(scanRoot, 'package.json');
    const pkgRaw = existsSync(pkgPath) ? readFileSync(pkgPath, 'utf8') : '';
    const pkgObj = readJsonSafe(pkgPath);
    const trackedSet = new Set(listTrackedFilesInDir(scanRoot));
    if (diffScope) {
      for (const rel of diffScope.files) {
        if (!SKIP_SCAN_DIR_RE.test(rel) && existsSync(resolve(scanRoot, rel))) {
          trackedSet.add(rel);
        }
      }
    }
    const trackedFiles = Array.from(trackedSet);

    // Build repo-wide text map (code, tests, manifests, workflows, docs) — no hardcoded `src/`
    const textMap = new Map();
    for (const rel of trackedFiles) {
      if (BINARY_EXT_RE.test(rel)) continue;
      const abs = resolve(scanRoot, rel);
      try {
        const st = lstatSync(abs);
        if (!st.isFile() || st.size > 512 * 1024) continue;
        textMap.set(rel, readFileSync(abs, 'utf8').replace(/^\uFEFF/, ''));
      } catch {
        // skip unreadable
      }
    }

    const configChunks = [];
    for (const [rel, content] of textMap.entries()) {
      if (
        /\.(json|ya?ml)$/i.test(rel) &&
        rel !== 'package.json' &&
        !/(lock\.json|pnpm-lock\.yaml|tsconfig.*\.json)$/i.test(rel)
      ) {
        configChunks.push(content);
      }
    }
    const configText = configChunks.join('\n');

    const srcRecords = [];
    for (const [rel, content] of textMap.entries()) {
      if (JS_TS_EXTS.some((ext) => rel.endsWith(ext))) {
        const { stripped, codeOnly } = lexJsSource(content);
        srcRecords.push({ abs: resolve(scanRoot, rel), rel, content, stripped, codeOnly });
      }
    }
    jsImportGraph = buildJsImportGraph(scanRoot, srcRecords);
    const trapIndex = buildJsTrapIndex(scanRoot, srcRecords);
    const allPkgEntries = parsePackageEntryHints(pkgObj, true);

    const knipBin = findLocalBin(scanRoot, repoRoot, 'knip');
    if (knipBin) {
      const res = await runVerifyCommand([knipBin, '--reporter', 'json'], scanRoot, 90);
      analyzers.knip = { available: true, exitCode: res.status };
      if (res.timedOut) {
        analyzers.knip.timedOut = true;
        analyzers.knip.error = true;
      } else if (!res.stdout.trim() && res.status !== 0) {
        analyzers.knip.error = true;
      } else {
        try {
          const parsed = JSON.parse(stripAnsi(res.stdout || '{}'));
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            analyzers.knip.parseError = true;
          } else {
            for (const f of parsed.files ?? []) {
              const normF = normalizeRelPath(f);
              if (isProtected(normF)) continue;
              const hints = detectJsTrapHints(scanRoot, normF, trapIndex, pkgRaw, configText, allPkgEntries);
              const hasDirectTrap = hints.some((h) => !GLOBAL_DYNAMIC_HINT_RE.test(h));
              fileCandidates.push({
                file: normF,
                classification: hasDirectTrap ? 'likely-trap' : hints.length > 0 ? 'needs-review' : 'candidate-dead',
                hints
              });
            }
            for (const issue of parsed.issues ?? []) {
              const normFile = normalizeRelPath(issue.file ?? '');
              if (!normFile || isProtected(normFile)) continue;
              const nsHint = dynamicNamespaceHint(trapIndex, normFile);
              for (const exp of issue.exports ?? []) {
                const expHints = trapIndex.hasDynamicLookup ? ['Repo contains computed bracket property lookups'] : [];
                if (nsHint) expHints.push(nsHint);
                exportCandidates.push({
                  file: normFile,
                  name: exp.name,
                  line: exp.line,
                  kind: 'export',
                  classification: nsHint
                    ? 'likely-trap'
                    : trapIndex.hasDynamicLookup
                      ? 'verify-dynamic-lookup'
                      : 'candidate-dead',
                  hints: expHints
                });
              }
            }
          }
        } catch {
          analyzers.knip.parseError = true;
        }
      }
    } else {
      analyzers.knip = { available: false };
    }

    const eslintBin = findLocalBin(scanRoot, repoRoot, 'eslint');
    const eslintTargets = Array.from(
      new Set(
        srcRecords
          .filter((r) => !TEST_OR_CONFIG_FILE_RE.test(r.rel))
          .map((r) => (r.rel.includes('/') ? r.rel.split('/')[0] : r.rel))
      )
    ).sort();

    if (eslintBin && eslintTargets.length > 0) {
      const res = await runVerifyCommand([eslintBin, ...eslintTargets, '--format', 'json'], scanRoot, 90);
      analyzers.eslint = { available: true, exitCode: res.status };
      if (res.timedOut) {
        analyzers.eslint.timedOut = true;
        analyzers.eslint.error = true;
      } else if (res.status >= 2 || (!res.stdout.trim() && res.status !== 0)) {
        analyzers.eslint.error = true;
      } else {
        try {
          const parsed = JSON.parse(stripAnsi(res.stdout || '[]'));
          if (!Array.isArray(parsed)) {
            analyzers.eslint.parseError = true;
          } else {
            for (const fileRes of parsed) {
              const rel = relative(scanRoot, fileRes.filePath).replace(/\\/g, '/');
              if (isProtected(rel)) continue;
              let fileLines = null;
              for (const msg of fileRes.messages ?? []) {
                if (
                  msg.ruleId === '@typescript-eslint/no-unused-vars' ||
                  msg.ruleId === 'no-unused-vars' ||
                  msg.ruleId === 'no-unreachable'
                ) {
                  if (fileLines === null) {
                    try {
                      fileLines = readFileSync(fileRes.filePath, 'utf8').split(/\r?\n/);
                    } catch {
                      fileLines = [];
                    }
                  }
                  const srcLine = (fileLines[(msg.line ?? 1) - 1] ?? '').trim();
                  const hints = [];
                  if (
                    /(?:const|let|var)\s+[^=]+=\s*(?:await\b|[\w$.]+\s*\()/.test(srcLine) &&
                    msg.ruleId !== 'no-unreachable'
                  ) {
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
          }
        } catch {
          analyzers.eslint.parseError = true;
        }
      }
    } else {
      analyzers.eslint = { available: false };
    }

    // Fallback: when neither local knip nor eslint succeeded (missing, timed out, or crashed),
    // run the built-in zero-dep JS/TS scanner instead of silently reporting 0 findings.
    const knipWorking = isAnalyzerWorking(analyzers.knip);
    const eslintWorking = isAnalyzerWorking(analyzers.eslint);
    if (!knipWorking && !eslintWorking && srcRecords.length > 0) {
      analyzers.builtin = { available: true, mode: 'zero-dep-static' };
      scanJsBuiltIn(
        scanRoot,
        trackedFiles,
        textMap,
        srcRecords,
        jsImportGraph,
        trapIndex,
        pkgObj,
        pkgRaw,
        configText,
        fileCandidates,
        exportCandidates,
        lintFindings,
        isProtected
      );
    }
  } else if (settings.ecosystem === 'python') {
    await scanPython(scanRoot, analyzers, lintFindings, exportCandidates, isProtected);
  } else if (settings.ecosystem === 'go') {
    await scanGo(scanRoot, analyzers, exportCandidates, lintFindings, isProtected);
  } else if (settings.ecosystem === 'rust') {
    await scanRust(scanRoot, analyzers, exportCandidates, lintFindings, isProtected);
  }

  const externalAvailable = Object.entries(analyzers).some(([k, v]) => k !== 'builtin' && isAnalyzerWorking(v));
  const builtinAvailable = Boolean(analyzers.builtin?.available);
  const scanStatus = externalAvailable ? 'ok' : builtinAvailable ? 'fallback' : 'unscanned';
  const isFallback = scanStatus === 'fallback';
  const isUnscanned = scanStatus === 'unscanned';

  // If --diff was specified, filter output candidates strictly to changed files while keeping
  // repo-wide reachability, trap hints, and import graph computed above intact.
  if (diffScope) {
    fileCandidates = fileCandidates.filter((c) => diffScope.fileSet.has(normalizeRelPath(c.file)));
    exportCandidates = exportCandidates.filter((e) => diffScope.fileSet.has(normalizeRelPath(e.file)));
    lintFindings = lintFindings.filter((l) => diffScope.fileSet.has(normalizeRelPath(l.file)));
  }

  // Deterministic confidence & risk classification (0 AI tokens) + module import impact
  for (const c of fileCandidates) {
    const normFile = normalizeRelPath(c.file);
    const hints = Array.isArray(c.hints) ? [...c.hints] : [];
    const isIsolatedCycle = hints.some((h) => /Isolated mutual cycle/i.test(h));
    const hasGlobalDynamic = hints.some((h) => GLOBAL_DYNAMIC_HINT_RE.test(h));
    const directTrapHints = hints.filter(
      (h) => !/Isolated mutual cycle/i.test(h) && !GLOBAL_DYNAMIC_HINT_RE.test(h)
    );
    const hasTraps = directTrapHints.length > 0;
    const isRuntimeDispatchPath = RUNTIME_DISPATCH_PATH_RE.test(normFile);
    if (isRuntimeDispatchPath && !hasTraps && !hasGlobalDynamic) {
      hints.push('Path matches runtime/registry dispatch convention — verify DB/config/external dispatch before cutting (capped at MEDIUM)');
    }
    const { confidence, action } = classifyConfidence({
      isFallback,
      hasTraps,
      hasGlobalDynamic,
      hasDynamicLookup: false,
      isRuntimeDispatchPath,
      isIsolatedCycle,
      isUnscanned
    });
    c.hints = hints;
    c.confidence = confidence;
    c.action = action;
    if (jsImportGraph) {
      c.impact = {
        imports: Array.from(jsImportGraph.importsMap.get(normFile) ?? []).sort(),
        importedBy: Array.from(jsImportGraph.importedByMap.get(normFile) ?? []).sort()
      };
    }
  }

  for (const e of exportCandidates) {
    const hints = Array.isArray(e.hints) ? [...e.hints] : [];
    const isStorybookExport = isStorybookConventionFile(e.file);
    const isFrameworkExport = isFrameworkReservedExport(e.file, e.name);
    if (isFrameworkExport) {
      hints.push(
        isStorybookExport
          ? 'Matches framework reserved export (Storybook)'
          : 'Matches framework reserved export (Next.js/App Router)'
      );
      e.classification = 'likely-trap';
    }
    const hasDynamicLookup = e.classification === 'verify-dynamic-lookup' || hints.some((h) => /bracket property|dynamic/i.test(h));
    const hasTraps =
      isFrameworkExport ||
      e.classification === 'likely-trap' ||
      hints.some((h) => /public entrypoint|Feature-gated|FFI|reflection|Exported Go|framework reserved/i.test(h));
    const isRuntimeDispatchPath = RUNTIME_DISPATCH_PATH_RE.test(normalizeRelPath(e.file));
    if (isRuntimeDispatchPath && !hasTraps && !hasDynamicLookup) {
      hints.push('Path matches runtime/registry dispatch convention — verify DB/config/external dispatch before cutting (capped at MEDIUM)');
    }
    const { confidence, action } = classifyConfidence({
      isFallback,
      hasTraps,
      hasGlobalDynamic: false,
      hasDynamicLookup,
      isRuntimeDispatchPath,
      isIsolatedCycle: false,
      isUnscanned
    });
    e.hints = hints;
    e.confidence = confidence;
    e.action = action;
  }

  for (const l of lintFindings) {
    const hints = Array.isArray(l.hints) ? [...l.hints] : [];
    const hasTraps = hints.length > 0;
    const isRuntimeDispatchPath = RUNTIME_DISPATCH_PATH_RE.test(normalizeRelPath(l.file));
    const { confidence, action } = classifyConfidence({
      isFallback,
      hasTraps,
      hasGlobalDynamic: false,
      hasDynamicLookup: false,
      isRuntimeDispatchPath,
      isIsolatedCycle: false,
      isUnscanned
    });
    l.hints = hints;
    l.confidence = confidence;
    l.action = action;
  }

  const byConfidence = { HIGH: 0, MEDIUM: 0, LOW: 0, UNKNOWN: 0 };
  for (const item of [...fileCandidates, ...exportCandidates, ...lintFindings]) {
    if (item.confidence && byConfidence[item.confidence] !== undefined) {
      byConfidence[item.confidence] += 1;
    }
  }

  const verifyDisplay = formatVerifyDisplay(settings.verify) || null;
  const verifyMode = settings.verifySteps?.length
    ? settings.verifySteps.some((s) => planVerifyExecution(s.cmd).mode === 'shell')
      ? 'shell'
      : 'direct'
    : settings.verify
      ? planVerifyExecution(settings.verify).mode
      : null;

  const report = {
    version: VERSION,
    repoRoot,
    scanRoot,
    ecosystem: settings.ecosystem,
    packageManager: settings.packageManager,
    scanStatus,
    cached: false,
    ...(diffScope
      ? {
          diffScope: {
            base: diffScope.base,
            filesCount: diffScope.files.length,
            files: diffScope.files
          }
        }
      : {}),
    detected: {
      mode: settings.mode,
      verify: verifyDisplay,
      verifySteps: settings.verifySteps?.map((s) => ({ name: s.name, cmd: formatVerifyDisplay(s.cmd) })) ?? [],
      verifyMode,
      verifySource: settings.verifySource,
      cleanDirs: settings.cleanRaw,
      extraProtects: settings.protect,
      timeoutSec: settings.timeoutSec,
      configFound: settings.configFound
    },
    analyzers,
    summary: {
      candidateDeadFiles: fileCandidates.filter((c) => c.classification === 'candidate-dead').length,
      needsReviewFiles: fileCandidates.filter((c) => c.classification === 'needs-review').length,
      likelyTrapFiles: fileCandidates.filter((c) => c.classification === 'likely-trap').length,
      exportCandidates: exportCandidates.length,
      lintFindings: lintFindings.length,
      byConfidence
    },
    fileCandidates,
    exportCandidates,
    lintFindings
  };

  const hasAnalyzerErrors = Object.values(analyzers).some((v) => v?.error || v?.parseError || v?.timedOut);
  if (!flags['no-cache'] && scanStatus !== 'unscanned' && !hasAnalyzerErrors) {
    try {
      mkdirSync(dirname(cachePath), { recursive: true });
      writeFileSync(cachePath, JSON.stringify({ cacheKey, at: new Date().toISOString(), report }), 'utf8');
    } catch {
      // Cache write is best-effort only
    }
  }

  if (flags.json) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  console.log(formatScanText(report));
}

async function cmdInit(flags) {
  const repoRoot = getRepoRoot();
  const projectRoot = findProjectRoot(process.cwd(), repoRoot);
  await withRepoLock(repoRoot, async () => {
    const sessionPath = getSessionPath(repoRoot);
    if (existsSync(sessionPath)) {
      fail('A provedead session is already active. Run `receipt --close` or `abort` first.');
    }

    const settings = resolveEffectiveSettings(projectRoot, repoRoot, flags);
    const verifySteps = settings.verifySteps;
    const verifyCmd = formatVerifyDisplay(settings.verify);
    if (!verifySteps || verifySteps.length === 0 || !verifyCmd) {
      fail(
        'Could not auto-detect a verification command. Add `.provedead.json` or pass `--verify "<cmd>"`.'
      );
    }
    for (const step of verifySteps) {
      const disp = formatVerifyDisplay(step.cmd);
      if (isTrivialVerifyCommand(disp)) {
        fail(`Refusing trivial verification command in "${step.name}": "${disp}". Provide a real build/test command.`);
      }
    }
    const stepPlans = verifySteps.map((s) => planVerifyExecution(s.cmd));
    const combinedVerifyMode = stepPlans.some((p) => p.mode === 'shell') ? 'shell' : 'direct';

    const dirty = getWorkingTreeFiles(repoRoot);
    if (dirty.length > 0) {
      fail(
        `Working tree is dirty (${dirty.length} path(s): ${dirty.slice(0, 5).join(', ')}). Commit or stash changes before running provedead.`
      );
    }

    assertGitCommitIdentity(repoRoot);

    const cleanDirs = validateCleanDirs(repoRoot, settings.cleanRaw);
    const extraProtects = settings.protect;

    const baseBranchRaw = git(['rev-parse', '--abbrev-ref', 'HEAD'], repoRoot);
    const baseDetached = baseBranchRaw === 'HEAD';
    if (baseDetached && !flags['allow-detached']) {
      fail('HEAD is detached. Checkout a branch first or pass --allow-detached.');
    }
    const baseSha = git(['rev-parse', 'HEAD'], repoRoot);
    let cutBranch = `provedead/cut-${makeTimestamp()}`;
    if (gitOk(['show-ref', '--verify', '--quiet', `refs/heads/${cutBranch}`], repoRoot)) {
      cutBranch = `${cutBranch}-${process.pid}`;
    }

    git(['checkout', '-b', cutBranch], repoRoot);

    const cleanupInitBranch = () => {
      const backup = safeRevertTo(repoRoot, baseSha);
      warnIfBackupFailed(backup);
      if (backup.rollbackVerified) {
        git(['checkout', baseDetached ? baseSha : baseBranchRaw], repoRoot);
        git(['branch', '-D', cutBranch], repoRoot);
      }
    };

    activeRuntime.rollback = cleanupInitBranch;
    try {
      cleanBuildDirs(repoRoot, cleanDirs, { throwOnError: true });
    } catch (err) {
      cleanupInitBranch();
      activeRuntime.rollback = null;
      fail(err instanceof Error ? err.message : String(err));
    }
    const baseline = await runVerifyPipeline(verifySteps, projectRoot, settings.timeoutSec);
    activeRuntime.rollback = null;

    if (!baseline.ok) {
      cleanupInitBranch();
      const baselineOutput = tailLines([baseline.stdout, baseline.stderr].filter(Boolean).join('\n'), 40);
      const stepLabel = verifySteps.length > 1 && baseline.failedStep ? ` [step: ${baseline.failedStep}]` : '';
      fail(
        `Baseline verification${stepLabel} ${baseline.timedOut ? 'timed out' : 'failed'} (exit ${baseline.status}). Refusing to cut an already-broken repository.\n${baselineOutput}`
      );
    }

    const postBaselineDirty = getWorkingTreeFiles(repoRoot);
    if (postBaselineDirty.length > 0) {
      cleanupInitBranch();
      fail(
        `Baseline verification dirtied the working tree (${postBaselineDirty.join(', ')}). Fix build/gitignore before cutting.`
      );
    }

    const session = {
      version: VERSION,
      repoRoot,
      projectRoot,
      ecosystem: settings.ecosystem,
      packageManager: settings.packageManager,
      mode: settings.mode,
      baseBranch: baseDetached ? null : baseBranchRaw,
      baseDetached,
      baseSha,
      cutBranch,
      lastSha: baseSha,
      verifySpec: settings.verify,
      verifySteps,
      verifyCmd,
      verifyMode: baseline.mode ?? combinedVerifyMode,
      verifySource: settings.verifySource,
      timeoutSec: settings.timeoutSec,
      cleanDirs,
      extraProtects,
      startedAt: new Date().toISOString(),
      baselineDurationMs: baseline.durationMs,
      baselineSteps: baseline.steps,
      lastVerifySteps: baseline.steps,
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
          ecosystem: settings.ecosystem,
          packageManager: settings.packageManager,
          mode: settings.mode,
          repoRoot,
          projectRoot,
          baseBranch: session.baseBranch ?? '(detached)',
          baseSha,
          cutBranch,
          verifyCmd,
          verifySteps: baseline.steps,
          verifyMode: baseline.mode ?? combinedVerifyMode,
          verifySource: settings.verifySource,
          timeoutSec: settings.timeoutSec,
          cleanDirs,
          extraProtects,
          baselinePassed: true,
          baselineDurationMs: baseline.durationMs
        },
        null,
        2
      )
    );
  });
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

function normalizeRelPath(p) {
  return String(p ?? '').trim().replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').replace(/\/+$/, '');
}

function warnIfBackupFailed(backup) {
  if (backup.failedBackups && backup.failedBackups.length > 0) {
    const names = backup.failedBackups.map((f) => f.file).join(', ');
    console.error(
      `[provedead] WARNING: Backup failed for untracked file(s) (${names}). Original file(s) were preserved intact without deletion.`
    );
  }
  if (backup.rollbackVerified === false && (!backup.failedBackups || backup.failedBackups.length === 0)) {
    console.error(
      `[provedead] WARNING: Post-rollback verification failed (headMatches=${backup.headMatches}, trackedClean=${backup.trackedClean}, untrackedClean=${backup.untrackedClean}). Inspect git status before continuing.`
    );
  }
}

function getAutoGuardViolations(repoRoot, files) {
  const found = [];
  for (const rel of files) {
    const norm = normalizeRelPath(rel);
    if (RUNTIME_DISPATCH_PATH_RE.test(norm)) {
      found.push(`runtime-dispatch:${norm}`);
    }
    if ((isNextJsConventionFile(norm) || isStorybookConventionFile(norm)) && !existsSync(resolve(repoRoot, rel))) {
      found.push(`framework-convention:${norm}`);
    }
  }
  return found;
}

const VALID_CONFIDENCE_LEVELS = new Set(['HIGH', 'MEDIUM', 'LOW', 'UNKNOWN']);

async function cmdCommitCut(flags) {
  const repoRoot = getRepoRoot();
  await withRepoLock(repoRoot, async () => {
    const session = loadSession(repoRoot);
    assertSessionIntegrity(repoRoot, session);
    const sessionMode = session.mode ?? 'assisted';

    const reason = requireSingleStringFlag(flags, 'reason');
    if (!reason) {
      fail('Missing required --reason "<evidence for why this code is dead>".');
    }
    const target = requireSingleStringFlag(flags, 'target') ?? '';

    const rawConfVal = requireSingleStringFlag(flags, 'confidence');
    const rawConfidence = rawConfVal ? rawConfVal.toUpperCase() : '';
    if (rawConfidence && !VALID_CONFIDENCE_LEVELS.has(rawConfidence)) {
      fail(`Invalid --confidence "${rawConfVal}". Must be HIGH, MEDIUM, LOW, or UNKNOWN.`, 2);
    }
    const confidence = rawConfidence || (sessionMode === 'auto' ? 'UNSPECIFIED' : 'MEDIUM');

    const preVerifyFiles = getWorkingTreeFiles(repoRoot);
    if (preVerifyFiles.length === 0) {
      fail('No working-tree changes detected to verify or commit.');
    }

    // Optional explicit cut scope MUST run BEFORE any auto/confidence/protected rollback
    // so unrelated out-of-scope edits are NEVER reverted or discarded.
    const projectBase = session.projectRoot ?? repoRoot;
    const approvedScope = parseValidatedListFlag(flags, 'files').items.map((f) => {
      const normRaw = normalizeRelPath(f);
      const fromProj = toRepoRelPath(projectBase, repoRoot, normRaw);
      return preVerifyFiles.some((pf) => normalizeRelPath(pf) === normRaw) ? normRaw : fromProj;
    });
    if (approvedScope.length > 0) {
      const approvedSet = new Set(approvedScope);
      const outOfScope = preVerifyFiles.filter((f) => !approvedSet.has(normalizeRelPath(f)));
      if (outOfScope.length > 0) {
        fail(
          `Out-of-scope working-tree file(s) detected (${outOfScope.join(', ')}) outside --files scope (${approvedScope.join(', ')}). Refusing to commit or discard unrelated edits.`
        );
      }
    }

    // Core safety principle: when uncertain, don't delete.
    // LOW/UNKNOWN are always refused; `auto` mode strictly requires `--confidence HIGH`
    // AND mechanically blocks runtime-dispatch paths or framework-convention file deletions
    // even if the caller passed `--confidence HIGH`.
    const autoGuardViolations = sessionMode === 'auto' ? getAutoGuardViolations(repoRoot, preVerifyFiles) : [];

    const confidenceDisallowed =
      confidence === 'LOW' ||
      confidence === 'UNKNOWN' ||
      (sessionMode === 'auto' && (confidence !== 'HIGH' || autoGuardViolations.length > 0));
    if (confidenceDisallowed) {
      const backup = safeRevertTo(repoRoot, session.lastSha);
      warnIfBackupFailed(backup);
      const effectiveConfidence = autoGuardViolations.some((v) => v.startsWith('framework-convention:'))
        ? 'LOW'
        : autoGuardViolations.length > 0
          ? 'MEDIUM'
          : confidence;
      const gateViolations =
        autoGuardViolations.length > 0 ? autoGuardViolations : [`confidence:${confidence}`];
      const policyReason =
        autoGuardViolations.length > 0
          ? `Auto mode mechanically blocks runtime-dispatch paths or framework convention deletions (${autoGuardViolations.join(', ')}) regardless of --confidence ${confidence}. Reverted safely.`
          : sessionMode === 'auto'
            ? `Auto mode strictly requires --confidence HIGH (got ${confidence}). Reverted safely.`
            : `Refusing to cut ${confidence} confidence target (when uncertain, don't delete). Reverted safely.`;
      session.blocked.push({
        at: new Date().toISOString(),
        target: target || preVerifyFiles.join(', '),
        reason,
        confidence: effectiveConfidence,
        violations: gateViolations,
        backupDir: backup.backupDir
      });
      saveSession(repoRoot, session);
      console.log(
        JSON.stringify(
          {
            status: 'blocked',
            policy: 'confidence-gate',
            mode: sessionMode,
            confidence: effectiveConfidence,
            violations: gateViolations,
            revertedTo: session.lastSha,
            rollbackVerified: backup.rollbackVerified,
            backupDir: backup.backupDir,
            backedUpUntracked: backup.backedUp,
            backupFailed: backup.failedBackups,
            message: policyReason
          },
          null,
          2
        )
      );
      process.exit(2);
    }

    const violations = findProtectedViolations(preVerifyFiles, session.extraProtects ?? []);
    if (violations.length > 0) {
      const backup = safeRevertTo(repoRoot, session.lastSha);
      warnIfBackupFailed(backup);
      session.blocked.push({
        at: new Date().toISOString(),
        target: target || preVerifyFiles.join(', '),
        reason,
        confidence,
        violations,
        backupDir: backup.backupDir
      });
      saveSession(repoRoot, session);
      console.log(
        JSON.stringify(
          {
            status: 'blocked',
            revertedTo: session.lastSha,
            rollbackVerified: backup.rollbackVerified,
            violations,
            backupDir: backup.backupDir,
            backedUpUntracked: backup.backedUp,
            backupFailed: backup.failedBackups,
            message:
              backup.failedBackups.length > 0
                ? 'Protected path touched. Tracked edits reverted; backup failed for some untracked files, which were preserved intact.'
                : 'Protected path touched. Tracked edits reverted; any untracked files were backed up.'
          },
          null,
          2
        )
      );
      process.exit(2);
    }

    activeRuntime.rollback = () => {
      const backup = safeRevertTo(repoRoot, session.lastSha);
      warnIfBackupFailed(backup);
    };
    cleanBuildDirs(repoRoot, session.cleanDirs ?? []);
    const verifySteps =
      Array.isArray(session.verifySteps) && session.verifySteps.length > 0
        ? session.verifySteps
        : [{ name: 'verify', cmd: session.verifySpec ?? session.verifyCmd }];
    const verify = await runVerifyPipeline(
      verifySteps,
      session.projectRoot ?? repoRoot,
      session.timeoutSec ?? DEFAULT_TIMEOUT_SEC
    );
    activeRuntime.rollback = null;
    if (!verify.ok) {
      const backup = safeRevertTo(repoRoot, session.lastSha);
      warnIfBackupFailed(backup);
      const entry = {
        at: new Date().toISOString(),
        target: target || preVerifyFiles.join(', '),
        reason,
        confidence,
        files: preVerifyFiles,
        failedStep: verify.failedStep,
        verifySteps: verify.steps,
        timedOut: verify.timedOut,
        exitCode: verify.status,
        rollbackVerified: backup.rollbackVerified,
        backupDir: backup.backupDir,
        errorSnippet: tailLines([verify.stdout, verify.stderr].filter(Boolean).join('\n'), 20).slice(-800)
      };
      session.reverted.push(entry);
      saveSession(repoRoot, session);
      console.log(
        JSON.stringify(
          {
            status: 'reverted',
            timedOut: verify.timedOut,
            failedStep: verify.failedStep,
            verifySteps: verify.steps,
            revertedTo: session.lastSha,
            rollbackVerified: backup.rollbackVerified,
            exitCode: verify.status,
            files: preVerifyFiles,
            backupDir: backup.backupDir,
            backedUpUntracked: backup.backedUp,
            backupFailed: backup.failedBackups,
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
    const postAutoGuard = sessionMode === 'auto' ? getAutoGuardViolations(repoRoot, postVerifyFiles) : [];
    if (postViolations.length > 0 || postAutoGuard.length > 0) {
      const allPost = [...postViolations, ...postAutoGuard];
      const backup = safeRevertTo(repoRoot, session.lastSha);
      warnIfBackupFailed(backup);
      session.blocked.push({
        at: new Date().toISOString(),
        target: target || postVerifyFiles.join(', '),
        reason,
        confidence,
        violations: allPost,
        backupDir: backup.backupDir
      });
      saveSession(repoRoot, session);
      fail(
        `Protected or blocked paths modified during verify (${allPost.join(', ')}). ${backup.rollbackVerified ? 'Reverted.' : 'Rollback incomplete — inspect git status.'}`,
        2
      );
    }

    // Never silently commit new/untracked files generated by the verify command itself.
    const preSet = new Set(preVerifyFiles.map(normalizeRelPath));
    const verifyGenerated = postVerifyFiles.filter((f) => !preSet.has(normalizeRelPath(f)));
    if (verifyGenerated.length > 0) {
      const backup = safeRevertTo(repoRoot, session.lastSha);
      warnIfBackupFailed(backup);
      session.reverted.push({
        at: new Date().toISOString(),
        target: target || preVerifyFiles.join(', '),
        reason,
        confidence,
        files: preVerifyFiles,
        exitCode: 3,
        rollbackVerified: backup.rollbackVerified,
        backupDir: backup.backupDir,
        errorSnippet: `Verification generated untracked/extra file(s): ${verifyGenerated.join(', ')}`
      });
      saveSession(repoRoot, session);
      console.log(
        JSON.stringify(
          {
            status: 'reverted',
            revertedTo: session.lastSha,
            rollbackVerified: backup.rollbackVerified,
            exitCode: 3,
            verifyGeneratedFiles: verifyGenerated,
            backupDir: backup.backupDir,
            backedUpUntracked: backup.backedUp,
            backupFailed: backup.failedBackups,
            message:
              'Verification dirtied the working tree with new file(s). Add them to .gitignore or --clean instead of committing them.'
          },
          null,
          2
        )
      );
      process.exit(3);
    }

    // Explicit file-only staging (never blind `git add -A`) + pre-commit staged-diff verification.
    // Paths already removed from both disk and git index (via `git rm` / `git mv`) are already staged;
    // only invoke `git add --` for files present on disk or still tracked in the index.
    try {
      const toStage = [];
      for (const p of preVerifyFiles) {
        let onDisk = false;
        try {
          lstatSync(resolve(repoRoot, p));
          onDisk = true;
        } catch {
          onDisk = false;
        }
        if (onDisk) {
          toStage.push(p);
        } else {
          const inIndex = gitRaw(['--literal-pathspecs', 'ls-files', '-z', '--', p], repoRoot).split('\0').filter(Boolean);
          if (inIndex.length > 0) {
            toStage.push(p);
          }
        }
      }
      if (toStage.length > 0) {
        git(['--literal-pathspecs', 'add', '--', ...toStage], repoRoot);
      }
    } catch (err) {
      try {
        git(['reset', 'HEAD', '--'], repoRoot);
      } catch {
        // ignore
      }
      const detail = (err && err.stderr ? String(err.stderr).trim() : '') || (err instanceof Error ? err.message : String(err));
      fail(`Failed to stage verified cut file(s): ${detail}`);
    }
    const stagedFiles = gitRaw(['diff', '--cached', '--name-only', '--no-renames', '-z'], repoRoot)
      .split('\0')
      .filter(Boolean);
    if (stagedFiles.length === 0) {
      fail('No staged changes remained after explicit staging.');
    }
    const unexpectedStaged = stagedFiles.filter((f) => !preSet.has(normalizeRelPath(f)));
    const stagedViolations = findProtectedViolations(stagedFiles, session.extraProtects ?? []);
    if (unexpectedStaged.length > 0 || stagedViolations.length > 0) {
      const backup = safeRevertTo(repoRoot, session.lastSha);
      warnIfBackupFailed(backup);
      if (stagedViolations.length > 0) {
        session.blocked.push({
          at: new Date().toISOString(),
          target: target || stagedFiles.join(', '),
          reason,
          confidence,
          violations: stagedViolations,
          backupDir: backup.backupDir
        });
        saveSession(repoRoot, session);
      }
      fail(
        `Refusing to commit unexpected or protected staged file(s): ${[...unexpectedStaged, ...stagedViolations].join(', ')}.`,
        stagedViolations.length > 0 ? 2 : 1
      );
    }

    const summaryTarget = target || stagedFiles[0];
    const commitMsg = `provedead: cut ${summaryTarget}\n\nProvedead-Reason: ${reason}\nProvedead-Confidence: ${confidence}\nProvedead-Mode: ${sessionMode}\nProvedead-Verify: ${session.verifyCmd} (PASS, ${verify.mode}, ${verify.durationMs}ms)`;
    try {
      git(['commit', '-m', commitMsg], repoRoot);
    } catch (err) {
      try {
        git(['reset', 'HEAD', '--'], repoRoot);
      } catch {
        // ignore
      }
      const detail = tailLines(
        [(err && err.stderr ? String(err.stderr) : ''), (err && err.stdout ? String(err.stdout) : '')]
          .filter(Boolean)
          .join('\n'),
        15
      );
      fail(
        `git commit failed (staged changes were reset to keep the index clean). Fix git identity/hooks and re-run \`commit-cut\`, or run \`provedead.mjs abort\` to discard.${detail ? `\n${detail}` : ''}`
      );
    }

    const newSha = git(['rev-parse', 'HEAD'], repoRoot);
    const numstat = getNumstat(repoRoot, session.lastSha, newSha);
    session.lastSha = newSha;
    session.lastVerifySteps = verify.steps;
    session.cuts.push({
      at: new Date().toISOString(),
      sha: newSha,
      target: summaryTarget,
      reason,
      confidence,
      mode: sessionMode,
      files: stagedFiles,
      loc: numstat,
      verifyMode: verify.mode,
      verifySteps: verify.steps,
      verifyDurationMs: verify.durationMs
    });
    saveSession(repoRoot, session);

    console.log(
      JSON.stringify(
        {
          status: 'committed',
          sha: newSha,
          target: summaryTarget,
          mode: sessionMode,
          confidence,
          stagedFiles,
          files: stagedFiles,
          loc: numstat,
          verifyMode: verify.mode,
          verifySteps: verify.steps,
          verifyDurationMs: verify.durationMs
        },
        null,
        2
      )
    );
  });
}

async function cmdSkip(flags) {
  const repoRoot = getRepoRoot();
  await withRepoLock(repoRoot, () => {
    const session = loadSession(repoRoot);
    assertSessionIntegrity(repoRoot, session);
    const target = requireSingleStringFlag(flags, 'target');
    const reason = requireSingleStringFlag(flags, 'reason');
    if (!target || !reason) {
      fail('Usage: skip --target "<file or symbol>" --reason "<why kept/skipped>"');
    }
    session.skipped.push({ at: new Date().toISOString(), target, reason });
    saveSession(repoRoot, session);
    console.log(JSON.stringify({ status: 'skipped-recorded', target, reason }));
  });
}

function cmdStatus() {
  const repoRoot = getRepoRoot();
  const session = loadSession(repoRoot);
  const dirty = getWorkingTreeFiles(repoRoot);
  console.log(
    JSON.stringify(
      {
        version: session.version ?? VERSION,
        mode: session.mode ?? 'assisted',
        cutBranch: session.cutBranch,
        baseBranch: session.baseBranch ?? '(detached)',
        baseSha: session.baseSha,
        lastSha: session.lastSha,
        verifyCmd: session.verifyCmd,
        timeoutSec: session.timeoutSec ?? DEFAULT_TIMEOUT_SEC,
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

async function cmdReceipt(flags) {
  const repoRoot = getRepoRoot();
  await withRepoLock(repoRoot, () => {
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
            mode: session.mode ?? 'assisted',
            cutBranch: session.cutBranch,
            baseBranch: session.baseBranch ?? '(detached)',
            baseSha: session.baseSha,
            headSha: session.lastSha,
            verifyCmd: session.verifyCmd,
            baselineSteps: session.baselineSteps ?? [],
            finalVerifySteps: session.lastVerifySteps ?? session.baselineSteps ?? [],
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
      if (flags.close) removeSession(repoRoot);
      return;
    }

    const gateSummaryLines = [];
    if (Array.isArray(session.baselineSteps) && session.baselineSteps.length > 1) {
      const afterSteps = session.lastVerifySteps ?? session.baselineSteps;
      const parts = session.baselineSteps.map((b, idx) => {
        const a = afterSteps[idx];
        return `${b.name} (${b.status.toUpperCase()} ${b.durationMs}ms -> ${a ? `${a.status.toUpperCase()} ${a.durationMs}ms` : 'n/a'})`;
      });
      gateSummaryLines.push(`Gates:     ${parts.join(', ')}`);
    }

    const lines = [
      `PROVEDEAD RECEIPT (branch: ${session.cutBranch}, mode: ${session.mode ?? 'assisted'})`,
      '────────────────────────────────────────────────────────────',
      `Base:      ${session.baseBranch ?? '(detached)'} @ ${session.baseSha.slice(0, 8)}`,
      `Head:      ${session.cutBranch} @ ${session.lastSha.slice(0, 8)} (${session.cuts.length} atomic commit(s))`,
      `Diff:      +${totalLoc.added} / -${totalLoc.deleted} lines (net ${totalLoc.net}) across ${totalLoc.filesChanged} file(s)`,
      `Verify:    ${session.verifyCmd} (PASS on every committed cut)`,
      ...gateSummaryLines,
      ...(session.cleanDirs?.length ? [`Cleaned:   ${session.cleanDirs.join(', ')} before every verify`] : []),
      `Reverted:  ${session.reverted.length} cut(s) failed verification`,
      `Blocked:   ${session.blocked.length} cut(s) blocked by safety gates`,
      `Skipped:   ${session.skipped.length} candidate(s) kept intentionally`
    ];

    if (session.cuts.length > 0) {
      lines.push('', 'Committed Cuts:');
      for (const c of session.cuts) {
        const confTag = c.confidence ? ` [${c.confidence}]` : '';
        lines.push(`  - [${c.sha.slice(0, 7)}]${confTag} ${c.target} (+${c.loc.added}/-${c.loc.deleted}) — ${c.reason}`);
      }
    }
    if (session.reverted.length > 0) {
      lines.push('', 'Auto-Reverted:');
      for (const r of session.reverted) {
        lines.push(`  - ${r.target} (exit ${r.exitCode}${r.timedOut ? ', timeout' : ''})`);
      }
    }
    if (session.blocked.length > 0) {
      lines.push('', 'Blocked (Safety Gates):');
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
      lines.push('', `Logged to: ${historyPath} (run \`node provedead.mjs board\` to view 0V Audit Bench)`);
    }
    console.log(lines.join('\n'));
    if (flags.close) removeSession(repoRoot);
  });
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

async function cmdAbort() {
  const repoRoot = getRepoRoot();
  await withRepoLock(repoRoot, () => {
    const session = loadSession(repoRoot);
    const currentBranch = git(['rev-parse', '--abbrev-ref', 'HEAD'], repoRoot);
    const baseTarget = session.baseDetached ? session.baseSha : session.baseBranch;
    const warnings = [];
    let backup = { backupDir: null, backedUp: [], failedBackups: [], rollbackVerified: true };

    if (currentBranch === session.cutBranch) {
      backup = safeRevertTo(repoRoot, session.lastSha);
      warnIfBackupFailed(backup);
      if (backup.failedBackups.length > 0 || !backup.rollbackVerified) {
        fail(
          `Abort halted before switching branches because rollback was not verified${backup.failedBackups.length ? ` (backup failed for: ${backup.failedBackups.map((f) => f.file).join(', ')})` : ''}. Inspect git status before continuing.`
        );
      }
      try {
        git(['checkout', baseTarget], repoRoot);
      } catch {
        warnings.push(`Could not checkout "${baseTarget}"; falling back to base commit ${session.baseSha.slice(0, 8)}.`);
        git(['checkout', session.baseSha], repoRoot);
      }
    } else {
      warnings.push(
        `Session was stale (current branch "${currentBranch}", expected "${session.cutBranch}"). Did not discard uncommitted edits on "${currentBranch}".`
      );
    }

    let deletedBranch = null;
    if (currentBranch === session.cutBranch && gitOk(['show-ref', '--verify', '--quiet', `refs/heads/${session.cutBranch}`], repoRoot)) {
      if (git(['rev-parse', '--abbrev-ref', 'HEAD'], repoRoot) !== session.cutBranch) {
        try {
          git(['branch', '-D', session.cutBranch], repoRoot);
          deletedBranch = session.cutBranch;
        } catch (err) {
          warnings.push(`Could not delete branch "${session.cutBranch}": ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    } else if (!gitOk(['show-ref', '--verify', '--quiet', `refs/heads/${session.cutBranch}`], repoRoot)) {
      warnings.push(`Branch "${session.cutBranch}" was already deleted.`);
    }

    removeSession(repoRoot);
    console.log(
      JSON.stringify(
        {
          status: 'aborted',
          restored: currentBranch === session.cutBranch ? baseTarget : currentBranch,
          deletedBranch,
          rollbackVerified: backup.rollbackVerified,
          backupDir: backup.backupDir,
          backedUpUntracked: backup.backedUp,
          warnings
        },
        null,
        2
      )
    );
  });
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
assertAllowedFlags(cmd, flags);

if (cmd === 'board') {
  cmdBoard(rest);
}

switch (cmd) {
  case 'scan':
    await cmdScan(flags);
    break;
  case 'init':
    await cmdInit(flags);
    break;
  case 'commit-cut':
    await cmdCommitCut(flags);
    break;
  case 'skip':
    await cmdSkip(flags);
    break;
  case 'status':
    cmdStatus();
    break;
  case 'receipt':
    await cmdReceipt(flags);
    break;
  case 'abort':
    await cmdAbort();
    break;
  default:
    console.error(`[provedead] Unknown command: "${cmd}". Run with --help for usage.`);
    process.exit(2);
}
