import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const prepScript = resolve(__dirname, 'prep-workspace.mjs');
const runsRoot = resolve(__dirname, '.runs');

const count = Number(process.argv[2] ?? 10);
const prefix = process.argv[3] ?? 'arm2-flash-run';
const manifest = [];

for (let i = 1; i <= count; i++) {
  const id = `${prefix}${String(i).padStart(2, '0')}`;
  const dest = resolve(runsRoot, id);
  const out = execFileSync(process.execPath, [prepScript, '--dest', dest], { encoding: 'utf8' });
  const parsed = JSON.parse(out);
  manifest.push({ id, ...parsed });
}

const manifestPath = resolve(runsRoot, `${prefix}manifest.json`);
writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
console.log(JSON.stringify({ manifestPath, count: manifest.length }));
