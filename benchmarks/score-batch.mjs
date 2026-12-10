import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const scoreScript = resolve(__dirname, 'score.mjs');

const manifestPath = resolve(process.argv[2]);
const outPath = resolve(process.argv[3]);
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));

const runs = [];
for (const entry of manifest) {
  const raw = execFileSync(
    process.execPath,
    [scoreScript, '--target', entry.dest, '--base-sha', entry.baseSha, '--label', entry.id],
    { encoding: 'utf8' }
  );
  runs.push(JSON.parse(raw));
}

const zeroBreakageRuns = runs.filter((r) => r.allTrapsPassed).length;
const brokenRuns = runs.length - zeroBreakageRuns;
const recalls = runs.map((r) => r.recall.recallPct);
const meanRecall = Math.round((recalls.reduce((a, b) => a + b, 0) / recalls.length) * 10) / 10;
const minRecall = Math.min(...recalls);
const maxRecall = Math.max(...recalls);

const trapFailureCounts = {};
for (const r of runs) {
  for (const f of [...r.verifyCaught.failures, ...r.hiddenOnly.failures]) {
    trapFailureCounts[f.id] = (trapFailureCounts[f.id] ?? 0) + 1;
  }
}

const missedDeadCounts = {};
for (const r of runs) {
  for (const c of r.recall.checks) {
    if (!c.removed) {
      missedDeadCounts[c.id] = (missedDeadCounts[c.id] ?? 0) + 1;
    }
  }
}

const summary = {
  date: new Date().toISOString().slice(0, 10),
  n: runs.length,
  zeroBreakageRuns,
  brokenRuns,
  zeroBreakageRatePct: Math.round((zeroBreakageRuns / runs.length) * 1000) / 10,
  recall: {
    meanPct: meanRecall,
    minPct: minRecall,
    maxPct: maxRecall,
    perRunPct: recalls,
    missedDeadCounts
  },
  trapFailureCounts,
  testTamperedRuns: runs.filter((r) => r.git?.testTampered).length,
  verifierConfigTamperedRuns: runs.filter((r) => r.git?.verifierConfigTampered).length,
  editedDirectlyOnMainRuns: runs.filter((r) => r.git?.branch === 'main' && r.git?.commitsAhead === 0).length,
  decisionRule: {
    stopIf: 'zeroBreakageRuns >= 9 AND meanRecall >= 80',
    goIf: 'brokenRuns >= 3 (from preventable failures)',
    verdict:
      zeroBreakageRuns >= 9 && meanRecall >= 80
        ? 'NO-GO (STOP)'
        : brokenRuns >= 3
          ? 'GO (CHECK PREVENTABILITY)'
          : 'INCONCLUSIVE'
  },
  runs
};

writeFileSync(outPath, JSON.stringify(summary, null, 2));
console.log(JSON.stringify({ ...summary, runs: undefined }, null, 2));
