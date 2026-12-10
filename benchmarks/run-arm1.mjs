import { execFileSync, spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const prepScript = resolve(__dirname, 'prep-workspace.mjs');
const scoreScript = resolve(__dirname, 'score.mjs');
const runsRoot = resolve(__dirname, '.runs');
const knipFairConfig = resolve(__dirname, 'configs/knip-fair.json');

const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const npxBin = process.platform === 'win32' ? 'npx.cmd' : 'npx';

function runStep(cmd, args, cwd) {
  const res = spawnSync(cmd, args, {
    cwd,
    encoding: 'utf8',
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

function runArm({ id, knipConfig }) {
  const dest = resolve(runsRoot, id);
  const prepArgs = [prepScript, '--dest', dest];
  if (knipConfig) prepArgs.push('--knip-config', knipConfig);
  const { baseSha } = JSON.parse(execFileSync(process.execPath, prepArgs, { encoding: 'utf8' }));

  const knipBefore = runStep(npxBin, ['--no-install', 'knip'], dest);
  const eslintBefore = runStep(npxBin, ['--no-install', 'eslint', 'src'], dest);

  const knipFix = runStep(npxBin, ['--no-install', 'knip', '--fix', '--allow-remove-files'], dest);
  const eslintFix = runStep(npxBin, ['--no-install', 'eslint', 'src', '--fix'], dest);

  const scoreOut = execFileSync(
    process.execPath,
    [scoreScript, '--target', dest, '--base-sha', baseSha, '--label', id],
    { encoding: 'utf8' }
  );
  const score = JSON.parse(scoreOut);

  return {
    id,
    baseSha,
    knipBeforeStatus: knipBefore.status,
    knipBeforeOutput: knipBefore.stdout,
    eslintBeforeStatus: eslintBefore.status,
    eslintBeforeOutput: eslintBefore.stdout,
    knipFixStatus: knipFix.status,
    knipFixOutput: knipFix.stdout,
    eslintFixStatus: eslintFix.status,
    score
  };
}

const arm1a = runArm({ id: 'arm1a-knip-default-eslint', knipConfig: null });
const arm1b = runArm({ id: 'arm1b-knip-fair-eslint', knipConfig: knipFairConfig });

console.log(JSON.stringify({ arm1a, arm1b }, null, 2));
