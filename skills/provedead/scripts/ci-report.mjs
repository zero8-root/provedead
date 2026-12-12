#!/usr/bin/env node
/**
 * provedead ci-report — Formats `provedead scan --json` output into a clean
 * GitHub PR comment & Step Summary markdown report (zero dependencies).
 */

import { appendFileSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const BOOLEAN_FLAGS = new Set(['summary', 'fail-on-dead', 'help']);
const ALLOWED_FLAGS = new Set(['input', 'out', 'marker-key', 'summary', 'fail-on-dead', 'help']);
const MAX_REPORT_CHARS = 60_000;

function canonicalPath(p) {
  try {
    const resolved = typeof realpathSync.native === 'function' ? realpathSync.native(p) : realpathSync(p);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  } catch {
    const resolved = resolve(p);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  }
}

function parseFlags(argv) {
  const flags = {};
  const setFlag = (key, val) => {
    if (!ALLOWED_FLAGS.has(key)) {
      console.error(`[provedead ci-report] ERROR: Unknown flag "--${key}".`);
      process.exit(2);
    }
    if (key in flags) {
      console.error(`[provedead ci-report] ERROR: Flag "--${key}" cannot be specified more than once.`);
      process.exit(2);
    }
    flags[key] = val;
  };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (t === '-h' || t === '--help') {
      flags.help = true;
    } else if (t.startsWith('--')) {
      const body = t.slice(2);
      const eqIdx = body.indexOf('=');
      if (eqIdx !== -1) {
        const key = body.slice(0, eqIdx);
        const rawVal = body.slice(eqIdx + 1);
        if (BOOLEAN_FLAGS.has(key)) {
          const lower = rawVal.trim().toLowerCase();
          if (lower === 'true' || lower === '1') setFlag(key, true);
          else if (lower === 'false' || lower === '0') setFlag(key, false);
          else {
            console.error(`[provedead ci-report] ERROR: Invalid boolean value "${rawVal}" for flag "--${key}".`);
            process.exit(2);
          }
        } else {
          if (!rawVal.trim()) {
            console.error(`[provedead ci-report] ERROR: Flag "--${key}" requires a non-empty value.`);
            process.exit(2);
          }
          setFlag(key, rawVal.trim());
        }
      } else if (BOOLEAN_FLAGS.has(body)) {
        setFlag(body, true);
      } else {
        const next = argv[i + 1];
        if (!next || !next.trim() || next.startsWith('--') || next === '-h') {
          console.error(`[provedead ci-report] ERROR: Flag "--${body}" requires a non-empty value.`);
          process.exit(2);
        }
        setFlag(body, next.trim());
        i += 1;
      }
    } else if (t.startsWith('-') && t.length > 1) {
      console.error(`[provedead ci-report] ERROR: Unknown short flag "${t}".`);
      process.exit(2);
    }
  }
  return flags;
}

function escCell(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/`/g, "'")
    .replace(/\|/g, '\\|')
    .replace(/\r?\n/g, ' ');
}

function sanitizeMarkerSlug(raw) {
  const cleaned = String(raw ?? '').trim().replace(/^\.\/+/, '').replace(/\/+$/, '');
  if (!cleaned || cleaned === '.') return '';
  return cleaned.replace(/[^A-Za-z0-9._/-]/g, '_').replace(/--+/g, '-');
}

export function renderMarkdownReport(report, options = {}) {
  const s = report.summary ?? {
    candidateDeadFiles: 0,
    needsReviewFiles: 0,
    likelyTrapFiles: 0,
    exportCandidates: 0,
    lintFindings: 0
  };
  const eco = `${report.ecosystem ?? 'unknown'}${report.packageManager ? '/' + report.packageManager : ''}`;
  const markerSlug = sanitizeMarkerSlug(options.markerKey);
  const marker = markerSlug ? `<!-- provedead-pr-scan:${markerSlug} -->` : '<!-- provedead-pr-scan -->';
  const scopeLabel = markerSlug ? ` · \`${escCell(markerSlug)}\`` : '';
  const lines = [
    marker,
    `## provedead Read-Only Scan (\`${escCell(eco)}\`${scopeLabel})`,
    ''
  ];

  if (report.scanStatus === 'unscanned') {
    lines.push(
      `> ⚠️ **Unscanned:** No local analyzers were installed for \`${escCell(eco)}\` in CI. Zero counts below do not guarantee the repository has no dead code.`,
      ''
    );
  } else if (report.scanStatus === 'fallback') {
    lines.push(
      '> ℹ️ **Built-in zero-dep fallback scanner used** (no local `knip`/`eslint` detected). Install local analyzers for full AST precision.',
      ''
    );
  }

  const deadFiles = (report.fileCandidates ?? []).filter((c) => c.classification === 'candidate-dead');
  const reviewFiles = (report.fileCandidates ?? []).filter((c) => c.classification === 'needs-review');
  const trapFiles = (report.fileCandidates ?? []).filter((c) => c.classification === 'likely-trap');
  const needsReviewCount = s.needsReviewFiles ?? reviewFiles.length;

  const bc = s.byConfidence;
  lines.push(
    '| Metric | Count |',
    '| :--- | :---: |',
    `| Candidate dead files (\`[DEAD?]\`) | **${s.candidateDeadFiles ?? 0}** |`,
    ...(needsReviewCount > 0 ? [`| Needs human review (\`[UNKNOWN]\`) | **${needsReviewCount}** |`] : []),
    `| Likely runtime traps (\`[TRAP?]\`) | **${s.likelyTrapFiles ?? 0}** |`,
    `| Unused exports / symbols | **${s.exportCandidates ?? 0}** |`,
    `| Unused locals / unreachable lint findings | **${s.lintFindings ?? 0}** |`
  );
  if (bc) {
    lines.push(
      '',
      `**Confidence breakdown (deterministic):** \`HIGH: ${bc.HIGH ?? 0}\` · \`MEDIUM: ${bc.MEDIUM ?? 0}\` · \`LOW: ${bc.LOW ?? 0}\` · \`UNKNOWN: ${bc.UNKNOWN ?? 0}\``
    );
  }

  if (deadFiles.length > 0) {
    lines.push('', '### Candidate Dead Files (`[DEAD?]`)', '');
    for (const c of deadFiles.slice(0, 25)) {
      const conf = c.confidence ? ` \`[${escCell(c.confidence)}]\`` : '';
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
    if (reviewFiles.length > 25) {
      lines.push(`| _...and ${reviewFiles.length - 25} more_ | See uploaded JSON artifact |`);
    }
  }

  if (trapFiles.length > 0) {
    lines.push('', '### Likely Runtime Traps — Do Not Delete Blindly (`[TRAP?]`)', '');
    lines.push('| File | Why Flagged as Likely Live |', '| :--- | :--- |');
    for (const t of trapFiles.slice(0, 25)) {
      lines.push(`| \`${escCell(t.file)}\` | ${escCell((t.hints ?? []).join('; '))} |`);
    }
    if (trapFiles.length > 25) {
      lines.push(`| _...and ${trapFiles.length - 25} more_ | See uploaded JSON artifact |`);
    }
  }

  if ((report.exportCandidates ?? []).length > 0) {
    lines.push('', '### Export / Symbol Candidates', '');
    lines.push('| Location | Symbol | Notes |', '| :--- | :--- | :--- |');
    for (const e of report.exportCandidates.slice(0, 25)) {
      const conf = e.confidence ? ` \`[${escCell(e.confidence)}]\`` : '';
      lines.push(
        `| \`${escCell(e.file)}:${Number(e.line) || 1}\` | \`${escCell(e.name)}\`${conf} | ${escCell((e.hints ?? []).join('; ') || 'Check callers')} |`
      );
    }
    if (report.exportCandidates.length > 25) {
      lines.push(`| _...and ${report.exportCandidates.length - 25} more_ | | See uploaded JSON artifact |`);
    }
  }

  if ((report.lintFindings ?? []).length > 0) {
    lines.push('', '### Unused Locals & Unreachable Code', '');
    lines.push('| Location | Rule | Notes |', '| :--- | :--- | :--- |');
    for (const l of report.lintFindings.slice(0, 25)) {
      const conf = l.confidence ? ` \`[${escCell(l.confidence)}]\`` : '';
      const note = (l.hints ?? []).length ? l.hints.join('; ') : l.message;
      lines.push(`| \`${escCell(l.file)}:${Number(l.line) || 1}\` | \`${escCell(l.rule)}\`${conf} | ${escCell(note)} |`);
    }
    if (report.lintFindings.length > 25) {
      lines.push(`| _...and ${report.lintFindings.length - 25} more_ | | See uploaded JSON artifact |`);
    }
  }

  if (
    report.scanStatus !== 'unscanned' &&
    (s.candidateDeadFiles ?? 0) === 0 &&
    needsReviewCount === 0 &&
    (s.likelyTrapFiles ?? 0) === 0 &&
    (s.exportCandidates ?? 0) === 0 &&
    (s.lintFindings ?? 0) === 0
  ) {
    lines.push('', '_No dead-code candidates detected by local analyzers._');
  }

  const footer =
    '\n\n<sub>Generated read-only by <a href="https://github.com/zero8-root/provedead">provedead</a> · Run <code>/provedead</code> locally to apply evidenced, atomic, reversible cuts.</sub>';
  let md = lines.join('\n') + footer;
  if (md.length > MAX_REPORT_CHARS) {
    const truncNote = '\n\n> _Report truncated to stay within GitHub PR comment size limits. Download the uploaded JSON artifact for the full list._' + footer;
    md = md.slice(0, MAX_REPORT_CHARS - truncNote.length) + truncNote;
  }
  return md;
}

const isMain = Boolean(process.argv[1]) && canonicalPath(process.argv[1]) === canonicalPath(fileURLToPath(import.meta.url));
if (isMain) {
  const flags = parseFlags(process.argv.slice(2));
  if (flags.help) {
    console.log('Usage: node ci-report.mjs --input <scan.json> [--out <report.md>] [--marker-key <dir>] [--summary] [--fail-on-dead]');
    process.exit(0);
  }
  if (!flags.input) {
    console.error('Usage: node ci-report.mjs --input <scan.json> [--out <report.md>] [--marker-key <dir>] [--summary] [--fail-on-dead]');
    process.exit(2);
  }
  const report = JSON.parse(readFileSync(resolve(flags.input), 'utf8'));
  const md = renderMarkdownReport(report, { markerKey: flags['marker-key'] });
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
  const nonJsDeadExports =
    ['python', 'go', 'rust'].includes(report.ecosystem) &&
    (Array.isArray(report.exportCandidates)
      ? report.exportCandidates.some((e) => e?.classification !== 'likely-trap' && e?.confidence !== 'LOW')
      : (report.summary?.exportCandidates ?? 0) > 0);
  if (flags['fail-on-dead'] && ((report.summary?.candidateDeadFiles ?? 0) > 0 || nonJsDeadExports)) {
    process.exit(1);
  }
}
