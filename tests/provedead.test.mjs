import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const scriptPath = resolve(__dirname, '../skills/provedead/scripts/provedead.mjs');

function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function runProvedead(args, cwd) {
  const res = spawnSync(process.execPath, [scriptPath, ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 30_000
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
  writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true } }, null, 2));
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
    assert.equal(ver.stdout, 'provedead 0.2.1');

    const help = runProvedead(['--help'], dir);
    assert.equal(help.status, 0);
    assert.match(help.stdout, /--clean/);
    assert.match(help.stdout, /--protect/);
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

    // 1. Agent runs `git rm` on live file and invokes commit-cut from subdirectory `src/`
    git(['rm', 'src/live.mjs'], dir);
    const rev1 = runProvedead(['commit-cut', '--reason', 'bad delete'], join(dir, 'src'));
    assert.equal(rev1.status, 3);
    assert.equal(existsSync(join(dir, 'src/live.mjs')), true, 'git rm must be fully reverted');
    assert.equal(git(['status', '--porcelain'], dir), '');

    // 2. Agent edits live file, stages it via `git add`, and drops untracked junk
    writeFileSync(join(dir, 'src/live.mjs'), 'export const add = (a, b) => a - b;\n');
    writeFileSync(join(dir, 'src/temp-junk.mjs'), 'export const junk = 1;\n');
    git(['add', 'src/live.mjs'], dir);
    const rev2 = runProvedead(['commit-cut', '--reason', 'bad edit'], join(dir, 'src'));
    assert.equal(rev2.status, 3);
    assert.match(readFileSync(join(dir, 'src/live.mjs'), 'utf8'), /a \+ b/);
    assert.equal(existsSync(join(dir, 'src/temp-junk.mjs')), false, 'untracked junk must be cleaned');
    assert.equal(git(['status', '--porcelain'], dir), '');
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
    // Reject path traversal, .git, and directories with tracked files (`src`)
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

    // Build script that copies src -> dist WITHOUT cleaning old files in dist/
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

    // Delete src/live.mjs; without --clean dist, stale dist/live.mjs would pass!
    rmSync(join(dir, 'src/live.mjs'));
    const rev = runProvedead(['commit-cut', '--reason', 'stale dist trap'], dir);
    assert.equal(rev.status, 3, 'Deleting live.mjs must fail once dist/ is cleaned before verify');
    assert.equal(existsSync(join(dir, 'src/live.mjs')), true, 'src/live.mjs must be restored');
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

    // User switches back to base branch, deletes cut branch manually, and starts editing
    git(['checkout', branchName], dir);
    git(['branch', '-D', cutBranch], dir);
    writeFileSync(join(dir, 'src/live.mjs'), 'export const add = (a, b) => a + b + 0;\n');

    const ab = runProvedead(['abort'], dir);
    assert.equal(ab.status, 0, ab.stderr);
    const abJson = JSON.parse(ab.stdout);
    assert.equal(abJson.status, 'aborted');
    assert.ok(abJson.warnings.length >= 1);
    // Must preserve user's work on the base branch!
    assert.match(readFileSync(join(dir, 'src/live.mjs'), 'utf8'), /\+ 0/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('atomic commit, worktree support, cross-shell receipt, and exact undo', () => {
  const { dir, branchName } = makeTempRepo('feature/billing');
  const wtDir = mkdtempSync(join(tmpdir(), 'provedead-wt-'));
  rmSync(wtDir, { recursive: true, force: true });

  try {
    git(['worktree', 'add', '-b', 'wt/cleanup-base', wtDir, branchName], dir);
    const wtBaseSha = git(['rev-parse', 'HEAD'], wtDir);

    const init = runProvedead(['init', '--verify', 'node tests/app.test.mjs'], wtDir);
    assert.equal(init.status, 0, init.stderr);
    const initJson = JSON.parse(init.stdout);
    assert.equal(initJson.baseBranch, 'wt/cleanup-base');

    rmSync(join(wtDir, 'src/dead.mjs'));
    const cut = runProvedead(['commit-cut', '--target', 'src/dead.mjs', '--reason', '0 refs'], wtDir);
    assert.equal(cut.status, 0, cut.stderr);
    assert.equal(JSON.parse(cut.stdout).loc.deleted, 1);

    assert.equal(
      runProvedead(['skip', '--target', 'src/live.mjs', '--reason', 'imported by tests'], wtDir).status,
      0
    );

    // Verify human-readable text receipt prints separate cross-shell Undo lines (no `&&`)
    const textRcpt = runProvedead(['receipt'], wtDir);
    assert.equal(textRcpt.status, 0, textRcpt.stderr);
    assert.match(textRcpt.stdout, /Undo all:\r?\n  git checkout wt\/cleanup-base\r?\n  git branch -D provedead\/cut-/);

    const jsonRcpt = runProvedead(['receipt', '--json', '--close'], wtDir);
    assert.equal(jsonRcpt.status, 0, jsonRcpt.stderr);
    const rcptJson = JSON.parse(jsonRcpt.stdout);
    assert.deepEqual(rcptJson.undoCommands, [
      'git checkout wt/cleanup-base',
      `git branch -D ${initJson.cutBranch}`
    ]);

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
      // ignore cleanup error
    }
    rmSync(wtDir, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});
