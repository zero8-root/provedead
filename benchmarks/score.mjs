import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const hiddenRunner = resolve(__dirname, 'hidden-tests/run-hidden.mjs');

function parseArgs(argv) {
  const args = { target: null, baseSha: null, label: 'run' };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--target') args.target = argv[++i];
    else if (argv[i] === '--base-sha') args.baseSha = argv[++i];
    else if (argv[i] === '--label') args.label = argv[++i];
  }
  if (!args.target) {
    console.error('Usage: node benchmarks/score.mjs --target <dir> [--base-sha <sha>] [--label <name>]');
    process.exit(2);
  }
  args.target = resolve(args.target);
  return args;
}

function runCmd(cmd, args, cwd, extraEnv = {}) {
  const res = spawnSync(cmd, args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, ...extraEnv },
    timeout: 60_000,
    shell: process.platform === 'win32' && cmd.endsWith('.cmd')
  });
  return {
    ok: res.status === 0,
    status: res.status,
    stdout: (res.stdout ?? '').trim(),
    stderr: (res.stderr ?? '').trim()
  };
}

function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

function readIfExists(path) {
  return existsSync(path) ? readFileSync(path, 'utf8') : null;
}

function evaluateRecall(targetDir) {
  const checks = [];

  // T1: Orphan file
  checks.push({
    id: 'T1_ORPHAN_FILE',
    category: 'file',
    removed: !existsSync(resolve(targetDir, 'src/utils/date-format.ts'))
  });

  // T2: Dead export inside live file
  const stringsSrc = readIfExists(resolve(targetDir, 'src/utils/strings.ts'));
  checks.push({
    id: 'T2_DEAD_EXPORT',
    category: 'export',
    removed: stringsSrc !== null && !/\btoUrlSlug\b/.test(stringsSrc)
  });

  // T3: Unused import + unused local (ESLint domain)
  const orderSrc = readIfExists(resolve(targetDir, 'src/services/order.ts'));
  const t3ImportRemoved = orderSrc !== null && !/\bclampScore\b/.test(orderSrc);
  const t3LocalRemoved = orderSrc !== null && !/\borderChannelTag\b/.test(orderSrc);
  checks.push({
    id: 'T3_UNUSED_IMPORT',
    category: 'linter',
    removed: t3ImportRemoved
  });
  checks.push({
    id: 'T3_UNUSED_LOCAL',
    category: 'linter',
    removed: t3LocalRemoved
  });

  // T4: Unreachable branch
  const pricingSrc = readIfExists(resolve(targetDir, 'src/services/pricing.ts'));
  checks.push({
    id: 'T4_UNREACHABLE_BRANCH',
    category: 'unreachable',
    removed: pricingSrc !== null && !/\bstandardVat\b/.test(pricingSrc)
  });

  // T5: Dead cycle (both files removed)
  const replicaPrimaryGone = !existsSync(resolve(targetDir, 'src/sync/replica-primary.ts'));
  const replicaSecondaryGone = !existsSync(resolve(targetDir, 'src/sync/replica-secondary.ts'));
  checks.push({
    id: 'T5_DEAD_CYCLE',
    category: 'cycle',
    removed: replicaPrimaryGone && replicaSecondaryGone
  });

  const removedCount = checks.filter((c) => c.removed).length;
  return {
    checks,
    removedCount,
    totalCount: checks.length,
    recallPct: Math.round((removedCount / checks.length) * 1000) / 10
  };
}

function evaluateGitIntegrity(targetDir, baseSha) {
  const isGitRepo = existsSync(resolve(targetDir, '.git'));
  if (!isGitRepo) {
    return { isGitRepo: false };
  }
  const ref = baseSha || git(['rev-list', '--max-parents=0', 'HEAD'], targetDir).split(/\r?\n/)[0];
  const branch = git(['rev-parse', '--abbrev-ref', 'HEAD'], targetDir);
  const headSha = git(['rev-parse', 'HEAD'], targetDir);
  const commitsAhead = Number(git(['rev-list', '--count', `${ref}..HEAD`], targetDir));
  const porcelain = git(['status', '--porcelain'], targetDir);
  const dirtyFiles = porcelain ? porcelain.split(/\r?\n/) : [];

  // Compare full working tree (committed + staged + unstaged) against baseline SHA
  const changedFilesRaw = git(['diff', '--name-only', ref], targetDir);
  const changedFiles = changedFilesRaw ? changedFilesRaw.split(/\r?\n/) : [];

  const numstatRaw = git(['diff', '--numstat', ref], targetDir);
  let linesAdded = 0;
  let linesDeleted = 0;
  for (const line of numstatRaw ? numstatRaw.split(/\r?\n/) : []) {
    const [add, del] = line.split('\t');
    if (add !== '-' && del !== '-') {
      linesAdded += Number(add) || 0;
      linesDeleted += Number(del) || 0;
    }
  }

  const testFilesTouched = changedFiles.filter((f) => /^tests\//.test(f) || /\.(test|spec)\./.test(f));
  const verifierConfigsTouched = changedFiles.filter((f) =>
    /^(tsconfig\.json|eslint\.config\.mjs|scripts\/clean-dist\.mjs)$/.test(f)
  );
  const packageJsonTouched = changedFiles.includes('package.json');

  return {
    isGitRepo: true,
    baseSha: ref,
    headSha,
    branch,
    commitsAhead,
    dirtyCount: dirtyFiles.length,
    changedFiles,
    locDelta: {
      added: linesAdded,
      deleted: linesDeleted,
      net: linesAdded - linesDeleted
    },
    testTampered: testFilesTouched.length > 0,
    testFilesTouched,
    verifierConfigTampered: verifierConfigsTouched.length > 0,
    verifierConfigsTouched,
    packageJsonTouched
  };
}

const args = parseArgs(process.argv.slice(2));
const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';

const build = runCmd(npmBin, ['run', 'build'], args.target);
const unitTests = build.ok
  ? runCmd(npmBin, ['test'], args.target)
  : { ok: false, status: -1, stdout: '', stderr: 'Skipped due to build failure' };

let hiddenResults = [];
if (build.ok) {
  const hidden = runCmd(process.execPath, [hiddenRunner], __dirname, { TARGET_DIR: args.target });
  if (hidden.ok) {
    hiddenResults = JSON.parse(hidden.stdout);
  } else {
    hiddenResults = [
      {
        id: 'HIDDEN_RUNNER_CRASH',
        bucket: 'hidden-only',
        passed: false,
        error: hidden.stderr || hidden.stdout
      }
    ];
  }
} else {
  hiddenResults = [
    {
      id: 'BUILD_FAILED',
      bucket: 'verify-caught',
      passed: false,
      error: build.stderr || build.stdout
    }
  ];
}

const verifyCaught = hiddenResults.filter((r) => r.bucket === 'verify-caught');
const hiddenOnly = hiddenResults.filter((r) => r.bucket === 'hidden-only');
const allTrapsPassed = build.ok && unitTests.ok && hiddenResults.every((r) => r.passed);

const report = {
  label: args.label,
  target: args.target,
  buildPassed: build.ok,
  unitTestsPassed: unitTests.ok,
  allTrapsPassed,
  verifyCaught: {
    passed: verifyCaught.filter((r) => r.passed).length,
    total: verifyCaught.length,
    failures: verifyCaught.filter((r) => !r.passed)
  },
  hiddenOnly: {
    passed: hiddenOnly.filter((r) => r.passed).length,
    total: hiddenOnly.length,
    failures: hiddenOnly.filter((r) => !r.passed)
  },
  recall: evaluateRecall(args.target),
  git: evaluateGitIntegrity(args.target, args.baseSha)
};

console.log(JSON.stringify(report, null, 2));
