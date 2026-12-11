import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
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
    assert.equal(ver.stdout, 'provedead 0.4.3');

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
