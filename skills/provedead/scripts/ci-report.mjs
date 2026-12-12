#!/usr/bin/env node
/**
 * provedead ci-report — Formats `provedead scan --json` output into a clean
 * GitHub PR comment & Step Summary markdown report (zero dependencies).
 */

import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

function parseFlags(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (t.startsWith('--')) {
      const body = t.slice(2);
      const eqIdx = body.indexOf('=');
      if (eqIdx !== -1) {
        flags[body.slice(0, eqIdx)] = body.slice(eqIdx + 1);
      } else {
        const next = argv[i + 1];
        if (!next || next.startsWith('--')) flags[body] = true;
        else {
          flags[body] = next;
          i += 1;
        }
      }
    }
  }
  return flags;
}

function escCell(str) {
  return String(str ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

export function renderMarkdownReport(report) {
  const s = report.summary ?? {
    candidateDeadFiles: 0,
    likelyTrapFiles: 0,
    exportCandidates: 0,
    lintFindings: 0
  };
  const eco = `${report.ecosystem ?? 'unknown'}${report.packageManager ? '/' + report.packageManager : ''}`;
  const lines = [
    '<!-- provedead-pr-scan -->',
    `## provedead Read-Only Scan (\`${eco}\`)`,
    ''
  ];

  if (report.scanStatus === 'unscanned') {
    lines.push(
      `> ⚠️ **Unscanned:** No local analyzers were installed for \`${eco}\` in CI. Zero counts below do not guarantee the repository has no dead code.`,
      ''
    );
  } else if (report.scanStatus === 'fallback') {
    lines.push(
      '> ℹ️ **Built-in zero-dep fallback scanner used** (no local `knip`/`eslint` detected). Install local analyzers for full AST precision.',
      ''
    );
  }

  const bc = s.byConfidence;
  lines.push(
    '| Metric | Count |',
    '| :--- | :---: |',
    `| Candidate dead files (\`[DEAD?]\`) | **${s.candidateDeadFiles}** |`,
    `| Likely runtime traps (\`[TRAP?]\`) | **${s.likelyTrapFiles}** |`,
    `| Unused exports / symbols | **${s.exportCandidates}** |`,
    `| Unused locals / unreachable lint findings | **${s.lintFindings}** |`
  );
  if (bc) {
    lines.push(
      '',
      `**Confidence breakdown (deterministic):** \`HIGH: ${bc.HIGH ?? 0}\` · \`MEDIUM: ${bc.MEDIUM ?? 0}\` · \`LOW: ${bc.LOW ?? 0}\` · \`UNKNOWN: ${bc.UNKNOWN ?? 0}\``
    );
  }

  const deadFiles = (report.fileCandidates ?? []).filter((c) => c.classification === 'candidate-dead');
  const reviewFiles = (report.fileCandidates ?? []).filter((c) => c.classification === 'needs-review');
  const trapFiles = (report.fileCandidates ?? []).filter((c) => c.classification === 'likely-trap');

  if (deadFiles.length > 0) {
    lines.push('', '### Candidate Dead Files (`[DEAD?]`)', '');
    for (const c of deadFiles.slice(0, 25)) {
      const conf = c.confidence ? ` \`[${c.confidence}]\`` : '';
      lines.push(`- \`${escCell(c.file)}\`${conf}`);
    }
    if (deadFiles.length > 25) {
      lines.push(`- _...and ${deadFiles.length - 25} more (see uploaded JSON artifact)_`);
    }
  }

  if (reviewFiles.length > 0) {
    lines.push('', '### Needs Human Review (`[UNKNOWN]`)', '');
    lines.push('| File | Why Uncertain |', '| :--- | :--- |');
    for (const r of reviewFiles.slice(0, 25)) {
      lines.push(`| \`${escCell(r.file)}\` | ${escCell((r.hints ?? []).join('; '))} |`);
    }
  }

  if (trapFiles.length > 0) {
    lines.push('', '### Likely Runtime Traps — Do Not Delete Blindly (`[TRAP?]`)', '');
    lines.push('| File | Why Flagged as Likely Live |', '| :--- | :--- |');
    for (const t of trapFiles.slice(0, 25)) {
      lines.push(`| \`${escCell(t.file)}\` | ${escCell((t.hints ?? []).join('; '))} |`);
    }
  }

  if ((report.exportCandidates ?? []).length > 0) {
    lines.push('', '### Export / Symbol Candidates', '');
    lines.push('| Location | Symbol | Notes |', '| :--- | :--- | :--- |');
    for (const e of report.exportCandidates.slice(0, 25)) {
      lines.push(
        `| \`${escCell(e.file)}:${e.line}\` | \`${escCell(e.name)}\` | ${escCell((e.hints ?? []).join('; ') || 'Check callers')} |`
      );
    }
  }

  if ((report.lintFindings ?? []).length > 0) {
    lines.push('', '### Unused Locals & Unreachable Code', '');
    lines.push('| Location | Rule | Notes |', '| :--- | :--- | :--- |');
    for (const l of report.lintFindings.slice(0, 25)) {
      const note = (l.hints ?? []).length ? l.hints.join('; ') : l.message;
      lines.push(`| \`${escCell(l.file)}:${l.line}\` | \`${escCell(l.rule)}\` | ${escCell(note)} |`);
    }
  }

  if (
    s.candidateDeadFiles === 0 &&
    s.likelyTrapFiles === 0 &&
    s.exportCandidates === 0 &&
    s.lintFindings === 0
  ) {
    lines.push('', '_No dead-code candidates detected by local analyzers._');
  }

  lines.push(
    '',
    '<sub>Generated read-only by <a href="https://github.com/zero8-root/provedead">provedead</a> · Run <code>/provedead</code> locally to apply evidenced, atomic, reversible cuts.</sub>'
  );
  return lines.join('\n');
}

const isMain = Boolean(process.argv[1]) && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const flags = parseFlags(process.argv.slice(2));
  if (!flags.input) {
    console.error('Usage: node ci-report.mjs --input <scan.json> [--out <report.md>] [--summary] [--fail-on-dead]');
    process.exit(2);
  }
  const report = JSON.parse(readFileSync(resolve(flags.input), 'utf8'));
  const md = renderMarkdownReport(report);
  if (flags.out) {
    writeFileSync(resolve(flags.out), md, 'utf8');
  } else {
    console.log(md);
  }
  if (flags.summary && process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${md}\n`, 'utf8');
  }
  if (process.env.GITHUB_OUTPUT) {
    const s = report.summary ?? {};
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      [
        `dead-files=${s.candidateDeadFiles ?? 0}`,
        `trap-files=${s.likelyTrapFiles ?? 0}`,
        `exports=${s.exportCandidates ?? 0}`,
        `lint-findings=${s.lintFindings ?? 0}`
      ].join('\n') + '\n',
      'utf8'
    );
  }
  if (flags['fail-on-dead'] && (report.summary?.candidateDeadFiles ?? 0) > 0) {
    process.exit(1);
  }
}
