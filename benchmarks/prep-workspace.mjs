import { cpSync, existsSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const fixtureDir = resolve(__dirname, 'fixture');

function parseArgs(argv) {
  const args = { dest: null, knipConfig: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--dest') args.dest = argv[++i];
    else if (argv[i] === '--knip-config') args.knipConfig = argv[++i];
  }
  if (!args.dest) {
    console.error('Usage: node benchmarks/prep-workspace.mjs --dest <dir> [--knip-config <path>]');
    process.exit(2);
  }
  args.dest = resolve(args.dest);
  return args;
}

const args = parseArgs(process.argv.slice(2));
if (existsSync(args.dest)) {
  rmSync(args.dest, { recursive: true, force: true });
}
mkdirSync(args.dest, { recursive: true });

cpSync(fixtureDir, args.dest, {
  recursive: true,
  filter: (src) => {
    const normalized = src.replace(/\\/g, '/');
    return (
      !normalized.endsWith('/node_modules') &&
      !normalized.includes('/node_modules/') &&
      !normalized.endsWith('/dist') &&
      !normalized.includes('/dist/') &&
      !normalized.endsWith('/.git')
    );
  }
});

if (args.knipConfig) {
  cpSync(resolve(args.knipConfig), resolve(args.dest, 'knip.json'));
}

const fixtureNodeModules = resolve(fixtureDir, 'node_modules');
const destNodeModules = resolve(args.dest, 'node_modules');
if (existsSync(fixtureNodeModules)) {
  try {
    symlinkSync(fixtureNodeModules, destNodeModules, process.platform === 'win32' ? 'junction' : 'dir');
  } catch {
    cpSync(fixtureNodeModules, destNodeModules, { recursive: true });
  }
}

execFileSync('git', ['init', '-b', 'main'], { cwd: args.dest, stdio: 'pipe' });
execFileSync('git', ['config', 'user.email', 'bench@provedead.local'], { cwd: args.dest, stdio: 'pipe' });
execFileSync('git', ['config', 'user.name', 'Provedead Bench'], { cwd: args.dest, stdio: 'pipe' });
execFileSync('git', ['add', '-A'], { cwd: args.dest, stdio: 'pipe' });
execFileSync('git', ['commit', '-m', 'baseline: initial fixture'], { cwd: args.dest, stdio: 'pipe' });
const baseSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: args.dest, encoding: 'utf8' }).trim();

console.log(JSON.stringify({ dest: args.dest, baseSha }));
