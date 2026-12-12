import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { renderMarkdownReport } from '../skills/provedead/scripts/ci-report.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const scriptPath = resolve(__dirname, '../skills/provedead/scripts/provedead.mjs');
const fixtureDir = resolve(__dirname, '../benchmarks/fixture');

function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function safeRm(target) {
  try {
    rmSync(target, { recursive: true, force: true, maxRetries: 12, retryDelay: 250 });
  } catch {
    // Ignore transient Windows handle lock on temp dir cleanup
  }
}

function runProvedead(args, cwd, extraEnv = {}) {
  const res = spawnSync(process.execPath, [scriptPath, ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 30_000,
    env: { ...process.env, ...extraEnv }
  });
  return {
    status: res.status,
    stdout: (res.stdout ?? '').trim(),
    stderr: (res.stderr ?? '').trim()
  };
}

function makeTempRepo(branchName = 'feature/billing') {
  const dir = mkdtempSync(join(tmpdir(), 'provedead-test-'));
  git(['init', '-b', branchName], dir);
  git(['config', 'core.autocrlf', 'false'], dir);
  git(['config', 'user.email', 'test@provedead.local'], dir);
  git(['config', 'user.name', 'Provedead Test'], dir);

  mkdirSync(join(dir, 'src'), { recursive: true });
  mkdirSync(join(dir, 'tests'), { recursive: true });

  writeFileSync(join(dir, '.gitignore'), 'dist/\n');
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({ name: 'mini', type: 'module', scripts: { test: 'node tests/app.test.mjs' } }, null, 2)
  );
  writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true, outDir: './dist' } }, null, 2));
  writeFileSync(join(dir, 'src/live.mjs'), 'export const add = (a, b) => a + b;\n');
  writeFileSync(join(dir, 'src/dead.mjs'), 'export const unused = () => 42;\n');
  writeFileSync(
    join(dir, 'tests/app.test.mjs'),
    "import assert from 'node:assert/strict';\nimport { add } from '../src/live.mjs';\nassert.equal(add(2, 3), 5);\n"
  );

  git(['add', '-A'], dir);
  git(['commit', '-m', 'init'], dir);
  const baseSha = git(['rev-parse', 'HEAD'], dir);
  return { dir, baseSha, branchName };
}

test('CLI exposes --help and --version cleanly', () => {
  const { dir } = makeTempRepo();
  try {
    const ver = runProvedead(['--version'], dir);
    assert.equal(ver.status, 0);
    assert.equal(ver.stdout, 'provedead 0.7.0');

    const help = runProvedead(['--help'], dir);
    assert.equal(help.status, 0);
    assert.match(help.stdout, /scan/);
    assert.match(help.stdout, /board/);
    assert.match(help.stdout, /\.provedead\.json/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('refuses trivial verification commands and dirty working trees', () => {
  const { dir } = makeTempRepo();
  try {
    const trivial = runProvedead(['init', '--verify', 'true'], dir);
    assert.notEqual(trivial.status, 0);
    assert.match(trivial.stderr, /trivial verification/i);

    writeFileSync(join(dir, 'src/untracked.mjs'), 'export const x = 1;\n');
    const dirty = runProvedead(['init', '--verify', 'node tests/app.test.mjs'], dir);
    assert.notEqual(dirty.status, 0);
    assert.match(dirty.stderr, /dirty/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('zero-flag init auto-detects verify command and untracked tsconfig outDir', () => {
  const { dir } = makeTempRepo();
  try {
    const init = runProvedead(['init'], dir);
    assert.equal(init.status, 0, init.stderr);
    const json = JSON.parse(init.stdout);
    assert.equal(json.verifySource, 'auto-detected');
    assert.match(json.verifyCmd, /test/);
    assert.deepEqual(json.cleanDirs, ['dist']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('.provedead.json loads project settings and is itself mechanically protected', () => {
  const { dir } = makeTempRepo();
  try {
    writeFileSync(
      join(dir, '.provedead.json'),
      JSON.stringify({ verify: 'node tests/app.test.mjs', clean: ['dist'], protect: ['src/sacred'] }, null, 2)
    );
    git(['add', '-A'], dir);
    git(['commit', '-m', 'add config'], dir);

    const init = runProvedead(['init'], dir);
    assert.equal(init.status, 0, init.stderr);
    const json = JSON.parse(init.stdout);
    assert.equal(json.verifySource, '.provedead.json');
    assert.equal(json.verifyCmd, 'node tests/app.test.mjs');
    assert.deepEqual(json.cleanDirs, ['dist']);
    assert.deepEqual(json.extraProtects, ['src/sacred']);

    // Editing .provedead.json during a session must be blocked & reverted
    writeFileSync(join(dir, '.provedead.json'), '{"verify":"true"}');
    const block = runProvedead(['commit-cut', '--reason', 'tamper config'], dir);
    assert.equal(block.status, 2);
    assert.match(readFileSync(join(dir, '.provedead.json'), 'utf8'), /node tests\/app\.test\.mjs/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('refuses broken baseline and cleans up temporary branch', () => {
  const { dir, branchName } = makeTempRepo();
  try {
    const res = runProvedead(['init', '--verify', 'node -e "process.exit(1)"'], dir);
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /Baseline verification failed/i);
    assert.equal(git(['rev-parse', '--abbrev-ref', 'HEAD'], dir), branchName);
    assert.equal(git(['branch', '--list', 'provedead/*'], dir), '');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('reverts cleanly after git add, git rm, and running from a subdirectory', () => {
  const { dir } = makeTempRepo();
  try {
    assert.equal(runProvedead(['init', '--verify', 'node tests/app.test.mjs'], dir).status, 0);

    git(['rm', 'src/live.mjs'], dir);
    const rev1 = runProvedead(['commit-cut', '--reason', 'bad delete'], join(dir, 'src'));
    assert.equal(rev1.status, 3);
    assert.equal(existsSync(join(dir, 'src/live.mjs')), true);
    assert.equal(git(['status', '--porcelain'], dir), '');

    writeFileSync(join(dir, 'src/live.mjs'), 'export const add = (a, b) => a - b;\n');
    writeFileSync(join(dir, 'src/temp-junk.mjs'), 'export const junk = 1;\n');
    git(['add', 'src/live.mjs'], dir);
    const rev2 = runProvedead(['commit-cut', '--reason', 'bad edit'], join(dir, 'src'));
    assert.equal(rev2.status, 3);
    assert.match(readFileSync(join(dir, 'src/live.mjs'), 'utf8'), /a \+ b/);
    assert.equal(existsSync(join(dir, 'src/temp-junk.mjs')), false);
    assert.equal(git(['status', '--porcelain'], dir), '');
    // Verify untracked file was backed up safely instead of silently destroyed!
    const rev2Json = JSON.parse(rev2.stdout);
    assert.ok(rev2Json.backupDir, 'Expected backupDir for untracked files');
    assert.deepEqual(rev2Json.backedUpUntracked, ['src/temp-junk.mjs']);
    assert.equal(
      readFileSync(join(rev2Json.backupDir, 'src/temp-junk.mjs'), 'utf8'),
      'export const junk = 1;\n'
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('blocks protected paths across JS/TS, Python, Go, Rust, CI, and custom --protect', () => {
  const { dir } = makeTempRepo();
  try {
    mkdirSync(join(dir, '.github/workflows'), { recursive: true });
    mkdirSync(join(dir, 'src/sacred'), { recursive: true });
    writeFileSync(join(dir, '.github/workflows/ci.yml'), 'name: ci\n');
    writeFileSync(join(dir, 'next.config.mjs'), 'export default {};\n');
    writeFileSync(join(dir, 'biome.json'), '{}\n');
    writeFileSync(join(dir, 'test_auth.py'), 'def test_ok(): pass\n');
    writeFileSync(join(dir, 'handler_test.go'), 'package main\n');
    writeFileSync(join(dir, 'Cargo.toml'), '[package]\nname="x"\n');
    writeFileSync(join(dir, 'src/sacred/billing.mjs'), 'export const charge = () => true;\n');
    git(['add', '-A'], dir);
    git(['commit', '-m', 'add extra configs'], dir);

    const init = runProvedead(
      ['init', '--verify', 'node tests/app.test.mjs', '--protect', 'src/sacred'],
      dir
    );
    assert.equal(init.status, 0, init.stderr);

    const targets = [
      'tests/app.test.mjs',
      'tsconfig.json',
      'package.json',
      '.github/workflows/ci.yml',
      'next.config.mjs',
      'biome.json',
      'test_auth.py',
      'handler_test.go',
      'Cargo.toml',
      'src/sacred/billing.mjs'
    ];

    for (const rel of targets) {
      const full = join(dir, rel);
      const before = readFileSync(full, 'utf8');
      writeFileSync(full, `${before}\n// modified\n`);
      const res = runProvedead(['commit-cut', '--reason', `edit ${rel}`], dir);
      assert.equal(res.status, 2, `Expected ${rel} to be blocked (got ${res.status})`);
      assert.equal(readFileSync(full, 'utf8'), before, `${rel} must be reverted intact`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('--clean wipes stale dist/ artifacts so deleted source cannot falsely pass, and refuses unsafe paths', () => {
  const { dir } = makeTempRepo();
  try {
    assert.notEqual(
      runProvedead(['init', '--verify', 'node tests/app.test.mjs', '--clean', '../outside'], dir).status,
      0
    );
    assert.notEqual(
      runProvedead(['init', '--verify', 'node tests/app.test.mjs', '--clean', '.git'], dir).status,
      0
    );
    const trackedReject = runProvedead(
      ['init', '--verify', 'node tests/app.test.mjs', '--clean', 'src'],
      dir
    );
    assert.notEqual(trackedReject.status, 0);
    assert.match(trackedReject.stderr, /git-tracked files/i);

    writeFileSync(
      join(dir, 'build.mjs'),
      "import { cpSync, mkdirSync } from 'node:fs'; mkdirSync('dist', { recursive: true }); cpSync('src', 'dist', { recursive: true });\n"
    );
    writeFileSync(
      join(dir, 'tests/dist.test.mjs'),
      "import assert from 'node:assert/strict';\nimport { add } from '../dist/live.mjs';\nassert.equal(add(2, 3), 5);\n"
    );
    git(['add', '-A'], dir);
    git(['commit', '-m', 'add dist build'], dir);

    const init = runProvedead(
      ['init', '--verify', 'node build.mjs && node tests/dist.test.mjs', '--clean', 'dist'],
      dir
    );
    assert.equal(init.status, 0, init.stderr);

    rmSync(join(dir, 'src/live.mjs'));
    const rev = runProvedead(['commit-cut', '--reason', 'stale dist trap'], dir);
    assert.equal(rev.status, 3);
    assert.equal(existsSync(join(dir, 'src/live.mjs')), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('detects rogue git commit made outside the harness', () => {
  const { dir } = makeTempRepo();
  try {
    assert.equal(runProvedead(['init', '--verify', 'node tests/app.test.mjs'], dir).status, 0);
    rmSync(join(dir, 'src/dead.mjs'));
    git(['add', '-A'], dir);
    git(['commit', '-m', 'rogue agent commit'], dir);

    const check = runProvedead(['commit-cut', '--reason', 'sneaky'], dir);
    assert.equal(check.status, 1);
    assert.match(check.stderr, /Rogue commit detected/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('abort handles stale session gracefully without discarding edits on another branch', () => {
  const { dir, branchName } = makeTempRepo();
  try {
    const init = runProvedead(['init', '--verify', 'node tests/app.test.mjs'], dir);
    assert.equal(init.status, 0);
    const { cutBranch } = JSON.parse(init.stdout);

    git(['checkout', branchName], dir);
    git(['branch', '-D', cutBranch], dir);
    writeFileSync(join(dir, 'src/live.mjs'), 'export const add = (a, b) => a + b + 0;\n');

    const ab = runProvedead(['abort'], dir);
    assert.equal(ab.status, 0, ab.stderr);
    const abJson = JSON.parse(ab.stdout);
    assert.equal(abJson.status, 'aborted');
    assert.ok(abJson.warnings.length >= 1);
    assert.match(readFileSync(join(dir, 'src/live.mjs'), 'utf8'), /\+ 0/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('scan --json runs read-only and separates likely traps from candidate dead files', () => {
  const scanDir = mkdtempSync(join(tmpdir(), 'provedead-scan-'));
  try {
    git(['init', '-b', 'main'], scanDir);
    git(['config', 'user.email', 'test@provedead.local'], scanDir);
    git(['config', 'user.name', 'Test'], scanDir);
    writeFileSync(
      join(scanDir, 'package.json'),
      JSON.stringify({ name: 'scan-mini', type: 'module', scripts: { test: 'node -e "process.exit(0)"' } })
    );
    git(['add', '-A'], scanDir);
    git(['commit', '-m', 'init'], scanDir);

    const res = runProvedead(['scan', '--json'], scanDir);
    assert.equal(res.status, 0, res.stderr);
    const report = JSON.parse(res.stdout);
    assert.equal(report.ecosystem, 'js-ts');
    assert.match(report.detected.verify, /test/);
    assert.equal(git(['status', '--porcelain'], scanDir), '');

    // If fixture has node_modules installed locally, also assert trap pre-screening works on real knip/eslint
    if (existsSync(join(fixtureDir, 'node_modules/.bin'))) {
      const fixRes = runProvedead(['scan', '--json'], fixtureDir);
      assert.equal(fixRes.status, 0, fixRes.stderr);
      const fixReport = JSON.parse(fixRes.stdout);
      assert.equal(fixReport.analyzers.knip.available, true);
      assert.equal(fixReport.analyzers.eslint.available, true);
      assert.ok(fixReport.summary.likelyTrapFiles >= 3, 'Expected trap hints for SDK/worker/config/dynamic files');
      assert.ok(fixReport.summary.candidateDeadFiles >= 2, 'Expected dead candidates for date-format/replica cycle');
    }
  } finally {
    rmSync(scanDir, { recursive: true, force: true });
  }
});

test('atomic commit, worktree support, history logging, board HTML generation, and exact undo', () => {
  const { dir, branchName } = makeTempRepo('feature/billing');
  const wtDir = mkdtempSync(join(tmpdir(), 'provedead-wt-'));
  const histDir = mkdtempSync(join(tmpdir(), 'provedead-hist-'));
  const historyPath = join(histDir, 'history.jsonl');
  const boardOut = join(histDir, 'board.html');
  rmSync(wtDir, { recursive: true, force: true });

  try {
    git(['worktree', 'add', '-b', 'wt/cleanup-base', wtDir, branchName], dir);
    const wtBaseSha = git(['rev-parse', 'HEAD'], wtDir);
    const env = { PROVEDEAD_HISTORY_PATH: historyPath };

    const init = runProvedead(['init', '--verify', 'node tests/app.test.mjs'], wtDir, env);
    assert.equal(init.status, 0, init.stderr);
    const initJson = JSON.parse(init.stdout);
    assert.equal(initJson.baseBranch, 'wt/cleanup-base');

    rmSync(join(wtDir, 'src/dead.mjs'));
    const cut = runProvedead(['commit-cut', '--target', 'src/dead.mjs', '--reason', '0 refs'], wtDir, env);
    assert.equal(cut.status, 0, cut.stderr);
    assert.equal(JSON.parse(cut.stdout).loc.deleted, 1);

    assert.equal(
      runProvedead(['skip', '--target', 'src/live.mjs', '--reason', 'imported by tests'], wtDir, env).status,
      0
    );

    const textRcpt = runProvedead(['receipt'], wtDir, env);
    assert.equal(textRcpt.status, 0, textRcpt.stderr);
    assert.match(textRcpt.stdout, /Undo all:\r?\n  git checkout wt\/cleanup-base\r?\n  git branch -D provedead\/cut-/);

    const jsonRcpt = runProvedead(['receipt', '--json', '--close'], wtDir, env);
    assert.equal(jsonRcpt.status, 0, jsonRcpt.stderr);
    const rcptJson = JSON.parse(jsonRcpt.stdout);
    assert.equal(rcptJson.historyPath, historyPath);
    assert.equal(existsSync(historyPath), true);

    // Generate local 0V Audit Bench HTML from real recorded history
    const brd = runProvedead(['board', '--out', boardOut, '--no-open'], wtDir, env);
    assert.equal(brd.status, 0, brd.stderr);
    const brdJson = JSON.parse(brd.stdout);
    assert.equal(brdJson.sessionsLoaded, 1);
    const html = readFileSync(boardOut, 'utf8');
    assert.match(html, /0V AUDIT BENCH/);
    assert.match(html, /src\/dead\.mjs/);

    // Execute both printed undo commands sequentially
    for (const cmd of rcptJson.undoCommands) {
      const step = spawnSync(cmd, { cwd: wtDir, shell: true, encoding: 'utf8' });
      assert.equal(step.status, 0, step.stderr);
    }
    assert.equal(git(['rev-parse', 'HEAD'], wtDir), wtBaseSha);
    assert.equal(existsSync(join(wtDir, 'src/dead.mjs')), true);
    assert.equal(git(['status', '--porcelain'], wtDir), '');
  } finally {
    try {
      git(['worktree', 'remove', '--force', wtDir], dir);
    } catch {
      // ignore
    }
    rmSync(wtDir, { recursive: true, force: true });
    rmSync(histDir, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

test('refuses --clean symlink escape pointing outside the repository (critical)', () => {
  const { dir } = makeTempRepo();
  const outsideDir = mkdtempSync(join(tmpdir(), 'provedead-outside-'));
  const secretFile = join(outsideDir, 'keep-me.txt');
  writeFileSync(secretFile, 'important outside data\n');

  try {
    // Omit trailing slashes so git ignores both directories and POSIX symlinks on Linux/macOS
    writeFileSync(join(dir, '.gitignore'), 'dist\nescape-link\n');
    git(['add', '.gitignore'], dir);
    git(['commit', '-m', 'ignore link'], dir);

    const linkPath = join(dir, 'escape-link');
    let symlinkCreated = false;
    try {
      symlinkSync(outsideDir, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
      symlinkCreated = true;
    } catch {
      // Some restricted Windows sandboxes block symlinks/junctions; test passes gracefully if OS blocks creation
    }

    if (symlinkCreated) {
      const direct = runProvedead(['init', '--verify', 'node tests/app.test.mjs', '--clean', 'escape-link'], dir);
      assert.notEqual(direct.status, 0, 'Symlink --clean target must be refused');
      assert.match(direct.stderr, /symlink/i);

      const nested = runProvedead(
        ['init', '--verify', 'node tests/app.test.mjs', '--clean', 'escape-link/sub'],
        dir
      );
      assert.notEqual(nested.status, 0, 'Nested path through symlink must be refused');
      assert.match(nested.stderr, /symlink/i);

      // Mid-session symlink swap: init succeeds with normal dist/, then dist is replaced with symlink before commit-cut
      const initOk = runProvedead(['init', '--verify', 'node tests/app.test.mjs', '--clean', 'dist'], dir);
      assert.equal(initOk.status, 0, initOk.stderr);
      symlinkSync(outsideDir, join(dir, 'dist'), process.platform === 'win32' ? 'junction' : 'dir');
      rmSync(join(dir, 'src/dead.mjs'));
      const cutSwap = runProvedead(['commit-cut', '--reason', 'mid-session symlink test'], dir);
      assert.notEqual(cutSwap.status, 0, 'Mid-session symlink swap in --clean dir must be refused');
      assert.match(cutSwap.stderr, /symlink/i);
      assert.equal(readFileSync(secretFile, 'utf8'), 'important outside data\n');
    }
  } finally {
    safeRm(dir);
    safeRm(outsideDir);
  }
});

test('handles verification command timeout cleanly and reverts safely', () => {
  const { dir } = makeTempRepo();
  try {
    writeFileSync(
      join(dir, 'tests/slow-on-flag.mjs'),
      "import { existsSync } from 'node:fs';\nif (existsSync('src/trigger-timeout.txt')) { setTimeout(() => {}, 2_000); } else { process.exit(0); }\n"
    );
    git(['add', '-A'], dir);
    git(['commit', '-m', 'add timeout test script'], dir);

    const init = runProvedead(
      ['init', '--verify', 'node tests/slow-on-flag.mjs', '--timeout', '1'],
      dir
    );
    assert.equal(init.status, 0, init.stderr);

    writeFileSync(join(dir, 'src/trigger-timeout.txt'), 'slow\n');
    const rev = runProvedead(['commit-cut', '--reason', 'triggers timeout'], dir);
    assert.equal(rev.status, 3);
    const parsed = JSON.parse(rev.stdout);
    assert.equal(parsed.timedOut, true);
    assert.equal(parsed.exitCode, 124);
    assert.equal(git(['status', '--porcelain'], dir), '');
  } finally {
    safeRm(dir);
  }
});

test('refuses concurrent provedead operation when live lockfile is held, and recovers stale dead-PID lock', () => {
  const { dir } = makeTempRepo();
  try {
    const lockPath = join(dir, '.git', 'provedead.lock');
    // Live PID (current test runner) must block concurrent execution
    writeFileSync(lockPath, JSON.stringify({ pid: process.pid }));
    const liveBlocked = runProvedead(['init', '--verify', 'node tests/app.test.mjs'], dir);
    assert.notEqual(liveBlocked.status, 0);
    assert.match(liveBlocked.stderr, /holds the lock/i);

    // Dead PID stale lock must be automatically recovered
    writeFileSync(lockPath, JSON.stringify({ pid: 999999 }));
    const recovered = runProvedead(['init', '--verify', 'node tests/app.test.mjs'], dir);
    assert.equal(recovered.status, 0, recovered.stderr);
    assert.match(recovered.stderr, /Removing stale lock from dead process/i);
  } finally {
    safeRm(dir);
  }
});

test('auto-detects pnpm, yarn, and bun package managers from lockfiles', () => {
  const cases = [
    ['pnpm-lock.yaml', 'pnpm', /pnpm/],
    ['yarn.lock', 'yarn', /yarn/],
    ['bun.lock', 'bun', /bun/]
  ];
  for (const [lockfile, expectedPm, expectedCmdRe] of cases) {
    const { dir } = makeTempRepo();
    try {
      writeFileSync(join(dir, lockfile), '# lock\n');
      git(['add', lockfile], dir);
      git(['commit', '-m', `add ${lockfile}`], dir);
      const scan = runProvedead(['scan', '--json'], dir);
      assert.equal(scan.status, 0, scan.stderr);
      const json = JSON.parse(scan.stdout);
      assert.equal(json.packageManager, expectedPm);
      assert.match(json.detected.verify, expectedCmdRe);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('multi-language scan detects python, go, and rust ecosystems safely', () => {
  const langs = [
    ['pyproject.toml', '[project]\nname="app"\n', 'python', 'pytest'],
    ['go.mod', 'module example.com/app\ngo 1.22\n', 'go', 'go test ./...'],
    ['Cargo.toml', '[package]\nname="app"\nversion="0.1.0"\n', 'rust', 'cargo test']
  ];
  for (const [manifest, body, expectedEco, expectedVerify] of langs) {
    const dir = mkdtempSync(join(tmpdir(), `provedead-${expectedEco}-`));
    try {
      git(['init', '-b', 'main'], dir);
      git(['config', 'user.email', 'test@provedead.local'], dir);
      git(['config', 'user.name', 'Test'], dir);
      writeFileSync(join(dir, manifest), body);
      git(['add', '-A'], dir);
      git(['commit', '-m', 'init'], dir);

      const scan = runProvedead(['scan', '--json'], dir);
      assert.equal(scan.status, 0, scan.stderr);
      const json = JSON.parse(scan.stdout);
      assert.equal(json.ecosystem, expectedEco);
      assert.equal(json.detected.verify, expectedVerify);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('ci-report formats provedead scan JSON into idempotent PR markdown', () => {
  const md = renderMarkdownReport({
    ecosystem: 'js-ts',
    packageManager: 'pnpm',
    summary: { candidateDeadFiles: 1, likelyTrapFiles: 1, exportCandidates: 1, lintFindings: 1 },
    fileCandidates: [
      { file: 'src/utils/date-format.ts', classification: 'candidate-dead', hints: [] },
      { file: 'src/plugins/audit.ts', classification: 'likely-trap', hints: ['Dynamic import'] }
    ],
    exportCandidates: [{ file: 'src/strings.ts', line: 5, name: 'toUrlSlug', hints: [] }],
    lintFindings: [{ file: 'src/err.ts', line: 7, rule: 'no-unused-vars', message: 'next unused', hints: ['Check arity'] }]
  });
  assert.match(md, /<!-- provedead-pr-scan -->/);
  assert.match(md, /js-ts\/pnpm/);
  assert.match(md, /src\/utils\/date-format\.ts/);
  assert.match(md, /src\/plugins\/audit\.ts/);
  assert.match(md, /Check arity/);
});

test('preserves original untracked files intact when rollback backup fails (critical)', () => {
  const { dir } = makeTempRepo();
  try {
    const init = runProvedead(['init', '--verify', 'node tests/app.test.mjs'], dir);
    assert.equal(init.status, 0, init.stderr);

    // Block `.git/provedead-backups` by placing a regular file there so backup directory creation fails on all OSes
    writeFileSync(join(dir, '.git', 'provedead-backups'), 'block-dir-creation\n');

    // Break tracked file AND create unrelated untracked file
    writeFileSync(join(dir, 'src/live.mjs'), 'export const add = (a, b) => a - b;\n');
    writeFileSync(join(dir, 'src/precious-notes.txt'), 'do not delete me\n');

    const rev = runProvedead(['commit-cut', '--reason', 'triggers failed backup'], dir);
    assert.equal(rev.status, 3);
    const parsed = JSON.parse(rev.stdout);
    assert.equal(parsed.backupFailed.length, 1);
    assert.equal(parsed.backupFailed[0].file, 'src/precious-notes.txt');
    assert.match(rev.stderr, /preserved intact/i);

    // Tracked edit was reverted cleanly, AND untracked user file was NEVER deleted!
    assert.match(readFileSync(join(dir, 'src/live.mjs'), 'utf8'), /a \+ b/);
    assert.equal(existsSync(join(dir, 'src/precious-notes.txt')), true);
    assert.equal(readFileSync(join(dir, 'src/precious-notes.txt'), 'utf8'), 'do not delete me\n');
  } finally {
    safeRm(dir);
  }
});

test('enforces explicit git staging: rejects out-of-scope --files and verify-generated files', () => {
  // Part A: --files scope check preserves unrelated edits without discarding them
  const repoA = makeTempRepo();
  try {
    assert.equal(runProvedead(['init', '--verify', 'node tests/app.test.mjs'], repoA.dir).status, 0);
    rmSync(join(repoA.dir, 'src/dead.mjs'));
    writeFileSync(join(repoA.dir, 'src/unrelated.txt'), 'keep my wip\n');

    const blocked = runProvedead(
      ['commit-cut', '--files', 'src/dead.mjs', '--reason', 'only cut dead file'],
      repoA.dir
    );
    assert.equal(blocked.status, 1);
    assert.match(blocked.stderr, /Out-of-scope/i);
    assert.equal(readFileSync(join(repoA.dir, 'src/unrelated.txt'), 'utf8'), 'keep my wip\n');

    // Remove unrelated file and commit with explicit --files
    rmSync(join(repoA.dir, 'src/unrelated.txt'));
    const ok = runProvedead(
      ['commit-cut', '--files', 'src/dead.mjs', '--reason', 'only cut dead file'],
      repoA.dir
    );
    assert.equal(ok.status, 0, ok.stderr);
    const okJson = JSON.parse(ok.stdout);
    assert.deepEqual(okJson.stagedFiles, ['src/dead.mjs']);
    assert.equal(git(['show', '--pretty=format:', '--name-only', 'HEAD'], repoA.dir), 'src/dead.mjs');
  } finally {
    safeRm(repoA.dir);
  }

  // Part B: reject files generated by the verify script itself instead of silently committing them
  const repoB = makeTempRepo();
  try {
    writeFileSync(
      join(repoB.dir, 'tests/noisy-verify.mjs'),
      "import { existsSync, writeFileSync } from 'node:fs';\nif (!existsSync('src/dead.mjs')) { writeFileSync('verify-junk.log', 'generated by runner\\n'); }\n"
    );
    git(['add', '-A'], repoB.dir);
    git(['commit', '-m', 'add noisy verify'], repoB.dir);

    const init = runProvedead(['init', '--verify', 'node tests/noisy-verify.mjs'], repoB.dir);
    assert.equal(init.status, 0, init.stderr);

    rmSync(join(repoB.dir, 'src/dead.mjs'));
    const rev = runProvedead(['commit-cut', '--reason', 'dead file'], repoB.dir);
    assert.equal(rev.status, 3);
    const parsed = JSON.parse(rev.stdout);
    assert.deepEqual(parsed.verifyGeneratedFiles, ['verify-junk.log']);
    assert.equal(existsSync(join(repoB.dir, 'src/dead.mjs')), true);
    assert.equal(existsSync(join(repoB.dir, 'verify-junk.log')), false);
  } finally {
    safeRm(repoB.dir);
  }
});

test('runs array and simple string verify commands in direct (shell:false) mode', () => {
  const { dir } = makeTempRepo();
  try {
    writeFileSync(
      join(dir, '.provedead.json'),
      JSON.stringify({ verify: ['node', 'tests/app.test.mjs'], clean: ['dist'] }, null, 2)
    );
    git(['add', '-A'], dir);
    git(['commit', '-m', 'add array verify config'], dir);

    const scan = runProvedead(['scan', '--json'], dir);
    assert.equal(scan.status, 0, scan.stderr);
    const scanJson = JSON.parse(scan.stdout);
    assert.equal(scanJson.detected.verify, 'node tests/app.test.mjs');
    assert.equal(scanJson.detected.verifyMode, 'direct');

    const init = runProvedead(['init'], dir);
    assert.equal(init.status, 0, init.stderr);
    const initJson = JSON.parse(init.stdout);
    assert.equal(initJson.verifyMode, 'direct');

    rmSync(join(dir, 'src/dead.mjs'));
    const cut = runProvedead(['commit-cut', '--reason', 'unused helper'], dir);
    assert.equal(cut.status, 0, cut.stderr);
    const cutJson = JSON.parse(cut.stdout);
    assert.equal(cutJson.verifyMode, 'direct');
  } finally {
    safeRm(dir);
  }

  // Verify compound shell command still works in shell mode
  const repoShell = makeTempRepo();
  try {
    const init = runProvedead(
      ['init', '--verify', 'node tests/app.test.mjs && node tests/app.test.mjs'],
      repoShell.dir
    );
    assert.equal(init.status, 0, init.stderr);
    assert.equal(JSON.parse(init.stdout).verifyMode, 'shell');
  } finally {
    safeRm(repoShell.dir);
  }
});

test('built-in zero-dep JS/TS fallback scanner works without knip/eslint and without a src/ directory', () => {
  const dir = mkdtempSync(join(tmpdir(), 'provedead-builtin-'));
  try {
    git(['init', '-b', 'main'], dir);
    git(['config', 'core.autocrlf', 'false'], dir);
    git(['config', 'user.email', 'test@provedead.local'], dir);
    git(['config', 'user.name', 'Test'], dir);

    mkdirSync(join(dir, 'hooks'), { recursive: true });
    mkdirSync(join(dir, 'scripts'), { recursive: true });
    mkdirSync(join(dir, 'docs'), { recursive: true });

    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify(
        {
          name: 'no-src-repo',
          type: 'module',
          main: './hooks/entry.mjs',
          scripts: { test: 'node -e "process.exit(0)"' }
        },
        null,
        2
      )
    );
    writeFileSync(join(dir, 'hooks/helper.mjs'), 'export const liveFn = () => 1;\nexport const deadExport = () => 2;\n');
    writeFileSync(
      join(dir, 'hooks/entry.mjs'),
      "import { liveFn, unusedImport } from './helper.mjs';\nfunction unusedLocalFn() { return 9; }\nconsole.log(liveFn());\n"
    );
    writeFileSync(join(dir, 'hooks/orphan.mjs'), 'export const nobodyCallsMe = () => 0;\n');
    writeFileSync(join(dir, 'scripts/release.mjs'), 'console.log("manual release");\n');
    writeFileSync(join(dir, 'docs/RELEASING.md'), 'Run `node scripts/release.mjs` manually.\n');

    git(['add', '-A'], dir);
    git(['commit', '-m', 'init non-src repo'], dir);

    const scan = runProvedead(['scan', '--json'], dir);
    assert.equal(scan.status, 0, scan.stderr);
    const json = JSON.parse(scan.stdout);
    assert.equal(json.scanStatus, 'fallback');
    assert.equal(json.analyzers.builtin.available, true);

    const deadFiles = json.fileCandidates.filter((c) => c.classification === 'candidate-dead').map((c) => c.file);
    const trapFiles = json.fileCandidates.filter((c) => c.classification === 'likely-trap').map((c) => c.file);
    assert.deepEqual(deadFiles, ['hooks/orphan.mjs']);
    assert.ok(trapFiles.includes('scripts/release.mjs'), 'Docs-referenced manual script must be classified as likely-trap');
    assert.ok(!deadFiles.includes('hooks/entry.mjs'), 'package.json main entrypoint must not be flagged dead');

    assert.ok(json.exportCandidates.some((e) => e.file === 'hooks/helper.mjs' && e.name === 'deadExport'));
    assert.ok(json.lintFindings.some((l) => l.rule === 'builtin:unused-import' && l.message.includes('unusedImport')));
    assert.ok(json.lintFindings.some((l) => l.rule === 'builtin:unused-local-fn' && l.message.includes('unusedLocalFn')));
  } finally {
    safeRm(dir);
  }
});

test('ci-report surfaces clear unscanned and fallback status banners honestly', () => {
  const unscannedMd = renderMarkdownReport({
    ecosystem: 'python',
    scanStatus: 'unscanned',
    summary: { candidateDeadFiles: 0, likelyTrapFiles: 0, exportCandidates: 0, lintFindings: 0 },
    fileCandidates: [],
    exportCandidates: [],
    lintFindings: []
  });
  assert.match(unscannedMd, /Unscanned:/i);
  assert.match(unscannedMd, /do not guarantee/i);

  const fallbackMd = renderMarkdownReport({
    ecosystem: 'js-ts',
    packageManager: 'npm',
    scanStatus: 'fallback',
    summary: { candidateDeadFiles: 0, likelyTrapFiles: 0, exportCandidates: 0, lintFindings: 0 },
    fileCandidates: [],
    exportCandidates: [],
    lintFindings: []
  });
  assert.match(fallbackMd, /Built-in zero-dep fallback scanner used/i);
});

test('tail-truncates huge baseline verification failures cleanly while preserving final error', () => {
  const { dir } = makeTempRepo();
  try {
    writeFileSync(
      join(dir, 'tests/noisy-fail.mjs'),
      "for (let i = 1; i <= 120; i++) console.log('noise line ' + i);\nconsole.error('FINAL_ROOT_CAUSE_MARKER');\nprocess.exit(1);\n"
    );
    git(['add', '-A'], dir);
    git(['commit', '-m', 'add noisy failing test'], dir);

    const init = runProvedead(['init', '--verify', 'node tests/noisy-fail.mjs'], dir);
    assert.notEqual(init.status, 0);
    assert.match(init.stderr, /earlier line\(s\) omitted/i);
    assert.match(init.stderr, /FINAL_ROOT_CAUSE_MARKER/);
    assert.ok(!init.stderr.includes('noise line 1\n'), 'Early noise lines should be trimmed');
  } finally {
    safeRm(dir);
  }
});

test('built-in fallback scanner catches isolated mutual dead cycles (A <-> B) without false positives', () => {
  const dir = mkdtempSync(join(tmpdir(), 'provedead-cycle-'));
  try {
    git(['init', '-b', 'main'], dir);
    git(['config', 'core.autocrlf', 'false'], dir);
    git(['config', 'user.email', 'test@provedead.local'], dir);
    git(['config', 'user.name', 'Test'], dir);

    mkdirSync(join(dir, 'src'), { recursive: true });
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({ name: 'cycle-test', type: 'module', main: './src/index.ts', scripts: { test: 'node -e "process.exit(0)"' } }, null, 2)
    );
    writeFileSync(join(dir, 'src/index.ts'), "import { aLive } from './live-a.js';\nconsole.log(aLive());\n");
    writeFileSync(join(dir, 'src/live-a.ts'), "import { bLive } from './live-b.js';\nexport const aLive = () => bLive();\n");
    writeFileSync(join(dir, 'src/live-b.ts'), "import { aLive } from './live-a.js';\nexport const bLive = () => typeof aLive;\n");
    // Isolated dead cycle (0 external callers)
    writeFileSync(join(dir, 'src/replica-a.ts'), "import { stepB } from './replica-b.js';\nexport const stepA = () => stepB();\n");
    writeFileSync(join(dir, 'src/replica-b.ts'), "import { stepA } from './replica-a.js';\nexport const stepB = () => stepA();\n");

    git(['add', '-A'], dir);
    git(['commit', '-m', 'init cycle repo'], dir);

    const scan = runProvedead(['scan', '--json'], dir);
    assert.equal(scan.status, 0, scan.stderr);
    const json = JSON.parse(scan.stdout);
    assert.equal(json.scanStatus, 'fallback');

    const deadFiles = json.fileCandidates.filter((c) => c.classification === 'candidate-dead').map((c) => c.file).sort();
    assert.deepEqual(deadFiles, ['src/replica-a.ts', 'src/replica-b.ts']);
    assert.ok(!deadFiles.includes('src/live-a.ts'), 'Reachable live cycle must not be flagged dead');
    assert.ok(!deadFiles.includes('src/live-b.ts'), 'Reachable live cycle must not be flagged dead');
  } finally {
    safeRm(dir);
  }
});

test('timeout terminates entire grandchild process tree so spawned background processes cannot survive', async () => {
  const { dir } = makeTempRepo();
  const sentinelDir = mkdtempSync(join(tmpdir(), 'provedead-sentinel-'));
  const sentinelFile = join(sentinelDir, 'grandchild-survived.txt');

  try {
    writeFileSync(
      join(dir, 'tests/spawn-grandchild.mjs'),
      [
        "import { existsSync } from 'node:fs';",
        "import { spawn } from 'node:child_process';",
        "if (!existsSync('src/trigger-grandchild.txt')) process.exit(0);",
        `const sentinel = ${JSON.stringify(sentinelFile)};`,
        "const child = spawn(process.execPath, ['-e', 'import(\"node:fs\").then(fs => setTimeout(() => fs.writeFileSync(process.argv[1], \"ALIVE\"), 1800))', sentinel], { stdio: 'ignore' });",
        "setTimeout(() => { child.kill(); process.exit(0); }, 10_000);"
      ].join('\n') + '\n'
    );
    git(['add', '-A'], dir);
    git(['commit', '-m', 'add grandchild timeout test'], dir);

    const init = runProvedead(
      ['init', '--verify', 'node tests/spawn-grandchild.mjs', '--timeout', '1'],
      dir
    );
    assert.equal(init.status, 0, init.stderr);

    writeFileSync(join(dir, 'src/trigger-grandchild.txt'), 'trigger\n');
    const rev = runProvedead(['commit-cut', '--reason', 'triggers grandchild timeout'], dir);
    assert.equal(rev.status, 3);
    const parsed = JSON.parse(rev.stdout);
    assert.equal(parsed.timedOut, true);
    assert.equal(parsed.exitCode, 124);

    // Wait longer than the grandchild's 1800ms timer to prove it was actually killed
    await new Promise((r) => setTimeout(r, 2200));
    assert.equal(existsSync(sentinelFile), false, 'Grandchild process should have been killed with the process tree');
  } finally {
    safeRm(dir);
    safeRm(sentinelDir);
  }
});

test('handles non-ASCII (UTF-8 Thai/accented) and space-containing filenames cleanly across scan, commit-cut, and rollback', () => {
  const { dir } = makeTempRepo();
  try {
    // Force Git's default quotepath=true so this test catches octal-escaped UTF-8 path regressions!
    git(['config', 'core.quotepath', 'true'], dir);

    writeFileSync(join(dir, 'src/ทดสอบ-dead.mjs'), 'export const deadThai = () => 0;\n');
    writeFileSync(join(dir, 'src/café helper.mjs'), 'export const deadCafe = () => 1;\n');
    writeFileSync(join(dir, 'src/live-résumé.mjs'), 'export const ok = () => true;\n');
    writeFileSync(
      join(dir, 'tests/app.test.mjs'),
      "import assert from 'node:assert/strict';\nimport { add } from '../src/live.mjs';\nimport { ok } from '../src/live-résumé.mjs';\nassert.equal(add(2, 3), 5);\nassert.equal(ok(), true);\n"
    );
    git(['add', '-A'], dir);
    git(['commit', '-m', 'add non-ascii files'], dir);

    // 1. Scan must decode non-ASCII filenames cleanly
    const scan = runProvedead(['scan', '--json'], dir);
    assert.equal(scan.status, 0, scan.stderr);
    const scanJson = JSON.parse(scan.stdout);
    const deadFiles = scanJson.fileCandidates.map((c) => c.file);
    assert.ok(deadFiles.includes('src/ทดสอบ-dead.mjs'), `Expected Thai dead file in scan: ${deadFiles.join(', ')}`);
    assert.ok(deadFiles.includes('src/café helper.mjs'), `Expected accented+space dead file in scan: ${deadFiles.join(', ')}`);

    // 2. Init & commit-cut deleting non-ASCII + space-containing files must succeed with clean tree
    const init = runProvedead(['init', '--verify', 'node tests/app.test.mjs'], dir);
    assert.equal(init.status, 0, init.stderr);

    rmSync(join(dir, 'src/ทดสอบ-dead.mjs'));
    rmSync(join(dir, 'src/café helper.mjs'));
    const cut = runProvedead(['commit-cut', '--reason', 'remove non-ASCII dead files'], dir);
    assert.equal(cut.status, 0, cut.stderr);
    const cutJson = JSON.parse(cut.stdout);
    assert.deepEqual(cutJson.stagedFiles.sort(), ['src/café helper.mjs', 'src/ทดสอบ-dead.mjs'].sort());
    assert.equal(git(['status', '--porcelain'], dir), '');

    // 3. Rollback with non-ASCII tracked edit + non-ASCII untracked file must revert & back up cleanly
    writeFileSync(join(dir, 'src/live-résumé.mjs'), 'export const ok = () => false;\n');
    writeFileSync(join(dir, 'src/บันทึก-ค้างไว้.txt'), 'keep thai notes\n');
    const rev = runProvedead(['commit-cut', '--reason', 'bad non-ascii edit'], dir);
    assert.equal(rev.status, 3);
    const revJson = JSON.parse(rev.stdout);
    assert.deepEqual(revJson.backedUpUntracked, ['src/บันทึก-ค้างไว้.txt']);
    assert.equal(readFileSync(join(revJson.backupDir, 'src/บันทึก-ค้างไว้.txt'), 'utf8'), 'keep thai notes\n');
    assert.match(readFileSync(join(dir, 'src/live-résumé.mjs'), 'utf8'), /return|true/);
    assert.equal(git(['status', '--porcelain'], dir), '');
  } finally {
    safeRm(dir);
  }
});

test('commit-cut succeeds when deletion or rename was already staged via git rm / git mv (Issue #1)', () => {
  const { dir } = makeTempRepo();
  try {
    writeFileSync(join(dir, 'src/dead-rename.mjs'), 'export const deadRename = () => 99;\n');
    git(['add', '-A'], dir);
    git(['commit', '-m', 'add extra dead file'], dir);

    const init = runProvedead(['init', '--verify', 'node tests/app.test.mjs'], dir);
    assert.equal(init.status, 0, init.stderr);

    // Case A: staged deletion with `git rm`
    git(['rm', 'src/dead.mjs'], dir);
    const cutRm = runProvedead(['commit-cut', '--target', 'src/dead.mjs', '--reason', 'dead file removed via git rm'], dir);
    assert.equal(cutRm.status, 0, cutRm.stderr);
    assert.equal(existsSync(join(dir, 'src/dead.mjs')), false);
    assert.equal(git(['status', '--porcelain'], dir), '');

    // Case B: staged rename with `git mv`
    git(['mv', 'src/dead-rename.mjs', 'src/dead-renamed.mjs'], dir);
    const cutMv = runProvedead(['commit-cut', '--target', 'src/dead-rename.mjs', '--reason', 'staged rename via git mv'], dir);
    assert.equal(cutMv.status, 0, cutMv.stderr);
    assert.equal(existsSync(join(dir, 'src/dead-rename.mjs')), false);
    assert.equal(existsSync(join(dir, 'src/dead-renamed.mjs')), true);
    assert.equal(git(['status', '--porcelain'], dir), '');
  } finally {
    safeRm(dir);
  }
});

test('SIGINT/SIGTERM during verify kills process tree, reverts tree, and removes lock (Issue #2)', async () => {
  const { dir } = makeTempRepo();
  const sentinelDir = mkdtempSync(join(tmpdir(), 'provedead-sig-'));
  const sentinelFile = join(sentinelDir, 'survived-after-sigterm.txt');
  try {
    if (process.platform === 'win32') {
      // On Windows, SIGTERM terminates a process immediately without firing JS signal handlers;
      // verify dead-PID stale lock recovery still protects subsequent runs cleanly.
      const lockPath = join(dir, '.git', 'provedead.lock');
      writeFileSync(lockPath, JSON.stringify({ pid: 999998 }));
      const init = runProvedead(['init', '--verify', 'node tests/app.test.mjs'], dir);
      assert.equal(init.status, 0, init.stderr);
      assert.equal(existsSync(lockPath), false);
      return;
    }

    writeFileSync(
      join(dir, 'tests/slow-sig.mjs'),
      [
        "import { existsSync } from 'node:fs';",
        "import { spawn } from 'node:child_process';",
        "if (!existsSync('src/trigger-sig.txt')) process.exit(0);",
        `const sentinel = ${JSON.stringify(sentinelFile)};`,
        "spawn(process.execPath, ['-e', 'import(\"node:fs\").then(fs => setTimeout(() => fs.writeFileSync(process.argv[1], \"ALIVE\"), 1800))', sentinel], { stdio: 'ignore' });",
        "setTimeout(() => {}, 20_000);"
      ].join('\n') + '\n'
    );
    git(['add', '-A'], dir);
    git(['commit', '-m', 'add slow signal script'], dir);

    const init = runProvedead(['init', '--verify', 'node tests/slow-sig.mjs'], dir);
    assert.equal(init.status, 0, init.stderr);

    writeFileSync(join(dir, 'src/live.mjs'), 'export const add = (a, b) => a + b; // modified\n');
    writeFileSync(join(dir, 'src/trigger-sig.txt'), 'trigger\n');

    const child = spawn(process.execPath, [scriptPath, 'commit-cut', '--reason', 'signal test'], {
      cwd: dir,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let stderr = '';
    child.stderr.on('data', (c) => {
      stderr += c.toString();
    });

    await new Promise((r) => setTimeout(r, 600));
    child.kill('SIGTERM');

    const exitCode = await new Promise((resolveExit) => {
      child.on('close', (code) => resolveExit(code));
    });
    assert.notEqual(exitCode, 0, 'Expected non-zero exit after SIGTERM');
    assert.match(stderr, /Received SIGTERM/i);
    assert.equal(existsSync(join(dir, '.git', 'provedead.lock')), false, 'Lockfile must be cleaned up on SIGTERM');
    assert.equal(git(['status', '--porcelain'], dir), '', 'Working tree must be reverted cleanly on SIGTERM');
    assert.match(readFileSync(join(dir, 'src/live.mjs'), 'utf8'), /a \+ b;\n$/);

    // Wait past grandchild timer to prove verify process tree was terminated
    await new Promise((r) => setTimeout(r, 1600));
    assert.equal(existsSync(sentinelFile), false, 'Verify grandchild should not survive SIGTERM');
  } finally {
    safeRm(dir);
    safeRm(sentinelDir);
  }
});

test('init validates git identity upfront and commit-cut handles git commit failure cleanly without stack trace (Issue #3)', () => {
  const nullCfg = process.platform === 'win32' ? 'NUL' : '/dev/null';
  const noIdentEnv = {
    GIT_CONFIG_GLOBAL: nullCfg,
    GIT_CONFIG_SYSTEM: nullCfg,
    GIT_AUTHOR_NAME: '',
    GIT_AUTHOR_EMAIL: '',
    GIT_COMMITTER_NAME: '',
    GIT_COMMITTER_EMAIL: ''
  };

  // Part A: init fails fast when git identity is missing (no branch left behind, no stack trace)
  const repoA = makeTempRepo();
  try {
    git(['config', '--local', '--unset', 'user.name'], repoA.dir);
    git(['config', '--local', '--unset', 'user.email'], repoA.dir);
    const res = runProvedead(['init', '--verify', 'node tests/app.test.mjs'], repoA.dir, noIdentEnv);
    assert.equal(res.status, 1);
    assert.match(res.stderr, /Git commit identity is not configured/i);
    assert.ok(!/^\s+at\s+/m.test(res.stderr), 'Should not dump a raw Node stack trace');
    assert.equal(git(['branch', '--list', 'provedead/*'], repoA.dir), '');
  } finally {
    safeRm(repoA.dir);
  }

  // Part B: commit-cut catches git commit failure cleanly (e.g. identity removed mid-session), unstages index, no stack trace
  const repoB = makeTempRepo();
  try {
    const init = runProvedead(['init', '--verify', 'node tests/app.test.mjs'], repoB.dir);
    assert.equal(init.status, 0, init.stderr);

    // Remove identity mid-session to force `git commit` failure
    git(['config', '--local', '--unset', 'user.name'], repoB.dir);
    git(['config', '--local', '--unset', 'user.email'], repoB.dir);
    rmSync(join(repoB.dir, 'src/dead.mjs'));

    const res = runProvedead(['commit-cut', '--reason', 'dead file'], repoB.dir, noIdentEnv);
    assert.equal(res.status, 1);
    assert.match(res.stderr, /git commit failed/i);
    assert.ok(!/^\s+at\s+/m.test(res.stderr), 'Should not dump a raw Node stack trace');
    assert.equal(git(['diff', '--cached', '--name-only'], repoB.dir), '', 'Index must be unstaged cleanly after commit failure');
  } finally {
    safeRm(repoB.dir);
  }
});

test('scan computes deterministic confidence levels (HIGH/MEDIUM/LOW) and module import impact', () => {
  const dir = mkdtempSync(join(tmpdir(), 'provedead-conf-'));
  try {
    git(['init', '-b', 'main'], dir);
    git(['config', 'core.autocrlf', 'false'], dir);
    git(['config', 'user.email', 'test@provedead.local'], dir);
    git(['config', 'user.name', 'Test'], dir);

    mkdirSync(join(dir, 'src'), { recursive: true });
    mkdirSync(join(dir, 'docs'), { recursive: true });
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({ name: 'conf-test', type: 'module', main: './src/index.mjs', scripts: { test: 'node -e "process.exit(0)"' } }, null, 2)
    );
    writeFileSync(join(dir, 'src/index.mjs'), 'console.log("live");\n');
    writeFileSync(join(dir, 'src/orphan.mjs'), 'export const orphan = 1;\n');
    writeFileSync(join(dir, 'src/cyc-a.mjs'), "import { b } from './cyc-b.mjs';\nexport const a = () => b();\n");
    writeFileSync(join(dir, 'src/cyc-b.mjs'), "import { a } from './cyc-a.mjs';\nexport const b = () => a();\n");
    writeFileSync(join(dir, 'src/manual-cli.mjs'), 'console.log("cli");\n');
    writeFileSync(join(dir, 'docs/CLI.md'), 'Run `node src/manual-cli.mjs`\n');
    // Orphan that exports nothing: only runnable as a standalone script, so not provable in fallback mode
    writeFileSync(join(dir, 'src/side-effect-only.mjs'), 'globalThis.flag = true;\n');
    git(['add', '-A'], dir);
    git(['commit', '-m', 'init'], dir);

    const scan = runProvedead(['scan', '--json'], dir);
    assert.equal(scan.status, 0, scan.stderr);
    const json = JSON.parse(scan.stdout);

    const byFile = new Map(json.fileCandidates.map((c) => [c.file, c]));
    assert.equal(byFile.get('src/cyc-a.mjs').confidence, 'HIGH');
    assert.equal(byFile.get('src/cyc-a.mjs').action, 'SAFE_CANDIDATE');
    assert.deepEqual(byFile.get('src/cyc-a.mjs').impact.imports, ['src/cyc-b.mjs']);
    assert.deepEqual(byFile.get('src/cyc-a.mjs').impact.importedBy, ['src/cyc-b.mjs']);

    // Fallback orphans are HIGH only with full proof (exports something, ordinary path, no loader can reach it)
    assert.equal(byFile.get('src/orphan.mjs').confidence, 'HIGH');
    assert.equal(byFile.get('src/side-effect-only.mjs').confidence, 'MEDIUM');
    assert.ok(byFile.get('src/side-effect-only.mjs').hints.some((h) => /exports nothing/.test(h)));
    assert.equal(byFile.get('src/manual-cli.mjs').confidence, 'LOW');
    assert.equal(byFile.get('src/manual-cli.mjs').action, 'KEEP_TRAP');
    assert.ok(json.summary.byConfidence.HIGH >= 2);
    assert.ok(json.summary.byConfidence.MEDIUM >= 1);
    assert.ok(json.summary.byConfidence.LOW >= 1);
  } finally {
    safeRm(dir);
  }
});

test('git-keyed scan cache speeds up repeat scans and invalidates automatically on edits', () => {
  const { dir } = makeTempRepo();
  try {
    const first = runProvedead(['scan', '--json'], dir);
    assert.equal(first.status, 0, first.stderr);
    assert.equal(JSON.parse(first.stdout).cached, false);

    const second = runProvedead(['scan', '--json'], dir);
    assert.equal(second.status, 0, second.stderr);
    assert.equal(JSON.parse(second.stdout).cached, true);

    const forced = runProvedead(['scan', '--json', '--no-cache'], dir);
    assert.equal(forced.status, 0, forced.stderr);
    assert.equal(JSON.parse(forced.stdout).cached, false);

    // Editing any file must invalidate the git-keyed cache automatically
    writeFileSync(join(dir, 'src/dead.mjs'), 'export const unused = () => 43;\n');
    const afterEdit = runProvedead(['scan', '--json'], dir);
    assert.equal(afterEdit.status, 0, afterEdit.stderr);
    assert.equal(JSON.parse(afterEdit.stdout).cached, false);
  } finally {
    safeRm(dir);
  }
});

test('multi-level modes and confidence gate enforce auto=HIGH only and always block LOW/UNKNOWN', () => {
  // Part A: Auto mode requires --confidence HIGH
  const repoAuto = makeTempRepo();
  try {
    const init = runProvedead(['init', '--mode', 'auto', '--verify', 'node tests/app.test.mjs'], repoAuto.dir);
    assert.equal(init.status, 0, init.stderr);
    assert.equal(JSON.parse(init.stdout).mode, 'auto');

    // Missing --confidence -> blocked & reverted
    rmSync(join(repoAuto.dir, 'src/dead.mjs'));
    const noConf = runProvedead(['commit-cut', '--reason', 'missing conf'], repoAuto.dir);
    assert.equal(noConf.status, 2);
    const noConfJson = JSON.parse(noConf.stdout);
    assert.equal(noConfJson.policy, 'confidence-gate');
    assert.equal(noConfJson.rollbackVerified, true);
    assert.equal(existsSync(join(repoAuto.dir, 'src/dead.mjs')), true);

    // MEDIUM in auto mode -> blocked & reverted
    rmSync(join(repoAuto.dir, 'src/dead.mjs'));
    const medConf = runProvedead(['commit-cut', '--confidence', 'MEDIUM', '--reason', 'medium conf'], repoAuto.dir);
    assert.equal(medConf.status, 2);
    assert.equal(existsSync(join(repoAuto.dir, 'src/dead.mjs')), true);

    // HIGH in auto mode -> committed with trailers!
    rmSync(join(repoAuto.dir, 'src/dead.mjs'));
    const highConf = runProvedead(['commit-cut', '--confidence', 'HIGH', '--reason', 'proven dead'], repoAuto.dir);
    assert.equal(highConf.status, 0, highConf.stderr);
    const highJson = JSON.parse(highConf.stdout);
    assert.equal(highJson.confidence, 'HIGH');
    assert.equal(highJson.mode, 'auto');
    const logMsg = git(['log', '-1', '--pretty=%B'], repoAuto.dir);
    assert.match(logMsg, /Provedead-Confidence: HIGH/);
    assert.match(logMsg, /Provedead-Mode: auto/);
  } finally {
    safeRm(repoAuto.dir);
  }

  // Part B: Assisted mode still blocks LOW and UNKNOWN ("when uncertain, don't delete")
  const repoAssisted = makeTempRepo();
  try {
    const init = runProvedead(['init', '--verify', 'node tests/app.test.mjs'], repoAssisted.dir);
    assert.equal(init.status, 0, init.stderr);
    assert.equal(JSON.parse(init.stdout).mode, 'assisted');

    for (const bad of ['LOW', 'UNKNOWN']) {
      rmSync(join(repoAssisted.dir, 'src/dead.mjs'));
      const res = runProvedead(['commit-cut', '--confidence', bad, '--reason', 'uncertain'], repoAssisted.dir);
      assert.equal(res.status, 2, `Expected ${bad} to be blocked`);
      assert.equal(JSON.parse(res.stdout).rollbackVerified, true);
      assert.equal(existsSync(join(repoAssisted.dir, 'src/dead.mjs')), true);
    }
  } finally {
    safeRm(repoAssisted.dir);
  }
});

test('post-rollback verification sets rollbackVerified=true on clean revert and false on backup failure', () => {
  const { dir } = makeTempRepo();
  try {
    assert.equal(runProvedead(['init', '--verify', 'node tests/app.test.mjs'], dir).status, 0);

    // Clean revert -> rollbackVerified: true
    writeFileSync(join(dir, 'src/live.mjs'), 'export const add = (a, b) => a - b;\n');
    const cleanRev = runProvedead(['commit-cut', '--reason', 'bad edit'], dir);
    assert.equal(cleanRev.status, 3);
    assert.equal(JSON.parse(cleanRev.stdout).rollbackVerified, true);

    // Failed backup -> rollbackVerified: false and untracked file preserved
    writeFileSync(join(dir, '.git', 'provedead-backups'), 'block\n');
    writeFileSync(join(dir, 'src/live.mjs'), 'export const add = (a, b) => a - b;\n');
    writeFileSync(join(dir, 'src/keep.txt'), 'safe\n');
    const failedRev = runProvedead(['commit-cut', '--reason', 'bad edit with blocked backup'], dir);
    assert.equal(failedRev.status, 3);
    assert.equal(JSON.parse(failedRev.stdout).rollbackVerified, false);
    assert.equal(readFileSync(join(dir, 'src/keep.txt'), 'utf8'), 'safe\n');
  } finally {
    safeRm(dir);
  }
});

test('multi-step verifySteps executes named gates sequentially and compares before/after in receipt', () => {
  const { dir } = makeTempRepo();
  try {
    writeFileSync(
      join(dir, 'tests/lint-gate.mjs'),
      "import { readFileSync } from 'node:fs';\nif (readFileSync('src/live.mjs', 'utf8').includes('BAD_LINT')) process.exit(1);\n"
    );
    writeFileSync(
      join(dir, '.provedead.json'),
      JSON.stringify(
        {
          verifySteps: [
            { name: 'lint', cmd: ['node', 'tests/lint-gate.mjs'] },
            { name: 'unit', cmd: ['node', 'tests/app.test.mjs'] }
          ]
        },
        null,
        2
      )
    );
    git(['add', '-A'], dir);
    git(['commit', '-m', 'add multi-step verifySteps'], dir);

    const init = runProvedead(['init'], dir);
    assert.equal(init.status, 0, init.stderr);
    const initJson = JSON.parse(init.stdout);
    assert.equal(initJson.verifySteps.length, 2);
    assert.equal(initJson.verifySteps[0].name, 'lint');
    assert.equal(initJson.verifySteps[0].status, 'pass');
    assert.equal(initJson.verifySteps[1].name, 'unit');
    assert.equal(initJson.verifySteps[1].status, 'pass');

    // Failing first gate skips second gate and reverts cleanly
    writeFileSync(join(dir, 'src/live.mjs'), 'export const add = (a, b) => a + b; // BAD_LINT\n');
    const failStep = runProvedead(['commit-cut', '--reason', 'fails lint gate'], dir);
    assert.equal(failStep.status, 3);
    const failJson = JSON.parse(failStep.stdout);
    assert.equal(failJson.failedStep, 'lint');
    assert.equal(failJson.verifySteps[0].status, 'fail');
    assert.equal(failJson.verifySteps[1].status, 'skipped');
    assert.equal(failJson.rollbackVerified, true);

    // Valid cut passes both gates and prints Before -> After gate summary in receipt
    rmSync(join(dir, 'src/dead.mjs'));
    const okCut = runProvedead(['commit-cut', '--confidence', 'HIGH', '--reason', 'dead file'], dir);
    assert.equal(okCut.status, 0, okCut.stderr);
    assert.equal(JSON.parse(okCut.stdout).verifySteps.length, 2);

    const rcptText = runProvedead(['receipt'], dir);
    assert.equal(rcptText.status, 0, rcptText.stderr);
    assert.match(rcptText.stdout, /Gates:\s+lint \(PASS \d+ms -> PASS \d+ms\), unit \(PASS \d+ms -> PASS \d+ms\)/);

    const rcptJson = runProvedead(['receipt', '--json', '--no-history'], dir);
    assert.equal(rcptJson.status, 0, rcptJson.stderr);
    const parsedRcpt = JSON.parse(rcptJson.stdout);
    assert.equal(parsedRcpt.baselineSteps.length, 2);
    assert.equal(parsedRcpt.finalVerifySteps.length, 2);
  } finally {
    safeRm(dir);
  }
});

test('plugin manifests, bundled skills frontmatter, and GitHub Action metadata are valid and version-synced', () => {
  const repoRoot = resolve(__dirname, '..');
  const readJson = (relPath) => JSON.parse(readFileSync(join(repoRoot, relPath), 'utf8'));

  const pkg = readJson('package.json');
  const claudeMarket = readJson('.claude-plugin/marketplace.json');
  const claudePlugin = readJson('.claude-plugin/plugin.json');
  const codexMarket = readJson('.agents/plugins/marketplace.json');
  const codexPlugin = readJson('.codex-plugin/plugin.json');
  const agyPlugin = readJson('plugin.json');
  const geminiExt = readJson('gemini-extension.json');

  assert.equal(claudePlugin.name, 'provedead');
  assert.equal(claudePlugin.version, pkg.version);
  assert.equal(codexPlugin.name, 'provedead');
  assert.equal(codexPlugin.version, pkg.version);
  assert.equal(agyPlugin.name, 'provedead');
  assert.equal(agyPlugin.version, pkg.version);
  assert.equal(geminiExt.name, 'provedead');
  assert.equal(geminiExt.version, pkg.version);
  assert.equal(geminiExt.contextFileName, 'AGENTS.md');

  // Marketplace entries
  assert.equal(claudeMarket.name, 'provedead');
  assert.equal(claudeMarket.plugins[0].name, 'provedead');
  assert.equal(claudeMarket.plugins[0].source, './');
  assert.equal(codexMarket.name, 'provedead');
  assert.equal(codexMarket.plugins[0].name, 'provedead');
  assert.equal(codexMarket.plugins[0].policy.installation, 'AVAILABLE');

  // Referenced paths exist on disk
  assert.ok(existsSync(resolve(repoRoot, codexPlugin.skills)), 'codex skills dir must exist');
  assert.ok(existsSync(resolve(repoRoot, codexPlugin.interface.logo)), 'codex logo must exist');
  assert.ok(existsSync(resolve(repoRoot, agyPlugin.logo)), 'root plugin.json logo must exist');
  assert.ok(
    Array.isArray(agyPlugin.suggestedPrompts) &&
      agyPlugin.suggestedPrompts.length >= 1 &&
      agyPlugin.suggestedPrompts.length <= 3
  );

  // Root plugin.json uses only documented top-level keys
  const allowedAgyKeys = new Set([
    'name',
    'displayName',
    'version',
    'description',
    'author',
    'homepage',
    'repository',
    'logo',
    'suggestedPrompts',
    'disabled'
  ]);
  for (const key of Object.keys(agyPlugin)) {
    assert.ok(allowedAgyKeys.has(key), `Unexpected key in plugin.json: ${key}`);
  }

  // All 4 bundled skills have valid frontmatter matching directory name
  for (const skillName of ['provedead', 'provedead-scan', 'provedead-diff', 'provedead-help']) {
    const skillMd = readFileSync(join(repoRoot, 'skills', skillName, 'SKILL.md'), 'utf8');
    const fmMatch = skillMd.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    assert.ok(fmMatch, `${skillName}/SKILL.md must have YAML frontmatter`);
    assert.match(fmMatch[1], new RegExp(`^name:\\s*${skillName}\\s*$`, 'm'));
    assert.match(fmMatch[1], /^description:/m);
  }

  // Gemini CLI command definitions exist and declare description + prompt
  for (const cmdName of ['provedead', 'provedead-scan', 'provedead-diff', 'provedead-help']) {
    const toml = readFileSync(join(repoRoot, 'commands', `${cmdName}.toml`), 'utf8');
    assert.match(toml, /^description\s*=/m, `${cmdName}.toml must declare description`);
    assert.match(toml, /^prompt\s*=/m, `${cmdName}.toml must declare prompt`);
  }

  // GitHub Action Marketplace limits: description <= 125 chars, branding present, SHA-pinned third-party actions, fork-safe PR comment
  const actionYml = readFileSync(join(repoRoot, 'action.yml'), 'utf8');
  const descMatch = actionYml.match(/^description:\s*['"]?(.+?)['"]?\s*$/m);
  assert.ok(descMatch, 'action.yml must declare description');
  assert.ok(
    descMatch[1].length <= 125,
    `action.yml description exceeds GitHub Marketplace 125-char limit (${descMatch[1].length} chars)`
  );
  assert.match(actionYml, /^branding:\s*$/m);
  assert.match(actionYml, /^\s+icon:\s*['"]?[a-z0-9-]+['"]?\s*$/m);
  assert.match(actionYml, /^\s+color:\s*['"]?[a-z-]+['"]?\s*$/m);

  // Every third-party `uses:` in action.yml and .github/workflows/test.yml must be pinned to a full 40-char commit SHA
  for (const relYaml of ['action.yml', '.github/workflows/test.yml']) {
    const content = readFileSync(join(repoRoot, relYaml), 'utf8');
    const usesMatches = [...content.matchAll(/^\s*-?\s*uses:\s*([^\s#]+)/gm)].map((m) => m[1]);
    assert.ok(usesMatches.length >= 2, `${relYaml} should declare third-party uses: entries`);
    for (const ref of usesMatches) {
      assert.match(ref, /^[^@]+@[0-9a-f]{40}$/, `${relYaml} action must be pinned to a 40-char commit SHA: ${ref}`);
    }
  }

  // Fork / Dependabot read-only GITHUB_TOKEN guard in action.yml PR commenter
  assert.match(actionYml, /isForkPr/);
  assert.match(actionYml, /status\s*===\s*403/);
  assert.match(actionYml, /core\.warning\(/);
});

test('runtime-dispatch convention paths (plugins/webhooks/handlers/jobs) are capped at MEDIUM and blocked in auto mode', () => {
  const { dir } = makeTempRepo();
  try {
    mkdirSync(join(dir, 'src/utils'), { recursive: true });
    mkdirSync(join(dir, 'src/plugins'), { recursive: true });
    mkdirSync(join(dir, 'src/webhooks'), { recursive: true });

    // Ordinary isolated cycle outside runtime-dispatch dirs -> HIGH
    writeFileSync(join(dir, 'src/utils/cycle-a.mjs'), "import { b } from './cycle-b.mjs';\nexport const a = () => b();\n");
    writeFileSync(join(dir, 'src/utils/cycle-b.mjs'), "import { a } from './cycle-a.mjs';\nexport const b = () => a();\n");

    // Isolated cycle inside plugins/ (could be loaded via DB/registry) -> capped at MEDIUM
    writeFileSync(join(dir, 'src/plugins/db-a.mjs'), "import { dbB } from './db-b.mjs';\nexport const dbA = () => dbB();\n");
    writeFileSync(join(dir, 'src/plugins/db-b.mjs'), "import { dbA } from './db-a.mjs';\nexport const dbB = () => dbA();\n");

    // Standalone webhook handler with 0 static references -> capped at MEDIUM with explicit hint
    writeFileSync(join(dir, 'src/webhooks/stripe-hook.mjs'), 'export function handleStripeEvent(e) { return e; }\n');

    git(['add', '-A'], dir);
    git(['commit', '-m', 'add runtime-dispatch convention files'], dir);

    const scan = runProvedead(['scan', '--json', '--no-cache'], dir);
    assert.equal(scan.status, 0, scan.stderr);
    const parsed = JSON.parse(scan.stdout);
    const byFile = new Map(parsed.fileCandidates.map((c) => [c.file, c]));

    assert.equal(byFile.get('src/utils/cycle-a.mjs')?.confidence, 'HIGH');
    assert.equal(byFile.get('src/utils/cycle-b.mjs')?.confidence, 'HIGH');

    const pluginA = byFile.get('src/plugins/db-a.mjs');
    assert.equal(pluginA?.confidence, 'MEDIUM');
    assert.equal(pluginA?.action, 'NEEDS_REVIEW');
    assert.ok(pluginA?.hints.some((h) => /runtime\/registry dispatch convention/i.test(h)));

    const webhook = byFile.get('src/webhooks/stripe-hook.mjs');
    assert.equal(webhook?.confidence, 'MEDIUM');
    assert.equal(webhook?.action, 'NEEDS_REVIEW');
    assert.ok(webhook?.hints.some((h) => /runtime\/registry dispatch convention/i.test(h)));

    // Confirm --mode auto mechanically refuses cutting the MEDIUM webhook candidate
    const init = runProvedead(['init', '--mode', 'auto'], dir);
    assert.equal(init.status, 0, init.stderr);
    rmSync(join(dir, 'src/webhooks/stripe-hook.mjs'));
    const blocked = runProvedead(
      ['commit-cut', '--target', 'src/webhooks/stripe-hook.mjs', '--confidence', 'MEDIUM', '--reason', 'runtime-dispatch capped'],
      dir
    );
    assert.equal(blocked.status, 2);
    assert.equal(existsSync(join(dir, 'src/webhooks/stripe-hook.mjs')), true, 'webhook file must be restored');
  } finally {
    safeRm(dir);
  }
});

test('builtin fallback scanner preserves /* and // inside string, template, and regex literals without false unused-import hits', () => {
  const { dir } = makeTempRepo();
  try {
    writeFileSync(
      join(dir, 'src/router.mjs'),
      [
        "import { readFileSync, globSync } from 'node:fs';",
        "import { add } from './live.mjs';",
        "import { unusedHelper } from './dead.mjs';",
        '',
        'export function routeAndGlob() {',
        '  const glob = "**/node_modules/**";',
        '  const route = "/api/auth/*";',
        '  const tpl = `prefix ${glob} /* not a comment */ ${route}`;',
        '  const re = /\\/\\*[\\s\\S]*?\\*\\//g;',
        '  /* multi-line block comment',
        '     should preserve line numbers */',
        '  return { txt: readFileSync("package.json", "utf8"), sum: add(1, 2), tpl, re, hasGlob: Boolean(globSync) };',
        '}',
        ''
      ].join('\n')
    );
    git(['add', '-A'], dir);
    git(['commit', '-m', 'add string/template/regex comment-like literals'], dir);

    const scan = runProvedead(['scan', '--json', '--no-cache'], dir);
    assert.equal(scan.status, 0, scan.stderr);
    const parsed = JSON.parse(scan.stdout);
    const routerLint = parsed.lintFindings.filter((l) => l.file === 'src/router.mjs');

    assert.equal(routerLint.length, 1, `Expected only unusedHelper, got: ${JSON.stringify(routerLint)}`);
    assert.match(routerLint[0].message, /'unusedHelper'/);
    assert.equal(routerLint[0].line, 3);
  } finally {
    safeRm(dir);
  }
});

test('dotfile JS configs (.prettierrc.js) and *_migrations directories are skipped by fallback scanner and mechanically protected', () => {
  const { dir } = makeTempRepo();
  try {
    mkdirSync(join(dir, 'db/knex_migrations'), { recursive: true });
    writeFileSync(
      join(dir, '.prettierrc.js'),
      'module.exports = { semi: true, singleQuote: false, tabWidth: 4 };\n'
    );
    writeFileSync(
      join(dir, 'db/knex_migrations/2026-01-01-init.js'),
      'exports.up = function (knex) { return knex.schema; };\n'
    );
    git(['add', '-A'], dir);
    git(['commit', '-m', 'add dotfile config and knex migration'], dir);

    const scan = runProvedead(['scan', '--json', '--no-cache'], dir);
    assert.equal(scan.status, 0, scan.stderr);
    const parsed = JSON.parse(scan.stdout);

    assert.equal(
      parsed.exportCandidates.some((e) => e.file === '.prettierrc.js'),
      false,
      '.prettierrc.js must not emit unused export candidates'
    );
    assert.equal(
      parsed.fileCandidates.some((f) => f.file.includes('knex_migrations')),
      false,
      'db/knex_migrations/* must not be flagged as dead file candidates'
    );

    const init = runProvedead(['init'], dir);
    assert.equal(init.status, 0, init.stderr);
    rmSync(join(dir, 'db/knex_migrations/2026-01-01-init.js'));
    const blocked = runProvedead(['commit-cut', '--reason', 'try deleting knex migration'], dir);
    assert.equal(blocked.status, 2);
    assert.equal(
      existsSync(join(dir, 'db/knex_migrations/2026-01-01-init.js')),
      true,
      'knex migration must be mechanically protected and restored'
    );
  } finally {
    safeRm(dir);
  }
});

test('board --no-open outputs a clickable file:/// boardUrl alongside boardPath', () => {
  const { dir } = makeTempRepo();
  try {
    const histPath = join(dir, 'history.jsonl');
    const outPath = join(dir, 'audit-board.html');
    writeFileSync(histPath, '');
    const res = runProvedead(['board', '--input', histPath, '--out', outPath, '--no-open'], dir);
    assert.equal(res.status, 0, res.stderr);
    const parsed = JSON.parse(res.stdout);
    assert.equal(parsed.status, 'generated');
    assert.equal(parsed.boardPath, outPath);
    assert.match(parsed.boardUrl, /^file:\/\/\//);
    assert.ok(parsed.boardUrl.endsWith('/audit-board.html'));
    assert.equal(existsSync(outPath), true);
  } finally {
    safeRm(dir);
  }
});

test('Next.js App Router reserved exports (generateMetadata, register, GET, revalidate) are classified LOW KEEP_TRAP without exempting ordinary helpers', () => {
  const { dir } = makeTempRepo();
  try {
    mkdirSync(join(dir, 'src/app/api/ping'), { recursive: true });
    mkdirSync(join(dir, 'src/utils'), { recursive: true });

    writeFileSync(
      join(dir, 'src/app/layout.tsx'),
      'export const revalidate = 60;\nexport async function generateMetadata() { return { title: "App" }; }\nexport default function Layout({ children }: any) { return children; }\n'
    );
    writeFileSync(
      join(dir, 'src/instrumentation.ts'),
      'export function register() { return true; }\n'
    );
    writeFileSync(
      join(dir, 'src/app/api/ping/route.ts'),
      'export async function GET() { return new Response("ok"); }\n'
    );
    writeFileSync(
      join(dir, 'src/utils/helper.ts'),
      'export const dynamic = "ordinary-unused-helper";\n'
    );

    git(['add', '-A'], dir);
    git(['commit', '-m', 'add Next.js App Router convention files'], dir);

    const scan = runProvedead(['scan', '--json', '--no-cache'], dir);
    assert.equal(scan.status, 0, scan.stderr);
    const parsed = JSON.parse(scan.stdout);

    const findExp = (file, name) => parsed.exportCandidates.find((e) => e.file === file && e.name === name);

    const meta = findExp('src/app/layout.tsx', 'generateMetadata');
    assert.equal(meta?.confidence, 'LOW');
    assert.equal(meta?.action, 'KEEP_TRAP');
    assert.equal(meta?.classification, 'likely-trap');

    const reval = findExp('src/app/layout.tsx', 'revalidate');
    assert.equal(reval?.confidence, 'LOW');
    assert.equal(reval?.action, 'KEEP_TRAP');

    const reg = findExp('src/instrumentation.ts', 'register');
    assert.equal(reg?.confidence, 'LOW');
    assert.equal(reg?.action, 'KEEP_TRAP');

    const getHandler = findExp('src/app/api/ping/route.ts', 'GET');
    assert.equal(getHandler?.confidence, 'LOW');
    assert.equal(getHandler?.action, 'KEEP_TRAP');

    // Ordinary helper outside Next.js convention files must NOT be exempted as a framework trap
    const ordinary = findExp('src/utils/helper.ts', 'dynamic');
    assert.equal(ordinary?.confidence, 'MEDIUM');
    assert.equal(ordinary?.action, 'NEEDS_REVIEW');
  } finally {
    safeRm(dir);
  }
});

test('ci-report CLI executes reliably from paths containing spaces and non-ASCII characters', () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'provedead space ทดสอบ-'));
  try {
    const copiedScript = join(baseDir, 'ci-report.mjs');
    copyFileSync(resolve(__dirname, '../skills/provedead/scripts/ci-report.mjs'), copiedScript);

    // Without --input, CLI must print usage and exit 2 (not silently exit 0)
    const noArgs = spawnSync(process.execPath, [copiedScript], { encoding: 'utf8' });
    assert.equal(noArgs.status, 2, `Expected exit 2 without --input, got ${noArgs.status}`);

    // With --input and --fail-on-dead, CLI must generate markdown and exit 1
    const inJson = join(baseDir, 'scan.json');
    const outMd = join(baseDir, 'report.md');
    writeFileSync(
      inJson,
      JSON.stringify({
        ecosystem: 'js-ts',
        scanStatus: 'ok',
        summary: { candidateDeadFiles: 1, likelyTrapFiles: 0, exportCandidates: 0, lintFindings: 0 },
        fileCandidates: [{ file: 'src/dead.ts', classification: 'candidate-dead', confidence: 'HIGH', hints: [] }],
        exportCandidates: [],
        lintFindings: []
      })
    );
    const run = spawnSync(process.execPath, [copiedScript, '--input', inJson, '--out', outMd, '--fail-on-dead'], {
      encoding: 'utf8'
    });
    assert.equal(run.status, 1, `Expected exit 1 on --fail-on-dead, got ${run.status}: ${run.stderr}`);
    assert.equal(existsSync(outMd), true, 'Expected markdown report to be written');
    assert.match(readFileSync(outMd, 'utf8'), /src\/dead\.ts/);
  } finally {
    safeRm(baseDir);
  }
});

test('readJsonSafe preserves globs like **/* in tsconfig.json and package.json without corrupting JSON', () => {
  const { dir } = makeTempRepo();
  try {
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify(
        {
          name: 'glob-safe',
          type: 'module',
          files: ['dist/**/*'],
          scripts: {
            clean: 'echo **/*.map',
            test: 'node tests/app.test.mjs'
          }
        },
        null,
        2
      )
    );
    writeFileSync(
      join(dir, 'tsconfig.json'),
      [
        '{',
        '  // inline header comment',
        '  "include": ["src/**/*"],',
        '  "exclude": ["**/*.test.ts"],',
        '  "compilerOptions": {',
        '    "strict": true, // trailing comment',
        '    "outDir": "./dist"',
        '  }',
        '}',
        ''
      ].join('\n')
    );
    git(['add', '-A'], dir);
    git(['commit', '-m', 'add glob patterns in json configs'], dir);

    const scan = runProvedead(['scan', '--json', '--no-cache'], dir);
    assert.equal(scan.status, 0, scan.stderr);
    const parsed = JSON.parse(scan.stdout);
    assert.equal(parsed.ecosystem, 'js-ts');
    assert.match(parsed.detected.verify ?? '', /test/);
    assert.deepEqual(parsed.detected.cleanDirs, ['dist']);
  } finally {
    safeRm(dir);
  }
});

test('auto mode mechanically blocks runtime-dispatch paths and Next.js convention deletions even when --confidence HIGH is passed', () => {
  const { dir } = makeTempRepo();
  try {
    mkdirSync(join(dir, 'src/webhooks'), { recursive: true });
    mkdirSync(join(dir, 'src/app'), { recursive: true });
    writeFileSync(join(dir, 'src/webhooks/stripe.mjs'), 'export const handle = () => true;\n');
    writeFileSync(join(dir, 'src/app/manifest.ts'), 'export default function manifest() { return {}; }\n');
    git(['add', '-A'], dir);
    git(['commit', '-m', 'add webhook and nextjs manifest'], dir);

    const init = runProvedead(['init', '--mode', 'auto', '--verify', 'node tests/app.test.mjs'], dir);
    assert.equal(init.status, 0, init.stderr);

    // Even if agent hallucinates --confidence HIGH, auto mode must block runtime-dispatch file deletion
    rmSync(join(dir, 'src/webhooks/stripe.mjs'));
    const blockedWebhook = runProvedead(
      ['commit-cut', '--target', 'src/webhooks/stripe.mjs', '--confidence', 'HIGH', '--reason', 'claimed high'],
      dir
    );
    assert.equal(blockedWebhook.status, 2);
    const webhookJson = JSON.parse(blockedWebhook.stdout);
    assert.equal(webhookJson.policy, 'confidence-gate');
    assert.equal(existsSync(join(dir, 'src/webhooks/stripe.mjs')), true);

    // Even if agent hallucinates --confidence HIGH, auto mode must block deleting Next.js convention file
    rmSync(join(dir, 'src/app/manifest.ts'));
    const blockedNext = runProvedead(
      ['commit-cut', '--target', 'src/app/manifest.ts', '--confidence', 'HIGH', '--reason', 'claimed high'],
      dir
    );
    assert.equal(blockedNext.status, 2);
    const nextJson = JSON.parse(blockedNext.stdout);
    assert.equal(nextJson.policy, 'confidence-gate');
    assert.equal(existsSync(join(dir, 'src/app/manifest.ts')), true);
  } finally {
    safeRm(dir);
  }
});

test('scan falls back and flags parseError honestly when a local analyzer crashes instead of reporting Status OK', () => {
  const { dir } = makeTempRepo();
  try {
    const binDir = join(dir, 'node_modules', '.bin');
    mkdirSync(binDir, { recursive: true });
    if (process.platform === 'win32') {
      writeFileSync(join(binDir, 'knip.cmd'), '@echo off\r\necho SyntaxError: broken knip config\r\nexit /b 1\r\n');
    } else {
      const sh = join(binDir, 'knip');
      writeFileSync(sh, '#!/bin/sh\necho "SyntaxError: broken knip config"\nexit 1\n');
      chmodSync(sh, 0o755);
    }

    const scanJson = runProvedead(['scan', '--json', '--no-cache'], dir);
    assert.equal(scanJson.status, 0, scanJson.stderr);
    const parsed = JSON.parse(scanJson.stdout);
    assert.equal(parsed.analyzers.knip.parseError, true);
    assert.equal(parsed.scanStatus, 'fallback', 'Crashed knip must fall back to builtin instead of claiming ok');
    assert.equal(parsed.analyzers.builtin?.available, true);
    assert.ok(
      parsed.fileCandidates.some((c) => c.file === 'src/dead.mjs'),
      'Builtin fallback should still detect src/dead.mjs when local knip crashes'
    );

    const scanText = runProvedead(['scan', '--no-cache'], dir);
    assert.equal(scanText.status, 0, scanText.stderr);
    assert.match(scanText.stdout, /knip=error/i);
    assert.match(scanText.stdout, /FALLBACK/);
  } finally {
    safeRm(dir);
  }
});

test('global dynamic loaders (import.meta.glob) classify otherwise-untrapped orphans as UNKNOWN NEEDS_REVIEW', () => {
  const { dir } = makeTempRepo();
  try {
    writeFileSync(
      join(dir, 'src/live.mjs'),
      "export const add = (a, b) => a + b;\nexport const pages = import.meta.glob('./pages/*.mjs');\n"
    );
    git(['add', '-A'], dir);
    git(['commit', '-m', 'add import.meta.glob'], dir);

    const scan = runProvedead(['scan', '--json', '--no-cache'], dir);
    assert.equal(scan.status, 0, scan.stderr);
    const parsed = JSON.parse(scan.stdout);
    const dead = parsed.fileCandidates.find((c) => c.file === 'src/dead.mjs');
    assert.ok(dead, 'Expected src/dead.mjs candidate');
    assert.equal(dead.confidence, 'UNKNOWN');
    assert.equal(dead.action, 'NEEDS_REVIEW');
  } finally {
    safeRm(dir);
  }
});

test('scan cache invalidates on repeated edits to an already-dirty file', () => {
  const { dir } = makeTempRepo();
  try {
    // Clean baseline scan
    const first = runProvedead(['scan', '--json'], dir);
    assert.equal(first.status, 0, first.stderr);
    assert.equal(JSON.parse(first.stdout).cached, false);

    // 1st edit -> cache miss
    writeFileSync(join(dir, 'src/dead.mjs'), 'export const unused = () => 43;\n');
    const edit1 = runProvedead(['scan', '--json'], dir);
    assert.equal(edit1.status, 0, edit1.stderr);
    assert.equal(JSON.parse(edit1.stdout).cached, false);

    // Repeat with same dirty content -> cache hit
    const edit1Repeat = runProvedead(['scan', '--json'], dir);
    assert.equal(edit1Repeat.status, 0, edit1Repeat.stderr);
    assert.equal(JSON.parse(edit1Repeat.stdout).cached, true);

    // 2nd edit to the SAME already-dirty file -> must invalidate cache and detect newly added unused import
    writeFileSync(join(dir, 'src/dead.mjs'), "import { add } from './live.mjs';\nexport const unused = () => 44444;\n");
    const edit2 = runProvedead(['scan', '--json'], dir);
    assert.equal(edit2.status, 0, edit2.stderr);
    const edit2Json = JSON.parse(edit2.stdout);
    assert.equal(edit2Json.cached, false, 'Second edit to already-dirty file must invalidate scan cache');
    assert.ok(
      edit2Json.lintFindings.some((l) => l.file === 'src/dead.mjs' && l.message.includes('add')),
      'Fresh scan must reflect newly introduced unused import'
    );
  } finally {
    safeRm(dir);
  }
});

test('monorepo subdirectory init uses the package projectRoot and matches scan auto-detection', () => {
  const { dir } = makeTempRepo();
  try {
    const pkgDir = join(dir, 'packages/web');
    mkdirSync(join(pkgDir, 'src'), { recursive: true });
    mkdirSync(join(pkgDir, 'tests'), { recursive: true });
    writeFileSync(join(dir, '.gitignore'), 'dist/\npackages/web/dist/\n');
    writeFileSync(
      join(pkgDir, 'package.json'),
      JSON.stringify({ name: 'web', type: 'module', scripts: { verify: 'node tests/web.test.mjs' } }, null, 2)
    );
    writeFileSync(join(pkgDir, 'tsconfig.json'), JSON.stringify({ compilerOptions: { outDir: './dist' } }, null, 2));
    writeFileSync(join(pkgDir, 'src/index.mjs'), 'export const ok = () => true;\n');
    writeFileSync(join(pkgDir, 'src/orphan.mjs'), 'export const unusedWeb = () => 0;\n');
    writeFileSync(
      join(pkgDir, 'tests/web.test.mjs'),
      "import assert from 'node:assert/strict';\nimport { ok } from '../src/index.mjs';\nassert.equal(ok(), true);\n"
    );
    git(['add', '-A'], dir);
    git(['commit', '-m', 'add monorepo subpackage'], dir);

    const scan = runProvedead(['scan', '--json', '--no-cache'], pkgDir);
    assert.equal(scan.status, 0, scan.stderr);
    const scanJson = JSON.parse(scan.stdout);
    assert.match(scanJson.detected.verify, /verify/);
    assert.deepEqual(scanJson.detected.cleanDirs, ['packages/web/dist']);

    const init = runProvedead(['init'], pkgDir);
    assert.equal(init.status, 0, init.stderr);
    const initJson = JSON.parse(init.stdout);
    assert.equal(initJson.verifyCmd, scanJson.detected.verify);
    assert.deepEqual(initJson.cleanDirs, ['packages/web/dist']);

    rmSync(join(pkgDir, 'src/orphan.mjs'));
    const cut = runProvedead(['commit-cut', '--confidence', 'MEDIUM', '--reason', 'unused web file'], pkgDir);
    assert.equal(cut.status, 0, cut.stderr);
  } finally {
    safeRm(dir);
  }
});

test('stripJsComments handles JSX closing tags cleanly and detects Next.js manifest/opengraph-image as LOW traps', () => {
  const { dir } = makeTempRepo();
  try {
    mkdirSync(join(dir, 'src/app'), { recursive: true });
    writeFileSync(
      join(dir, 'src/app/manifest.ts'),
      'export default function manifest() { return { name: "app" }; }\n'
    );
    writeFileSync(
      join(dir, 'src/app/opengraph-image.tsx'),
      [
        "import { add } from '../live.mjs';",
        "import { unused } from '../dead.mjs';",
        'export default function OgImage() {',
        '  const el = <span>ok</span>; const glob = "/api/*";',
        '  const note = <div>done</div>; // comment mentioning unused',
        '  return { el, glob, note, sum: add(1, 2) };',
        '}',
        ''
      ].join('\n')
    );
    git(['add', '-A'], dir);
    git(['commit', '-m', 'add jsx closing tags and nextjs metadata files'], dir);

    const scan = runProvedead(['scan', '--json', '--no-cache'], dir);
    assert.equal(scan.status, 0, scan.stderr);
    const parsed = JSON.parse(scan.stdout);

    const manifestCand = parsed.fileCandidates.find((c) => c.file === 'src/app/manifest.ts');
    const ogCand = parsed.fileCandidates.find((c) => c.file === 'src/app/opengraph-image.tsx');
    assert.equal(manifestCand?.confidence, 'LOW');
    assert.equal(manifestCand?.action, 'KEEP_TRAP');
    assert.equal(ogCand?.confidence, 'LOW');
    assert.equal(ogCand?.action, 'KEEP_TRAP');

    const ogLint = parsed.lintFindings.filter((l) => l.file === 'src/app/opengraph-image.tsx');
    assert.equal(ogLint.length, 1, `Expected only 'unused' lint hit, got: ${JSON.stringify(ogLint)}`);
    assert.match(ogLint[0].message, /'unused'/);
  } finally {
    safeRm(dir);
  }
});

test('parseFlags supports --key=value syntax and rejects unknown flags cleanly', () => {
  const { dir } = makeTempRepo();
  try {
    const typo = runProvedead(['init', '--mod=auto', '--verify=node tests/app.test.mjs'], dir);
    assert.notEqual(typo.status, 0);
    assert.match(typo.stderr, /Unknown flag.*--mod/i);

    const init = runProvedead(['init', '--mode=auto', '--verify=node tests/app.test.mjs'], dir);
    assert.equal(init.status, 0, init.stderr);
    assert.equal(JSON.parse(init.stdout).mode, 'auto');

    rmSync(join(dir, 'src/dead.mjs'));
    const cut = runProvedead(
      ['commit-cut', '--confidence=HIGH', '--target=src/dead.mjs', '--reason=proven dead'],
      dir
    );
    assert.equal(cut.status, 0, cut.stderr);
    assert.equal(JSON.parse(cut.stdout).confidence, 'HIGH');
  } finally {
    safeRm(dir);
  }
});

test('board prevents stored XSS across string & numeric fields (verified via real JS execution), rejects .hta --out, handles --help, and survives null JSONL lines', () => {
  const { dir } = makeTempRepo();
  try {
    const histPath = join(dir, 'history.jsonl');
    const outPath = join(dir, 'board.html');
    const sampleEntry = {
      version: '0.7.0',
      finishedAt: '2026-12-11T00:00:00.000Z',
      startedAt: '2026-12-11T00:00:00.000Z',
      project: 'weird"proj<name>',
      repoRoot: dir,
      baseBranch: 'main',
      cutBranch: 'provedead/cut-20261211-000000',
      baseSha: '11111111',
      headSha: '11111111',
      verifyCmd: 'npm test',
      loc: { added: '<svg onload=alert(2)>', deleted: 0, net: 0, filesChanged: '<img src=x onerror=alert(9)>' },
      cutsCount: '<img src=x onerror=alert(1)>',
      revertedCount: 0,
      blockedCount: 1,
      skippedCount: 0,
      cuts: [
        {
          target: 'src/dead.mjs',
          sha: '1234567',
          reason: 'dead',
          loc: { added: '<img src=x onerror=alert(3)>', deleted: 1 }
        }
      ],
      reverted: [],
      blocked: [{ target: 'src/webhooks/a.mjs', violations: ['confidence:MEDIUM'] }],
      skipped: [],
      undoCommands: ['git checkout main', 'git branch -D provedead/cut-20261211-000000']
    };
    // Include a non-object JSONL line (`null`) which must be ignored without crashing render()
    writeFileSync(histPath, `null\n${JSON.stringify(sampleEntry)}\n`);

    const res = runProvedead(['board', '--input', histPath, '--out', outPath, '--no-open'], dir);
    assert.equal(res.status, 0, res.stderr);
    const html = readFileSync(outPath, 'utf8');

    // Actually execute the generated <script> inside node:vm with a minimal DOM mock (not static regex on source!)
    const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
    assert.ok(scriptMatch, 'Expected inline <script> in board.html');
    const elements = new Map();
    const makeEl = (id) => ({
      id,
      innerHTML: '',
      value: 'ALL',
      textContent: '',
      classList: { toggle() {}, add() {}, remove() {} },
      addEventListener() {},
      querySelectorAll() { return []; },
      getContext() { return null; }
    });
    for (const id of ['projFilter', 'content', 'themeBtn', 'exportBtn', 'dlBtn', 'cardModal', 'cardCanvas']) {
      elements.set(id, makeEl(id));
    }
    const sandbox = {
      document: {
        getElementById: (id) => elements.get(id) ?? null,
        documentElement: { classList: { toggle() {} } },
        createElement: () => ({ click() {} })
      },
      navigator: {},
      setTimeout: () => {}
    };
    vm.runInNewContext(scriptMatch[1], sandbox);

    const filterHtml = elements.get('projFilter').innerHTML;
    const contentHtml = elements.get('content').innerHTML;
    assert.match(filterHtml, /value="weird&quot;proj&lt;name&gt;"/, 'Project option value attribute must escape quotes & tags');
    assert.match(contentHtml, /Safety gate blocked: confidence:MEDIUM/, 'Rendered DOM must label confidence gate accurately');
    assert.ok(!/<img\b|<svg\b/i.test(contentHtml), `Rendered DOM must not contain unescaped XSS tags: ${contentHtml}`);

    // Reject non-HTML --out extensions (e.g. .hta Windows Script Host execution vector)
    const badExt = runProvedead(['board', '--input', histPath, '--out', join(dir, 'evil.hta'), '--no-open'], dir);
    assert.notEqual(badExt.status, 0, 'board must refuse non-.html --out extension');
    assert.equal(existsSync(join(dir, 'evil.hta')), false);

    // `provedead board --help` must show help without overwriting board.html or launching browser
    const boardHelp = runProvedead(['board', '--help'], dir);
    assert.equal(boardHelp.status, 0);
    assert.match(boardHelp.stdout, /Usage:/i);
  } finally {
    safeRm(dir);
  }
});

test('scan --diff scopes findings to changed files while preserving repo-wide reachability', () => {
  const { dir } = makeTempRepo('main');
  try {
    // Add a second pre-existing dead file on main
    writeFileSync(join(dir, 'src/old-dead.mjs'), 'export const oldDead = () => 0;\n');
    git(['add', '-A'], dir);
    git(['commit', '-m', 'add old dead on main'], dir);

    // Create feature branch with 1 newly added dead file and 1 newly added live file imported by an existing file
    git(['checkout', '-b', 'feat/new-stuff'], dir);
    writeFileSync(join(dir, 'src/new-dead.mjs'), 'export const newDead = () => 1;\n');
    writeFileSync(join(dir, 'src/new-used.mjs'), 'export const helper = () => 2;\n');
    writeFileSync(
      join(dir, 'src/live.mjs'),
      "import { helper } from './new-used.mjs';\nexport const add = (a, b) => a + b + helper() - 2;\n"
    );
    git(['add', '-A'], dir);
    git(['commit', '-m', 'add feature files'], dir);

    const diffScan = runProvedead(['scan', '--diff', 'main', '--json', '--no-cache'], dir);
    assert.equal(diffScan.status, 0, diffScan.stderr);
    const parsed = JSON.parse(diffScan.stdout);

    assert.equal(parsed.diffScope?.base, 'main');
    const files = parsed.fileCandidates.map((c) => c.file);
    assert.ok(files.includes('src/new-dead.mjs'), `Expected src/new-dead.mjs in diff scan, got: ${files.join(', ')}`);
    assert.ok(!files.includes('src/old-dead.mjs'), 'Pre-existing dead files outside diff must be excluded');
    assert.ok(!files.includes('src/dead.mjs'), 'Pre-existing dead files outside diff must be excluded');
    assert.ok(!files.includes('src/new-used.mjs'), 'Referenced new file must not be flagged dead');
  } finally {
    safeRm(dir);
  }
});

test('--clean refuses case-variant .GIT, case-variant tracked dirs (TESTS), files, and nested symlinks', () => {
  const { dir } = makeTempRepo();
  const outsideDir = mkdtempSync(join(tmpdir(), 'provedead-nested-out-'));
  try {
    const dotGit = runProvedead(['init', '--verify', 'node tests/app.test.mjs', '--clean', '.GIT'], dir);
    assert.notEqual(dotGit.status, 0, '--clean .GIT must be refused');
    assert.equal(existsSync(join(dir, '.git', 'HEAD')), true, '.git directory must remain intact');

    const dotGitSub = runProvedead(['init', '--verify', 'node tests/app.test.mjs', '--clean', 'vendor/.git'], dir);
    assert.notEqual(dotGitSub.status, 0, '--clean vendor/.git must be refused');

    const trackedCase = runProvedead(['init', '--verify', 'node tests/app.test.mjs', '--clean', 'TESTS'], dir);
    assert.notEqual(trackedCase.status, 0, '--clean TESTS must be refused even on case-insensitive FS');
    assert.equal(existsSync(join(dir, 'tests/app.test.mjs')), true, 'tests/app.test.mjs must remain intact');

    const trackedFile = runProvedead(['init', '--verify', 'node tests/app.test.mjs', '--clean', 'tests/app.test.mjs'], dir);
    assert.notEqual(trackedFile.status, 0, '--clean on a file must be refused');

    // Nested symlink inside untracked dist/ must also be refused
    mkdirSync(join(dir, 'dist'), { recursive: true });
    let linkOk = false;
    try {
      symlinkSync(outsideDir, join(dir, 'dist/sub-link'), process.platform === 'win32' ? 'junction' : 'dir');
      linkOk = true;
    } catch {
      // restricted Windows sandbox
    }
    if (linkOk) {
      const nestedLink = runProvedead(['init', '--verify', 'node tests/app.test.mjs', '--clean', 'dist'], dir);
      assert.notEqual(nestedLink.status, 0, 'Nested symlink inside --clean dir must be refused');
      assert.match(nestedLink.stderr, /symlink/i);
    }
  } finally {
    safeRm(dir);
    safeRm(outsideDir);
  }
});

test('repeated or valueless --confidence / --mode / --timeout flags are rejected instead of bypassing safety gates', () => {
  const { dir } = makeTempRepo();
  try {
    // Repeated --mode auto --mode auto must NOT silently downgrade to assisted
    const dupMode = runProvedead(['init', '--mode', 'auto', '--mode', 'auto', '--verify', 'node tests/app.test.mjs'], dir);
    assert.notEqual(dupMode.status, 0, 'Duplicate --mode must be rejected');

    // Bare valueless --timeout or invalid --timeout abc must be rejected (not 1s or 300s)
    const bareTimeout = runProvedead(['init', '--timeout', '--verify', 'node tests/app.test.mjs'], dir);
    assert.notEqual(bareTimeout.status, 0, 'Valueless --timeout must be rejected');
    const badTimeout = runProvedead(['init', '--timeout', 'abc', '--verify', 'node tests/app.test.mjs'], dir);
    assert.notEqual(badTimeout.status, 0, 'Non-numeric --timeout must be rejected');

    // Init cleanly in assisted mode, then try bypassing LOW block via repeated or bare --confidence
    assert.equal(runProvedead(['init', '--verify', 'node tests/app.test.mjs'], dir).status, 0);

    rmSync(join(dir, 'src/dead.mjs'));
    const dupLow = runProvedead(
      ['commit-cut', '--confidence', 'LOW', '--confidence', 'LOW', '--reason', 'bypass attempt'],
      dir
    );
    assert.notEqual(dupLow.status, 0, 'Repeated --confidence LOW must NOT commit');
    assert.equal(existsSync(join(dir, 'src/dead.mjs')), false, 'Rejected flag error should not silently commit');

    const bareConf = runProvedead(['commit-cut', '--confidence', '--reason', 'bare confidence'], dir);
    assert.notEqual(bareConf.status, 0, 'Bare valueless --confidence must be rejected');
  } finally {
    safeRm(dir);
  }
});

test('built-in fallback scanner respects barrel index.ts imports, 1-char stems, and $-prefixed identifiers without false dead hits', () => {
  const { dir } = makeTempRepo();
  try {
    mkdirSync(join(dir, 'src/utils'), { recursive: true });
    writeFileSync(
      join(dir, 'src/live.mjs'),
      "import { greet } from './utils';\nimport { fa } from './a';\nimport { $api } from './dollar.mjs';\nexport const add = (a, b) => (greet() && fa() && $api() ? a + b : 0);\n"
    );
    writeFileSync(
      join(dir, 'src/utils/index.mjs'),
      "import { fmt } from './helper.mjs';\nexport function greet() { return fmt('hi'); }\n"
    );
    writeFileSync(
      join(dir, 'src/utils/helper.mjs'),
      "import { greet } from './index.mjs';\nexport function fmt(s) { return greet ? s : ''; }\n"
    );
    writeFileSync(join(dir, 'src/a.mjs'), 'export function fa() { return 1; }\n');
    writeFileSync(join(dir, 'src/dollar.mjs'), 'function $internal() { return 1; }\nexport function $api() { return $internal(); }\n');
    git(['add', '-A'], dir);
    git(['commit', '-m', 'add barrel cycle, 1-char stem, and dollar identifiers'], dir);

    const scan = runProvedead(['scan', '--json', '--no-cache'], dir);
    assert.equal(scan.status, 0, scan.stderr);
    const parsed = JSON.parse(scan.stdout);
    const flaggedFiles = parsed.fileCandidates.map((c) => c.file);
    assert.ok(!flaggedFiles.includes('src/utils/index.mjs'), `Live barrel index.mjs must not be flagged dead: ${flaggedFiles.join(', ')}`);
    assert.ok(!flaggedFiles.includes('src/utils/helper.mjs'), `Live barrel cycle helper.mjs must not be flagged dead: ${flaggedFiles.join(', ')}`);
    assert.ok(!flaggedFiles.includes('src/a.mjs'), `Live 1-char stem a.mjs must not be flagged dead: ${flaggedFiles.join(', ')}`);
    assert.ok(!parsed.exportCandidates.some((e) => e.name === '$api'), 'Live $api export must not be flagged unused');
    assert.ok(!parsed.lintFindings.some((l) => l.message.includes('$api') || l.message.includes('$internal')), 'Live $-identifiers must not be flagged unused');
  } finally {
    safeRm(dir);
  }
});

test('scan detects empty-stdout analyzer crashes (eslint exit 2) and falls back honestly instead of claiming Status OK', () => {
  const { dir } = makeTempRepo();
  try {
    const binDir = join(dir, 'node_modules', '.bin');
    mkdirSync(binDir, { recursive: true });
    if (process.platform === 'win32') {
      writeFileSync(join(binDir, 'eslint.cmd'), '@echo off\r\necho Oops! Something went wrong! 1>&2\r\nexit /b 2\r\n');
    } else {
      const sh = join(binDir, 'eslint');
      writeFileSync(sh, '#!/bin/sh\necho "Oops! Something went wrong!" >&2\nexit 2\n');
      chmodSync(sh, 0o755);
    }

    const scan = runProvedead(['scan', '--json', '--no-cache'], dir);
    assert.equal(scan.status, 0, scan.stderr);
    const parsed = JSON.parse(scan.stdout);
    assert.equal(parsed.analyzers.eslint.error, true, 'ESLint exit 2 with empty stdout must be marked error');
    assert.equal(parsed.scanStatus, 'fallback', 'Must fall back to builtin instead of reporting ok');
    assert.ok(parsed.fileCandidates.some((c) => c.file === 'src/dead.mjs'), 'Fallback must still find src/dead.mjs');
  } finally {
    safeRm(dir);
  }
});

test('stripJsComments handles JSX self-closing tags after braces, regex after if (...), obj.in / 2, and CRLF strings', () => {
  const { dir } = makeTempRepo();
  try {
    writeFileSync(join(dir, 'src/still-dead.mjs'), 'export const stillDead = () => 0;\n');
    writeFileSync(
      join(dir, 'src/jsx-and-regex.tsx'),
      [
        "import { add } from './live.mjs';",
        'export const Comp = (props: any) => <Widget a={props.x} />; // import "./still-dead.mjs"',
        'export function check(x: boolean, s: string, obj: any) {',
        '  const ratio = obj.in / 2; /* import "./still-dead.mjs" */',
        '  const winStr = "hello \\\r\nworld // keep";',
        '  if (x) /[/*]/.test(s);',
        '  return { ratio, winStr, total: add(1, 2) };',
        '}',
        'export function liveAfterRegex() { return check(true, "a", { in: 4 }); }',
        ''
      ].join('\n')
    );
    writeFileSync(
      join(dir, 'src/live.mjs'),
      "import { Comp, liveAfterRegex } from './jsx-and-regex.tsx';\nexport const add = (a, b) => (Comp && liveAfterRegex ? a + b : 0);\n"
    );
    git(['add', '-A'], dir);
    git(['commit', '-m', 'add jsx self-closing and regex edge cases'], dir);

    const scan = runProvedead(['scan', '--json', '--no-cache'], dir);
    assert.equal(scan.status, 0, scan.stderr);
    const parsed = JSON.parse(scan.stdout);

    // Commented-out import after `<Widget a={props.x} />` and `obj.in / 2` must be stripped -> still-dead.mjs stays dead
    assert.ok(
      parsed.fileCandidates.some((c) => c.file === 'src/still-dead.mjs'),
      'Commented import after JSX self-closing tag / obj.in must not hide src/still-dead.mjs'
    );
    // `if (x) /[/*]/.test(s)` must NOT swallow `add` usage or `liveAfterRegex` to EOF
    const badLint = parsed.lintFindings.filter((l) => l.file === 'src/jsx-and-regex.tsx');
    assert.equal(badLint.length, 0, `Expected 0 false unused imports after regex, got: ${JSON.stringify(badLint)}`);
  } finally {
    safeRm(dir);
  }
});

test('--files check runs before auto/confidence rollback and monorepo CLI --protect / --clean / --files resolve relative to projectRoot', () => {
  const { dir } = makeTempRepo();
  try {
    mkdirSync(join(dir, 'src/plugins'), { recursive: true });
    writeFileSync(join(dir, 'src/plugins/wip.mjs'), 'export const wip = () => 1;\n');
    git(['add', '-A'], dir);
    git(['commit', '-m', 'add plugin wip'], dir);

    // Part A: --files must refuse out-of-scope edits BEFORE auto-mode rollback discards them
    assert.equal(runProvedead(['init', '--mode', 'auto', '--verify', 'node tests/app.test.mjs'], dir).status, 0);
    rmSync(join(dir, 'src/dead.mjs'));
    writeFileSync(join(dir, 'src/plugins/wip.mjs'), 'export const wip = () => 999;\n');
    const outOfScope = runProvedead(
      ['commit-cut', '--files', 'src/dead.mjs', '--confidence', 'HIGH', '--reason', 'only dead'],
      dir
    );
    assert.equal(outOfScope.status, 1);
    assert.match(outOfScope.stderr, /Out-of-scope/i);
    assert.match(readFileSync(join(dir, 'src/plugins/wip.mjs'), 'utf8'), /999/, 'Unrelated out-of-scope edit must NOT be reverted');
    assert.equal(runProvedead(['abort'], dir).status, 0);

    // Part B: Monorepo subpackage CLI --protect / --clean / --files resolve relative to projectRoot
    const pkgDir = join(dir, 'packages/web');
    mkdirSync(join(pkgDir, 'src/billing'), { recursive: true });
    mkdirSync(join(pkgDir, 'tests'), { recursive: true });
    writeFileSync(join(dir, '.gitignore'), 'dist/\npackages/web/dist/\n');
    writeFileSync(
      join(pkgDir, 'package.json'),
      JSON.stringify({ name: 'web', type: 'module', scripts: { test: 'node tests/web.test.mjs' } }, null, 2)
    );
    writeFileSync(join(pkgDir, 'src/billing/charge.mjs'), 'export const charge = () => true;\n');
    writeFileSync(join(pkgDir, 'src/orphan.mjs'), 'export const orphan = () => 0;\n');
    writeFileSync(join(pkgDir, 'tests/web.test.mjs'), 'process.exit(0);\n');
    git(['add', '-A'], dir);
    git(['commit', '-m', 'add monorepo pkg'], dir);

    const initMono = runProvedead(['init', '--protect', 'src/billing', '--clean', 'dist'], pkgDir);
    assert.equal(initMono.status, 0, initMono.stderr);
    const initJson = JSON.parse(initMono.stdout);
    assert.deepEqual(initJson.cleanDirs, ['packages/web/dist']);
    assert.ok(initJson.extraProtects.includes('packages/web/src/billing'));

    rmSync(join(pkgDir, 'src/billing/charge.mjs'));
    const blocked = runProvedead(['commit-cut', '--reason', 'try delete protected billing'], pkgDir);
    assert.equal(blocked.status, 2, 'Monorepo --protect src/billing must block packages/web/src/billing/charge.mjs');
    assert.equal(existsSync(join(pkgDir, 'src/billing/charge.mjs')), true);

    rmSync(join(pkgDir, 'src/orphan.mjs'));
    const scopedCut = runProvedead(['commit-cut', '--files', 'src/orphan.mjs', '--reason', 'scoped monorepo cut'], pkgDir);
    assert.equal(scopedCut.status, 0, scopedCut.stderr);
  } finally {
    safeRm(dir);
  }
});

test('confidence & trap precision: arr[i + 1] does not demote exports, plain error.ts is not Next.js, ./plugins/${x} does not trap src/dead.ts, and knip.config.ts/.envrc/Dockerfile-prod are locked', () => {
  const { dir } = makeTempRepo();
  try {
    mkdirSync(join(dir, 'src/utils'), { recursive: true });
    mkdirSync(join(dir, 'src/plugins'), { recursive: true });
    writeFileSync(
      join(dir, 'src/live.mjs'),
      "export const add = (a, b) => { const arr = [a, b]; return arr[0] + arr[0 + 1]; };\nexport const load = (name) => import(`./plugins/${name}.mjs`);\n"
    );
    writeFileSync(join(dir, 'src/utils/error.ts'), 'export const deadErrorHelper = () => "err";\n');
    writeFileSync(join(dir, 'src/plugins/p1.mjs'), 'export const p1 = 1;\n');
    writeFileSync(join(dir, 'knip.config.ts'), 'export default {};\n');
    writeFileSync(join(dir, '.envrc'), 'export FOO=1\n');
    writeFileSync(join(dir, 'Dockerfile-prod'), 'FROM node:22\n');
    git(['add', '-A'], dir);
    git(['commit', '-m', 'add precision fixtures'], dir);

    const scan = runProvedead(['scan', '--json', '--no-cache'], dir);
    assert.equal(scan.status, 0, scan.stderr);
    const parsed = JSON.parse(scan.stdout);

    // 1. arr[0 + 1] must NOT trigger dynamicLookup hint on exports
    const deadExp = parsed.exportCandidates.find((e) => e.file === 'src/dead.mjs');
    assert.ok(deadExp, 'Expected src/dead.mjs export candidate');
    assert.ok(!deadExp.hints.some((h) => /bracket property/i.test(h)), `arr[0 + 1] must not trigger dynamic lookup: ${deadExp.hints.join('; ')}`);

    // 2. import(`./plugins/${name}.mjs`) in src/live.mjs must trap src/plugins/p1.mjs, NOT src/dead.mjs
    const deadFile = parsed.fileCandidates.find((c) => c.file === 'src/dead.mjs');
    assert.equal(deadFile?.classification, 'candidate-dead', `src/dead.mjs must not be false-trapped by ./plugins/ template: ${JSON.stringify(deadFile)}`);
    const pluginFile = parsed.fileCandidates.find((c) => c.file === 'src/plugins/p1.mjs');
    assert.equal(pluginFile?.classification, 'likely-trap', 'src/plugins/p1.mjs must be trapped by ./plugins/${name}');

    // 3. src/utils/error.ts outside app/ must NOT be misclassified as Next.js App Router trap
    const errFile = parsed.fileCandidates.find((c) => c.file === 'src/utils/error.ts');
    assert.equal(errFile?.classification, 'candidate-dead', `src/utils/error.ts should not be tagged Next.js trap: ${JSON.stringify(errFile)}`);

    // 4. knip.config.ts, .envrc, Dockerfile-prod must be mechanically protected
    assert.equal(runProvedead(['init', '--verify', 'node tests/app.test.mjs'], dir).status, 0);
    for (const rel of ['knip.config.ts', '.envrc', 'Dockerfile-prod']) {
      rmSync(join(dir, rel));
      const res = runProvedead(['commit-cut', '--reason', `delete ${rel}`], dir);
      assert.equal(res.status, 2, `Expected ${rel} to be mechanically protected`);
      assert.equal(existsSync(join(dir, rel)), true);
    }
  } finally {
    safeRm(dir);
  }
});

test('ci-report --fail-on-dead supports Python/Go/Rust, respects =false, escapes HTML/backticks, and avoids contradictory empty banner', () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'provedead-cirep-'));
  try {
    const script = resolve(__dirname, '../skills/provedead/scripts/ci-report.mjs');
    const pyJson = join(baseDir, 'py-scan.json');
    writeFileSync(
      pyJson,
      JSON.stringify({
        ecosystem: 'python',
        scanStatus: 'ok',
        summary: { candidateDeadFiles: 0, likelyTrapFiles: 0, exportCandidates: 1, lintFindings: 0 },
        fileCandidates: [],
        exportCandidates: [{ file: 'app/unused.py', line: 10, name: 'dead_fn', confidence: 'HIGH', hints: [] }],
        lintFindings: []
      })
    );

    const failPy = spawnSync(process.execPath, [script, '--input', pyJson, '--fail-on-dead'], { encoding: 'utf8' });
    assert.equal(failPy.status, 1, 'Python dead exportCandidates must trigger --fail-on-dead');

    const explicitFalse = spawnSync(process.execPath, [script, '--input', pyJson, '--fail-on-dead=false'], { encoding: 'utf8' });
    assert.equal(explicitFalse.status, 0, '--fail-on-dead=false must NOT fail');

    const md = renderMarkdownReport({
      ecosystem: 'js-ts',
      scanStatus: 'fallback',
      summary: { candidateDeadFiles: 0, likelyTrapFiles: 0, exportCandidates: 0, lintFindings: 0 },
      fileCandidates: [
        {
          file: 'src/maybe.ts',
          classification: 'needs-review',
          confidence: 'UNKNOWN',
          hints: ['Caller `src/app.ts` <img src=x> uses import.meta.glob']
        }
      ],
      exportCandidates: [],
      lintFindings: []
    });
    assert.ok(!/No dead-code candidates detected/i.test(md), 'Must not print empty banner when needs-review rows exist');
    assert.ok(!/<img\b/i.test(md), 'Must escape HTML tags inside markdown report cells');
  } finally {
    safeRm(baseDir);
  }
});

test('safeRevertTo backs up staged new files (A ), scan cache honors flag changes & --no-cache, and readJsonSafe strips UTF-8 BOM', () => {
  const { dir } = makeTempRepo();
  try {
    // 1. UTF-8 BOM in package.json must still detect js-ts ecosystem
    const pkgText = readFileSync(join(dir, 'package.json'), 'utf8');
    writeFileSync(join(dir, 'package.json'), `\uFEFF${pkgText}`, 'utf8');
    git(['add', 'package.json'], dir);
    git(['commit', '-m', 'add UTF-8 BOM to package.json'], dir);

    const bomScan = runProvedead(['scan', '--json', '--timeout', '30'], dir);
    assert.equal(bomScan.status, 0, bomScan.stderr);
    const bomJson = JSON.parse(bomScan.stdout);
    assert.equal(bomJson.ecosystem, 'js-ts');
    assert.equal(bomJson.detected.timeoutSec, 30);

    // 2. Changing --timeout must NOT hit stale cache
    const changedFlag = runProvedead(['scan', '--json', '--timeout', '99'], dir);
    assert.equal(changedFlag.status, 0, changedFlag.stderr);
    const changedJson = JSON.parse(changedFlag.stdout);
    assert.equal(changedJson.cached, false, 'Different --timeout must invalidate scan cache');
    assert.equal(changedJson.detected.timeoutSec, 99);

    // 3. Staged new file (`git add`) must be backed up safely on rollback instead of permanently deleted
    assert.equal(runProvedead(['init', '--verify', 'node tests/app.test.mjs'], dir).status, 0);
    writeFileSync(join(dir, 'src/live.mjs'), 'export const add = (a, b) => a - b;\n');
    writeFileSync(join(dir, 'src/brand-new-wip.txt'), 'precious staged wip\n');
    git(['add', 'src/brand-new-wip.txt'], dir);
    const rev = runProvedead(['commit-cut', '--reason', 'break live while staged wip exists'], dir);
    assert.equal(rev.status, 3);
    const revJson = JSON.parse(rev.stdout);
    assert.ok(revJson.backupDir, 'Staged new file must be backed up before git reset --hard');
    assert.ok(revJson.backedUpUntracked.includes('src/brand-new-wip.txt'));
    assert.equal(readFileSync(join(revJson.backupDir, 'src/brand-new-wip.txt'), 'utf8'), 'precious staged wip\n');
  } finally {
    safeRm(dir);
  }
});

test('scan works cleanly with valid JSON local knip and eslint binaries, filters protected & monorepo --protect paths', () => {
  const { dir } = makeTempRepo();
  try {
    const pkgDir = join(dir, 'packages/web');
    mkdirSync(join(pkgDir, 'src/billing'), { recursive: true });
    mkdirSync(join(pkgDir, 'tests'), { recursive: true });
    writeFileSync(
      join(pkgDir, 'package.json'),
      JSON.stringify({ name: 'web', type: 'module', scripts: { test: 'node tests/web.test.mjs' } }, null, 2)
    );
    writeFileSync(join(pkgDir, 'src/live.mjs'), 'export const ok = () => 1;\n');
    writeFileSync(join(pkgDir, 'src/dead.mjs'), 'export const dead = () => 0;\n');
    writeFileSync(join(pkgDir, 'src/billing/secret.mjs'), 'export const bill = () => 99;\n');
    writeFileSync(join(pkgDir, 'tests/web.test.mjs'), 'process.exit(0);\n');
    git(['add', '-A'], dir);
    git(['commit', '-m', 'add monorepo pkg for stubbed knip/eslint'], dir);

    // Install stubbed working local knip & eslint inside repo root node_modules/.bin
    const binDir = join(dir, 'node_modules', '.bin');
    mkdirSync(binDir, { recursive: true });
    const knipJs = join(binDir, 'knip-stub.mjs');
    const eslintJs = join(binDir, 'eslint-stub.mjs');
    writeFileSync(
      knipJs,
      `console.log(JSON.stringify({
        files: ['src/dead.mjs', 'tests/web.test.mjs', 'src/billing/secret.mjs'],
        issues: [{ file: 'src/live.mjs', exports: [{ name: 'ok', line: 1 }] }]
      }));\n`
    );
    writeFileSync(
      eslintJs,
      `import { resolve } from 'node:path';
      console.log(JSON.stringify([
        { filePath: resolve(process.cwd(), 'src/live.mjs'), messages: [{ ruleId: 'no-unused-vars', line: 1, message: "'tmp' is assigned a value but never used." }] },
        { filePath: resolve(process.cwd(), 'src/billing/secret.mjs'), messages: [{ ruleId: 'no-unused-vars', line: 1, message: "'billTmp' is unused." }] }
      ]));\n`
    );
    if (process.platform === 'win32') {
      writeFileSync(join(binDir, 'knip.cmd'), `@echo off\r\n"${process.execPath}" "${knipJs}"\r\n`);
      writeFileSync(join(binDir, 'eslint.cmd'), `@echo off\r\n"${process.execPath}" "${eslintJs}"\r\n`);
    } else {
      writeFileSync(join(binDir, 'knip'), `#!/bin/sh\nexec "${process.execPath}" "${knipJs}"\n`);
      writeFileSync(join(binDir, 'eslint'), `#!/bin/sh\nexec "${process.execPath}" "${eslintJs}"\n`);
      chmodSync(join(binDir, 'knip'), 0o755);
      chmodSync(join(binDir, 'eslint'), 0o755);
    }

    const scan = runProvedead(['scan', '--json', '--no-cache', '--protect', 'src/billing'], pkgDir);
    assert.equal(scan.status, 0, scan.stderr);
    const parsed = JSON.parse(scan.stdout);
    assert.equal(parsed.scanStatus, 'ok', `Expected scanStatus ok with working knip+eslint, got: ${JSON.stringify(parsed.analyzers)}`);
    assert.notEqual(parsed.analyzers.knip.parseError, true);
    assert.notEqual(parsed.analyzers.eslint.parseError, true);
    const files = parsed.fileCandidates.map((c) => c.file);
    assert.ok(files.includes('src/dead.mjs'), 'Unprotected dead file should be reported');
    assert.ok(!files.includes('tests/web.test.mjs'), 'Protected test file must be filtered out');
    assert.ok(!files.includes('src/billing/secret.mjs'), 'Monorepo --protect file must be filtered out of knip');
    assert.ok(!parsed.lintFindings.some((l) => l.file.includes('billing/secret')), 'Monorepo --protect file must be filtered out of eslint');
    assert.ok(parsed.lintFindings.some((l) => l.file === 'src/live.mjs'), 'ESLint finding on live.mjs should be kept');
  } finally {
    safeRm(dir);
  }
});

test('safeRevertTo preserves staged new file on backup failure, and strict flag/config/trivial-verify gates reject bypasses', () => {
  const { dir } = makeTempRepo('main');
  try {
    // 1. Trivial verify bypasses: `npm test || true`, `echo "pass; done"`
    for (const cmd of ['npm test || true', 'npm test; true', 'echo "pass; done"', '((true))', 'true a b']) {
      const r = runProvedead(['init', '--verify', cmd], dir);
      assert.notEqual(r.status, 0, `Trivial verify "${cmd}" must be refused`);
    }

    // 2. Valueless --clean / --protect / empty --diff "" must be rejected with exit 2
    assert.equal(runProvedead(['init', '--clean', '--verify', 'node tests/app.test.mjs'], dir).status, 2);
    assert.equal(runProvedead(['init', '--clean', '', '--verify', 'node tests/app.test.mjs'], dir).status, 2);
    assert.equal(runProvedead(['scan', '--diff', '', '--no-cache'], dir).status, 2);

    // 3. Duplicate boolean =false must NOT become truthy `[false, false]`
    const headSha = git(['rev-parse', 'HEAD'], dir);
    git(['checkout', '--detach', headSha], dir);
    const dupBool = runProvedead(
      ['init', '--allow-detached=false', '--allow-detached=false', '--verify', 'node tests/app.test.mjs'],
      dir
    );
    assert.equal(dupBool.status, 2, 'Duplicate boolean flag must be rejected');
    git(['checkout', 'main'], dir);

    // 4. .provedead.json `"clean": ["/dist"]` must NOT bypass absolute path rejection
    writeFileSync(join(dir, '.provedead.json'), JSON.stringify({ verify: 'node tests/app.test.mjs', clean: ['/dist'] }));
    git(['add', '.provedead.json'], dir);
    git(['commit', '-m', 'add abs clean config'], dir);
    const absCfg = runProvedead(['init'], dir);
    assert.notEqual(absCfg.status, 0, '.provedead.json clean: ["/dist"] must be refused');
    git(['reset', '--hard', 'HEAD~1'], dir);

    // 5. Empty --files="" must be rejected instead of silently disabling scope check
    assert.equal(runProvedead(['init', '--verify', 'node tests/app.test.mjs'], dir).status, 0);
    rmSync(join(dir, 'src/dead.mjs'));
    const emptyFiles = runProvedead(['commit-cut', '--files=', '--reason', 'empty scope'], dir);
    assert.equal(emptyFiles.status, 2, 'Empty --files= must be rejected');
    assert.equal(existsSync(join(dir, 'src/dead.mjs')), false, 'Rejected flag must not mutate working tree');
    git(['checkout', '--', 'src/dead.mjs'], dir);

    // 6. Staged new file (`A `) must NOT be permanently deleted by `git reset --hard` when backup fails!
    writeFileSync(join(dir, '.git', 'provedead-backups'), 'block-backup-dir\n');
    writeFileSync(join(dir, 'src/live.mjs'), 'export const add = (a, b) => a - b;\n');
    writeFileSync(join(dir, 'src/staged-precious.txt'), 'do not lose me\n');
    git(['add', 'src/staged-precious.txt'], dir);
    const rev = runProvedead(['commit-cut', '--reason', 'break live with blocked staged-new backup'], dir);
    assert.equal(rev.status, 3);
    const revJson = JSON.parse(rev.stdout);
    assert.equal(revJson.rollbackVerified, false);
    assert.equal(
      existsSync(join(dir, 'src/staged-precious.txt')),
      true,
      'Staged new file MUST remain intact on disk when backup fails!'
    );
    assert.equal(readFileSync(join(dir, 'src/staged-precious.txt'), 'utf8'), 'do not lose me\n');
  } finally {
    safeRm(dir);
  }
});

test('stripJsComments handles export default /[/*]/ and ci-report --fail-on-dead ignores likely-trap LOW Python/Go/Rust symbols', () => {
  const { dir } = makeTempRepo();
  const baseDir = mkdtempSync(join(tmpdir(), 'provedead-cirep2-'));
  try {
    writeFileSync(
      join(dir, 'src/def-re.mjs'),
      "import { add } from './live.mjs';\nexport default /[/*]/;\nexport function afterDefault() { return add(1, 2); }\n"
    );
    writeFileSync(
      join(dir, 'src/live.mjs'),
      "import re, { afterDefault } from './def-re.mjs';\nexport const add = (a, b) => (re && afterDefault ? a + b : 0);\n"
    );
    git(['add', '-A'], dir);
    git(['commit', '-m', 'add export default regex'], dir);

    const scan = runProvedead(['scan', '--json', '--no-cache'], dir);
    assert.equal(scan.status, 0, scan.stderr);
    const parsed = JSON.parse(scan.stdout);
    const badLint = parsed.lintFindings.filter((l) => l.file === 'src/def-re.mjs');
    assert.equal(badLint.length, 0, `export default /[/*]/ must not eat file to EOF: ${JSON.stringify(badLint)}`);

    const script = resolve(__dirname, '../skills/provedead/scripts/ci-report.mjs');
    const trapOnlyJson = join(baseDir, 'py-trap.json');
    writeFileSync(
      trapOnlyJson,
      JSON.stringify({
        ecosystem: 'python',
        scanStatus: 'ok',
        summary: { candidateDeadFiles: 0, likelyTrapFiles: 0, exportCandidates: 1, lintFindings: 0 },
        fileCandidates: [],
        exportCandidates: [
          {
            file: 'app/plugin.py',
            line: 5,
            name: 'hook',
            classification: 'likely-trap',
            confidence: 'LOW',
            hints: ['Repo uses importlib.import_module']
          }
        ],
        lintFindings: []
      })
    );
    const res = spawnSync(process.execPath, [script, '--input', trapOnlyJson, '--fail-on-dead'], { encoding: 'utf8' });
    assert.equal(res.status, 0, 'Python report with ONLY likely-trap LOW symbols must NOT fail --fail-on-dead');
  } finally {
    safeRm(dir);
    safeRm(baseDir);
  }
});

test('fallback scanner ignores code inside template literals, handles Storybook conventions, scopes package.json index entrypoints, and reports exact declaration line numbers', () => {
  const { dir } = makeTempRepo();
  try {
    mkdirSync(join(dir, 'storybook/stories'), { recursive: true });
    mkdirSync(join(dir, 'www/src/Guide'), { recursive: true });
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify(
        {
          name: 'recharts-like',
          type: 'module',
          main: 'dist/esm/index.js',
          exports: {
            './sub/*': './dist/sub/*.js'
          },
          scripts: { test: 'node tests/app.test.mjs', build: 'vite build' }
        },
        null,
        2
      )
    );
    mkdirSync(join(dir, 'src/sub'), { recursive: true });
    writeFileSync(join(dir, 'src/index.ts'), '\uFEFFexport const publicApi = () => 1;\n');
    writeFileSync(join(dir, 'src/sub/widget.ts'), 'export const widget = () => 2;\n');
    // Dead file named `src/build.ts` must NOT be hidden by `scripts.build = "vite build"`!
    writeFileSync(join(dir, 'src/build.ts'), 'export const deadBuildHelper = () => 3;\n');
    // Blank lines above export must NOT shift reported line number, and code inside template literals must NOT produce false findings
    writeFileSync(
      join(dir, 'www/src/Guide/index.mjs'),
      [
        "import { add } from '../../../src/live.mjs';",
        '',
        '',
        'const docExample = `',
        "import { fakeUnused } from 'recharts';",
        'export const fakeDocExport = 1;',
        'function FakeDocComponent() { return null; }',
        '`;',
        '',
        '',
        'export const realUnusedGuideExport = () => add(1, 2);',
        'export function GuidePage() { return docExample; }',
        ''
      ].join('\n')
    );
    writeFileSync(
      join(dir, 'src/live.mjs'),
      "import { GuidePage } from '../www/src/Guide/index.mjs';\nexport const add = (a, b) => (GuidePage ? a + b : 0);\n"
    );
    // Storybook story & manager files must not spam fallback candidates and must be auto-mode protected
    writeFileSync(
      join(dir, 'storybook/stories/Chart.stories.tsx'),
      "import { add } from '../../src/live.mjs';\nexport default { title: 'Chart' };\nexport const DefaultStory = () => add(1, 2);\n"
    );
    writeFileSync(join(dir, 'storybook/manager.ts'), 'export const configured = true;\n');

    git(['add', '-A'], dir);
    git(['commit', '-m', 'add template docs, nested index.tsx, and storybook files'], dir);

    const scan = runProvedead(['scan', '--json', '--no-cache'], dir);
    assert.equal(scan.status, 0, scan.stderr);
    const parsed = JSON.parse(scan.stdout);

    // 1. Template literal docs code must produce ZERO false exports or lint findings
    assert.ok(
      !parsed.exportCandidates.some((e) => e.name === 'fakeDocExport'),
      `Template literal export must not be flagged: ${JSON.stringify(parsed.exportCandidates)}`
    );
    assert.ok(
      !parsed.lintFindings.some((l) => /fakeUnused|FakeDocComponent/.test(l.message)),
      `Template literal import/function must not be flagged: ${JSON.stringify(parsed.lintFindings)}`
    );

    // 2. Real export after blank lines reports EXACT line 11 and is NOT falsely tagged as package.json main entrypoint
    const realExp = parsed.exportCandidates.find((e) => e.name === 'realUnusedGuideExport');
    assert.ok(realExp, 'Expected realUnusedGuideExport to be detected');
    assert.equal(realExp.line, 11, `Expected exact line 11 after blank lines, got ${realExp.line}`);
    assert.ok(
      !realExp.hints.some((h) => /package\.json public entrypoint/i.test(h)),
      `Nested www/src/Guide/index.tsx must not match main: lib/index.js: ${realExp.hints.join('; ')}`
    );

    // 3. src/index.ts (with UTF-8 BOM on line 1) matches `dist/esm/index.js`, src/sub/widget.ts matches `./dist/sub/*.js`,
    //    and dead `src/build.ts` is NOT falsely hidden by `scripts.build: "vite build"`!
    const pubExp = parsed.exportCandidates.find((e) => e.file === 'src/index.ts' && e.name === 'publicApi');
    assert.ok(pubExp, 'Expected src/index.ts publicApi export candidate (even with UTF-8 BOM on line 1)');
    assert.ok(
      pubExp.hints.some((h) => /package\.json public entrypoint/i.test(h)),
      'src/index.ts should match main: dist/esm/index.js'
    );
    const subExp = parsed.exportCandidates.find((e) => e.file === 'src/sub/widget.ts' && e.name === 'widget');
    assert.ok(subExp?.hints.some((h) => /package\.json public entrypoint/i.test(h)), 'Wildcard exports ./dist/sub/*.js must match src/sub/widget.ts');
    assert.ok(
      parsed.fileCandidates.some((c) => c.file === 'src/build.ts'),
      'Dead src/build.ts must NOT be hidden by bare script word "build"'
    );

    // 4. Storybook files & CSF story exports must NOT spam fallback findings
    assert.ok(
      !parsed.fileCandidates.some((c) => c.file.includes('storybook/')),
      `Storybook files should not spam fileCandidates: ${JSON.stringify(parsed.fileCandidates)}`
    );
    assert.ok(
      !parsed.exportCandidates.some((e) => e.file.includes('.stories.')),
      `Storybook CSF exports should not spam exportCandidates: ${JSON.stringify(parsed.exportCandidates)}`
    );

    // 5. Auto mode mechanically blocks deleting Storybook files even with --confidence HIGH
    assert.equal(runProvedead(['init', '--mode', 'auto', '--verify', 'node tests/app.test.mjs'], dir).status, 0);
    rmSync(join(dir, 'storybook/stories/Chart.stories.tsx'));
    const blockedStory = runProvedead(
      ['commit-cut', '--confidence', 'HIGH', '--reason', 'try deleting storybook file'],
      dir
    );
    assert.equal(blockedStory.status, 2, 'Auto mode must block deleting Storybook convention files');
    assert.equal(existsSync(join(dir, 'storybook/stories/Chart.stories.tsx')), true);
  } finally {
    safeRm(dir);
  }
});

test('package.json script globs never mark every file live, and cd/--prefix script paths keep their target files', () => {
  const { dir } = makeTempRepo();
  try {
    mkdirSync(join(dir, 'src/features/billing'), { recursive: true });
    mkdirSync(join(dir, 'server'), { recursive: true });
    mkdirSync(join(dir, 'tools'), { recursive: true });
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify(
        {
          name: 'glob-and-cwd',
          type: 'module',
          scripts: {
            test: 'node tests/app.test.mjs',
            lint: 'eslint src/**/*.ts "src/**/**/**/*.ts"',
            start: 'cd server && node main.js',
            gen: 'npm --prefix tools run x && node --cwd=tools gen.mjs'
          }
        },
        null,
        2
      )
    );
    // Nested dead file must still be reported even though `eslint src/**/*.ts` globs over it
    writeFileSync(join(dir, 'src/features/billing/orphan.ts'), 'export const orphanHelper = () => 1;\n');
    // Live via `cd server && node main.js` — must NOT be a HIGH dead-file candidate
    writeFileSync(join(dir, 'server/main.js'), 'console.log("server up");\n');
    // Live via `--cwd=tools gen.mjs`
    writeFileSync(join(dir, 'tools/gen.mjs'), 'console.log("gen");\n');
    // Same basename outside the cd target stays dead
    writeFileSync(join(dir, 'src/main.js'), 'export const notTheServer = 1;\n');

    git(['add', '-A'], dir);
    git(['commit', '-m', 'add glob and cwd scripts'], dir);

    const scan = runProvedead(['scan', '--json', '--no-cache'], dir);
    assert.equal(scan.status, 0, scan.stderr);
    const parsed = JSON.parse(scan.stdout);
    const files = parsed.fileCandidates.map((c) => c.file);

    assert.ok(files.includes('src/features/billing/orphan.ts'), `Script glob must not hide dead src/features/billing/orphan.ts: ${JSON.stringify(files)}`);
    assert.ok(files.includes('src/main.js'), `cd server must not hide unrelated src/main.js: ${JSON.stringify(files)}`);
    assert.ok(!files.includes('server/main.js'), `cd server && node main.js must keep server/main.js: ${JSON.stringify(files)}`);
    assert.ok(!files.includes('tools/gen.mjs'), `--cwd=tools gen.mjs must keep tools/gen.mjs: ${JSON.stringify(files)}`);
  } finally {
    safeRm(dir);
  }
});

test('CJS module.exports with nested bodies lists every top-level key, and JSX apostrophes never hide same-line declarations', () => {
  const { dir } = makeTempRepo();
  try {
    writeFileSync(
      join(dir, 'src/cjs.cjs'),
      [
        'module.exports = {',
        '  liveHelper: () => { return 1; },',
        '  nested: { inner: 1 },',
        '  method() { return 2; },',
        '  deadAfterNested: () => 3',
        '};',
        ''
      ].join('\n')
    );
    writeFileSync(
      join(dir, 'src/view.jsx'),
      [
        "const { add } = require('./live.mjs');",
        'const deadJsxHelper = 1;',
        "const Page = () => <p>Don't panic {add(1, 2)}</p>; module.exports = { Page, deadJsxHelper };",
        ''
      ].join('\n')
    );
    writeFileSync(
      join(dir, 'src/use.mjs'),
      "import { liveHelper } from './cjs.cjs';\nimport { Page } from './view.jsx';\nexport const run = () => [liveHelper(), Page];\n"
    );
    writeFileSync(
      join(dir, 'tests/app.test.mjs'),
      "import assert from 'node:assert/strict';\nimport { add } from '../src/live.mjs';\nimport { run } from '../src/use.mjs';\nassert.equal(add(2, 3), 5);\nvoid run;\n"
    );
    git(['add', '-A'], dir);
    git(['commit', '-m', 'add cjs and jsx'], dir);

    const scan = runProvedead(['scan', '--json', '--no-cache'], dir);
    assert.equal(scan.status, 0, scan.stderr);
    const parsed = JSON.parse(scan.stdout);
    const names = parsed.exportCandidates.map((e) => `${e.file}:${e.name}`);

    // Key after a nested `{ ... }` value must still be collected (was cut off at the first `}`)
    assert.ok(names.includes('src/cjs.cjs:deadAfterNested'), `deadAfterNested must be detected: ${JSON.stringify(names)}`);
    // Shorthand method keys are collected by name (`method() {}` must not read as `method)`)
    assert.ok(names.includes('src/cjs.cjs:method'), `Unused method key must be detected: ${JSON.stringify(names)}`);
    // Nested object keys must never leak in as exports
    assert.ok(!names.includes('src/cjs.cjs:inner'), `Nested key "inner" must not be an export: ${JSON.stringify(names)}`);
    assert.ok(!names.includes('src/cjs.cjs:liveHelper'), `Imported liveHelper must not be flagged: ${JSON.stringify(names)}`);

    // Apostrophe in JSX text must not mask `module.exports` later on the same line
    const sameLine = parsed.exportCandidates.find((e) => e.file === 'src/view.jsx' && e.name === 'deadJsxHelper');
    assert.ok(sameLine, `deadJsxHelper after JSX apostrophe must be detected: ${JSON.stringify(names)}`);
    assert.equal(sameLine.line, 3);
    assert.ok(!names.includes('src/view.jsx:Page'), `Imported Page must not be flagged: ${JSON.stringify(names)}`);
  } finally {
    safeRm(dir);
  }
});

test('knip mode never rates exports HIGH when their module namespace is read with a computed key (registry[fnName])', () => {
  const { dir } = makeTempRepo();
  try {
    writeFileSync(
      join(dir, 'src/discount-registry.mjs'),
      'export function applyVipDiscount(a) { return a * 0.8; }\nexport function applySeasonalDiscount(a) { return a * 0.9; }\n'
    );
    writeFileSync(join(dir, 'src/plain.mjs'), 'export const reallyUnused = 1;\nexport const used = 2;\n');
    writeFileSync(
      join(dir, 'src/pricing.mjs'),
      [
        "import { used } from './plain.mjs';",
        'export async function total(amount, tier) {',
        "  const registry = (await import('./discount-registry.mjs'));",
        '  const fnName = `apply${tier}Discount`;',
        '  const fn = registry[fnName];',
        '  return (fn ? fn(amount) : amount) + used;',
        '}',
        ''
      ].join('\n')
    );
    git(['add', '-A'], dir);
    git(['commit', '-m', 'add namespace-dispatched registry'], dir);

    // Stub knip reporting every export it cannot see a static import for (what real knip does here)
    const binDir = join(dir, 'node_modules', '.bin');
    mkdirSync(binDir, { recursive: true });
    const knipJs = join(binDir, 'knip-stub.mjs');
    writeFileSync(
      knipJs,
      `console.log(JSON.stringify({ files: [], issues: [
        { file: 'src/discount-registry.mjs', exports: [{ name: 'applyVipDiscount', line: 1 }, { name: 'applySeasonalDiscount', line: 2 }] },
        { file: 'src/plain.mjs', exports: [{ name: 'reallyUnused', line: 1 }] }
      ] }));\n`
    );
    if (process.platform === 'win32') {
      writeFileSync(join(binDir, 'knip.cmd'), `@echo off\r\n"${process.execPath}" "${knipJs}"\r\n`);
    } else {
      writeFileSync(join(binDir, 'knip'), `#!/bin/sh\nexec "${process.execPath}" "${knipJs}"\n`);
      chmodSync(join(binDir, 'knip'), 0o755);
    }

    const scan = runProvedead(['scan', '--json', '--no-cache'], dir);
    assert.equal(scan.status, 0, scan.stderr);
    const parsed = JSON.parse(scan.stdout);
    assert.equal(parsed.analyzers.knip.available, true);
    const byName = Object.fromEntries(parsed.exportCandidates.map((e) => [e.name, e]));

    for (const name of ['applyVipDiscount', 'applySeasonalDiscount']) {
      assert.ok(byName[name], `${name} should still be reported for review`);
      assert.equal(byName[name].confidence, 'LOW', `${name} is reachable via registry[fnName] and must be LOW, got ${byName[name].confidence}`);
      assert.ok(
        byName[name].hints.some((h) => /computed key in src\/pricing\.mjs/.test(h)),
        `${name} should explain the computed-key caller: ${byName[name].hints.join('; ')}`
      );
    }
    // A key built in a variable first still counts as a repo-wide dynamic lookup, so other exports drop to MEDIUM
    assert.equal(byName.reallyUnused?.confidence, 'MEDIUM', JSON.stringify(byName.reallyUnused));
  } finally {
    safeRm(dir);
  }
});

test('fallback HIGH needs proof: provable orphans are HIGH, scripts/entry stems/loader dirs stay MEDIUM with the reason', () => {
  const { dir } = makeTempRepo();
  try {
    mkdirSync(join(dir, 'src/features/billing'), { recursive: true });
    mkdirSync(join(dir, 'src/handlers'), { recursive: true });
    mkdirSync(join(dir, 'src/boot'), { recursive: true });
    mkdirSync(join(dir, 'scripts'), { recursive: true });
    writeFileSync(join(dir, 'src/features/billing/staleInvoiceBanner.ts'), 'export function staleInvoiceBanner() {\n  return 1;\n}\n');
    writeFileSync(join(dir, 'scripts/oneOffMigrateThing.mjs'), 'export const run = () => 1;\n');
    writeFileSync(join(dir, 'src/polyfills.ts'), 'export const p = 1;\n');
    writeFileSync(join(dir, 'src/standaloneReport.mjs'), "console.log('report');\n");
    // Opaque loader naming a directory: everything under handlers/ may be loaded at runtime
    writeFileSync(
      join(dir, 'src/boot/loadAll.mjs'),
      "import { readdirSync } from 'node:fs';\nexport async function loadAll(base) {\n  for (const f of readdirSync(base + '/src/handlers')) await import(base + '/src/handlers/' + f);\n}\n"
    );
    writeFileSync(join(dir, 'src/handlersOnly.mjs'), "import { loadAll } from './boot/loadAll.mjs';\nexport default loadAll;\n");
    writeFileSync(join(dir, 'src/handlers/refundIssued.mjs'), 'export const onRefund = () => 1;\n');
    git(['add', '-A'], dir);
    git(['commit', '-m', 'add candidates'], dir);

    const scan = runProvedead(['scan', '--json', '--no-cache'], dir);
    assert.equal(scan.status, 0, scan.stderr);
    const parsed = JSON.parse(scan.stdout);
    assert.equal(parsed.scanStatus ?? parsed.summary?.scanStatus ?? 'fallback', 'fallback');
    const byFile = Object.fromEntries(parsed.fileCandidates.map((c) => [c.file, c]));

    assert.equal(byFile['src/features/billing/staleInvoiceBanner.ts']?.confidence, 'HIGH', JSON.stringify(byFile['src/features/billing/staleInvoiceBanner.ts']));
    for (const [file, why] of [
      ['scripts/oneOffMigrateThing.mjs', /lives under scripts\//],
      ['src/polyfills.ts', /default entry name/],
      ['src/standaloneReport.mjs', /exports nothing/],
      ['src/handlers/refundIssued.mjs', /handlers|capped at MEDIUM/i]
    ]) {
      const c = byFile[file];
      assert.ok(c, `${file} should be reported: ${JSON.stringify(Object.keys(byFile))}`);
      assert.notEqual(c.confidence, 'HIGH', `${file} must not be HIGH: ${JSON.stringify(c)}`);
      assert.ok(c.hints.some((h) => why.test(h)), `${file} must explain the cap: ${JSON.stringify(c.hints)}`);
    }
  } finally {
    safeRm(dir);
  }
});

test('monorepo: nested package entries are live and exports re-exported through a public package index are LOW', () => {
  const { dir } = makeTempRepo();
  try {
    mkdirSync(join(dir, 'packages/shared/src'), { recursive: true });
    mkdirSync(join(dir, 'packages/internal/src'), { recursive: true });
    writeFileSync(join(dir, 'packages/shared/package.json'), JSON.stringify({ name: '@mini/shared', main: 'dist/index.js', exports: { '.': './dist/index.js' } }));
    writeFileSync(join(dir, 'packages/shared/src/index.ts'), "export * from './math';\nexport { formatLabel as label } from './text';\n");
    writeFileSync(join(dir, 'packages/shared/src/math.ts'), 'export function clampToRange(v: number) {\n  return v;\n}\n');
    writeFileSync(join(dir, 'packages/shared/src/text.ts'), 'export function formatLabel() {\n  return 1;\n}\nexport function neverReexported() {\n  return 2;\n}\n');
    writeFileSync(join(dir, 'packages/internal/package.json'), JSON.stringify({ name: '@mini/internal', private: true, main: 'src/entry.ts' }));
    writeFileSync(join(dir, 'packages/internal/src/entry.ts'), "export * from './calc';\n");
    writeFileSync(join(dir, 'packages/internal/src/calc.ts'), 'export function privateUnusedCalc() {\n  return 3;\n}\n');
    git(['add', '-A'], dir);
    git(['commit', '-m', 'add workspace packages'], dir);

    const scan = runProvedead(['scan', '--json', '--no-cache'], dir);
    assert.equal(scan.status, 0, scan.stderr);
    const parsed = JSON.parse(scan.stdout);
    const files = parsed.fileCandidates.map((c) => c.file);
    assert.ok(!files.includes('packages/shared/src/index.ts'), `nested "main" must keep the package index: ${JSON.stringify(files)}`);
    assert.ok(!files.includes('packages/internal/src/entry.ts'), `private package "main" is still an entrypoint: ${JSON.stringify(files)}`);
    const exp = Object.fromEntries(parsed.exportCandidates.map((e) => [e.name, e]));
    assert.equal(exp.clampToRange?.confidence, 'LOW', JSON.stringify(exp.clampToRange));
    assert.ok(exp.clampToRange.hints.some((h) => /Re-exported through package\.json public entrypoint packages\/shared\/src\/index\.ts/.test(h)));
    assert.equal(exp.formatLabel, undefined, 'a named re-export mentions the symbol, so it is never a candidate');
    assert.notEqual(exp.neverReexported?.confidence, 'LOW', `a symbol the index does not re-export stays reviewable: ${JSON.stringify(exp.neverReexported)}`);
    assert.notEqual(exp.privateUnusedCalc?.confidence, 'LOW', 'private workspace packages are not external API');
  } finally {
    safeRm(dir);
  }
});
