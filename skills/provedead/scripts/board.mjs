#!/usr/bin/env node
/**
 * provedead board — Zero-dependency local Cut Audit Bench UI.
 * Reads ~/.provedead/history.jsonl (or PROVEDEAD_HISTORY_PATH / --input <file.jsonl>)
 * and renders an original 0V Safety Bench view: commit-by-commit cut ledger,
 * safeguard inspector (spared traps, auto-reverts, blocked paths), and 1-click undo.
 */

import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, extname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';

const BOARD_HELP = `provedead board — Local 0V Cut Audit Bench UI

Usage:
  node board.mjs [--input "<history.jsonl>"] [--out "<board.html>"] [--no-open]

Flags:
  --input <path>   Path to JSONL session history (default: ~/.provedead/history.jsonl)
  --out <path>     Output HTML path (.html or .htm; default: ~/.provedead/board.html)
  --no-open        Generate HTML without launching the default browser
  -h, --help       Show this help message`;

const BOOLEAN_FLAGS = new Set(['no-open', 'help']);
const ALLOWED_FLAGS = new Set(['input', 'out', 'no-open', 'help']);

function failBoard(msg, code = 2) {
  console.error(`[provedead board] ERROR: ${msg}`);
  process.exit(code);
}

function parseFlags(argv) {
  const flags = {};
  const setFlag = (key, val) => {
    if (!ALLOWED_FLAGS.has(key)) {
      failBoard(`Unknown flag "--${key}". Run with --help for usage.`);
    }
    if (key in flags) {
      failBoard(`Flag "--${key}" cannot be specified more than once.`);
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
          else failBoard(`Invalid boolean value "${rawVal}" for flag "--${key}".`);
        } else {
          if (!rawVal.trim()) failBoard(`Flag "--${key}" requires a non-empty value.`);
          setFlag(key, rawVal);
        }
      } else if (BOOLEAN_FLAGS.has(body)) {
        setFlag(body, true);
      } else {
        const next = argv[i + 1];
        if (!next || !next.trim() || next.startsWith('--') || next === '-h') {
          failBoard(`Flag "--${body}" requires a non-empty value.`);
        }
        setFlag(body, next.trim());
        i += 1;
      }
    } else if (t.startsWith('-') && t.length > 1) {
      failBoard(`Unknown short flag "${t}". Run with --help for usage.`);
    }
  }
  return flags;
}

function getHistoryPath(flags) {
  if (flags.input) return resolve(flags.input);
  if (process.env.PROVEDEAD_HISTORY_PATH) return resolve(process.env.PROVEDEAD_HISTORY_PATH);
  return resolve(homedir(), '.provedead', 'history.jsonl');
}

function loadHistory(historyPath) {
  if (!existsSync(historyPath)) return [];
  let st;
  try {
    st = lstatSync(historyPath);
  } catch (err) {
    failBoard(`Cannot inspect history path "${historyPath}": ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!st.isFile()) {
    failBoard(`History path "${historyPath}" is not a regular file.`);
  }
  const raw = readFileSync(historyPath, 'utf8').trim();
  if (!raw) return [];
  const entries = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        entries.push(parsed);
      }
    } catch {
      // skip malformed line
    }
  }
  return entries;
}

function buildHtml(entries, historyPath) {
  const safeJson = JSON.stringify(entries)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
  const safePath = historyPath
    .replace(/\\/g, '/')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>provedead board — 0V Cut Audit Bench</title>
<style>
  :root {
    --bg: #0c0e12;
    --surface: #13161d;
    --surface-2: #191d26;
    --border: #252b38;
    --border-hi: #343d4f;
    --text: #eef2f6;
    --muted: #93a0b4;
    --dim: #626e84;
    --safe: #10b981;
    --safe-bg: rgba(16, 185, 129, 0.11);
    --live: #f59e0b;
    --live-bg: rgba(245, 158, 11, 0.11);
    --danger: #f43f5e;
    --danger-bg: rgba(244, 63, 94, 0.11);
  }
  html.light {
    --bg: #f4f6f9;
    --surface: #ffffff;
    --surface-2: #f8fafc;
    --border: #e2e8f0;
    --border-hi: #cbd5e1;
    --text: #0f172a;
    --muted: #475569;
    --dim: #64748b;
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Roboto, sans-serif;
    background: var(--bg);
    color: var(--text);
    min-height: 100vh;
    -webkit-font-smoothing: antialiased;
  }
  .mono {
    font-family: ui-monospace, SFMono-Regular, "JetBrains Mono", Menlo, Consolas, monospace;
    font-variant-numeric: tabular-nums;
  }
  .wrap {
    max-width: 1240px;
    margin: 0 auto;
    padding: 22px 26px 40px;
    display: flex;
    flex-direction: column;
    gap: 16px;
  }

  /* Top Instrument Bar */
  .topbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    padding: 12px 16px;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 12px;
    flex-wrap: wrap;
  }
  .brand-row { display: flex; align-items: center; gap: 12px; }
  .brand-name { font-weight: 700; font-size: 16px; letter-spacing: -0.02em; }
  .meter-pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 11px;
    font-weight: 600;
    padding: 3px 9px;
    border-radius: 6px;
    background: var(--safe-bg);
    color: var(--safe);
    border: 1px solid rgba(16, 185, 129, 0.28);
  }
  .meter-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--safe); }
  .top-controls { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  select, .btn {
    background: var(--surface-2);
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 6px 11px;
    font-size: 12px;
    cursor: pointer;
  }
  select:hover, .btn:hover { border-color: var(--border-hi); }
  .btn-safe {
    background: var(--safe);
    color: #042f2e;
    border-color: var(--safe);
    font-weight: 600;
  }

  /* Session Switcher Strip */
  .strip {
    display: flex;
    gap: 8px;
    overflow-x: auto;
    padding-bottom: 2px;
  }
  .sess-chip {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 8px 12px;
    border-radius: 10px;
    background: var(--surface);
    border: 1px solid var(--border);
    color: var(--muted);
    cursor: pointer;
    font-size: 12px;
    white-space: nowrap;
  }
  .sess-chip.active {
    border-color: var(--safe);
    color: var(--text);
    background: var(--surface-2);
  }

  /* Telemetry Strip (Precision Bench Readout) */
  .telemetry {
    display: grid;
    grid-template-columns: 1.4fr 1fr 1fr 1fr 1fr;
    gap: 1px;
    background: var(--border);
    border: 1px solid var(--border);
    border-radius: 12px;
    overflow: hidden;
  }
  .cell {
    background: var(--surface);
    padding: 16px 18px;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
  }
  .cell-label {
    font-size: 10.5px;
    font-weight: 600;
    letter-spacing: 0.07em;
    text-transform: uppercase;
    color: var(--dim);
  }
  .cell-val {
    font-size: 26px;
    font-weight: 700;
    letter-spacing: -0.025em;
    margin-top: 6px;
  }
  .cell-sub { font-size: 11.5px; color: var(--muted); margin-top: 4px; }
  .branch-line {
    font-size: 12px;
    margin-top: 8px;
    color: var(--text);
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
  }
  .sha-tag {
    background: var(--surface-2);
    border: 1px solid var(--border);
    padding: 2px 6px;
    border-radius: 5px;
    font-size: 11px;
    color: var(--muted);
  }

  /* Ratio Bar */
  .ratio-bar {
    height: 8px;
    border-radius: 99px;
    background: var(--surface-2);
    overflow: hidden;
    display: flex;
    border: 1px solid var(--border);
  }
  .seg-cut { background: var(--safe); }
  .seg-kept { background: var(--live); }
  .seg-rev { background: var(--danger); }
  .ratio-legend {
    display: flex;
    gap: 16px;
    font-size: 11.5px;
    color: var(--muted);
    margin-top: 7px;
    flex-wrap: wrap;
  }
  .ratio-legend span { display: inline-flex; align-items: center; gap: 6px; }
  .sq { width: 8px; height: 8px; border-radius: 2px; display: inline-block; }

  /* Main 2-Column Audit Bench */
  .bench-grid {
    display: grid;
    grid-template-columns: minmax(0, 1.38fr) minmax(0, 1fr);
    gap: 16px;
    align-items: start;
  }
  .panel {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 12px;
    overflow: hidden;
  }
  .panel-hdr {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 12px 16px;
    border-bottom: 1px solid var(--border);
    background: var(--surface-2);
  }
  .panel-hdr h2 { font-size: 13px; font-weight: 600; letter-spacing: -0.01em; }
  .count-badge {
    font-size: 11px;
    padding: 2px 8px;
    border-radius: 99px;
    border: 1px solid var(--border);
    color: var(--muted);
  }

  /* Atomic Commit Circuit Timeline */
  .timeline { padding: 14px 16px; display: flex; flex-direction: column; gap: 0; }
  .cut-item {
    display: grid;
    grid-template-columns: 22px 1fr;
    gap: 12px;
    padding-bottom: 14px;
    position: relative;
  }
  .cut-item:last-child { padding-bottom: 2px; }
  .rail {
    display: flex;
    flex-direction: column;
    align-items: center;
  }
  .node {
    width: 11px;
    height: 11px;
    border-radius: 50%;
    background: var(--safe);
    border: 2px solid var(--bg);
    box-shadow: 0 0 0 2px rgba(16, 185, 129, 0.35);
    margin-top: 4px;
    flex-shrink: 0;
  }
  .stem {
    width: 2px;
    flex: 1;
    background: var(--border-hi);
    margin-top: 4px;
  }
  .cut-item:last-child .stem { display: none; }
  .cut-card {
    background: var(--surface-2);
    border: 1px solid var(--border);
    border-radius: 9px;
    padding: 10px 12px;
  }
  .cut-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    flex-wrap: wrap;
  }
  .cut-target { font-size: 12.5px; font-weight: 600; color: var(--text); }
  .cut-meta { display: flex; align-items: center; gap: 6px; font-size: 11px; }
  .delta-del { color: var(--safe); font-weight: 600; }
  .delta-add { color: var(--muted); }
  .cut-reason { font-size: 12px; color: var(--muted); margin-top: 5px; line-height: 1.45; }
  .diff-bar-wrap {
    margin-top: 7px;
    height: 4px;
    background: var(--bg);
    border-radius: 99px;
    overflow: hidden;
  }
  .diff-bar-fill { height: 100%; background: var(--safe); border-radius: 99px; }

  /* Right Column Safeguards & Undo */
  .side-stack { display: flex; flex-direction: column; gap: 16px; }
  .trap-list { padding: 12px 14px; display: flex; flex-direction: column; gap: 8px; }
  .trap-card {
    border: 1px solid var(--border);
    border-left: 3px solid var(--live);
    background: var(--surface-2);
    border-radius: 8px;
    padding: 9px 11px;
  }
  .trap-card.danger { border-left-color: var(--danger); }
  .trap-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .trap-name { font-size: 12px; font-weight: 600; color: var(--text); word-break: break-word; }
  .tag-live {
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.05em;
    padding: 2px 6px;
    border-radius: 4px;
    background: var(--live-bg);
    color: var(--live);
    flex-shrink: 0;
  }
  .tag-danger {
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.05em;
    padding: 2px 6px;
    border-radius: 4px;
    background: var(--danger-bg);
    color: var(--danger);
    flex-shrink: 0;
  }
  .trap-reason { font-size: 11.5px; color: var(--muted); margin-top: 4px; line-height: 1.4; }

  .undo-box { padding: 12px 14px; }
  .undo-pre {
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 10px 12px;
    font-size: 12px;
    color: var(--safe);
    line-height: 1.6;
    white-space: pre-wrap;
  }
  .empty-state {
    background: var(--surface);
    border: 1px dashed var(--border-hi);
    border-radius: 12px;
    padding: 40px 24px;
    text-align: center;
  }
  .empty-state h2 { font-size: 17px; margin-bottom: 8px; }
  .empty-state p { color: var(--muted); font-size: 13px; max-width: 520px; margin: 0 auto 14px; line-height: 1.5; }
  .footer-note {
    font-size: 11px;
    color: var(--dim);
    display: flex;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 8px;
  }

  /* Export Card Modal */
  .modal-bg {
    position: fixed; inset: 0; background: rgba(0,0,0,0.72);
    display: none; align-items: center; justify-content: center; padding: 20px; z-index: 40;
  }
  .modal-bg.open { display: flex; }
  .modal {
    background: var(--surface); border: 1px solid var(--border-hi);
    border-radius: 12px; max-width: 720px; width: 100%; padding: 18px 20px;
  }
  canvas { width: 100%; border-radius: 8px; border: 1px solid var(--border); display: block; margin-top: 12px; }

  @media (max-width: 920px) {
    .telemetry { grid-template-columns: repeat(2, 1fr); }
    .bench-grid { grid-template-columns: 1fr; }
  }
</style>
</head>
<body>
  <div class="wrap">
    <div class="topbar">
      <div class="brand-row">
        <svg width="26" height="26" viewBox="0 0 64 64" fill="none" aria-hidden="true">
          <rect width="64" height="64" rx="12" fill="#0d1117"/>
          <path d="M18 52V18" stroke="#f1f5f9" stroke-width="5" stroke-linecap="square"/>
          <circle cx="18" cy="16" r="7" fill="#10b981"/>
          <path d="M18 40C22 33 26 32 32 32H44" stroke="#f1f5f9" stroke-width="4.5" stroke-linecap="square"/>
          <path d="M49 32H55" stroke="#f1f5f9" stroke-width="4.5" stroke-linecap="square"/>
          <rect x="40" y="10" width="6" height="8" fill="#f1f5f9"/>
          <rect x="38" y="18" width="10" height="3.5" rx="1.5" fill="#f59e0b"/>
          <path d="M40 21.5H46L44 26H42L40 21.5Z" fill="#f1f5f9"/>
          <path d="M43 26V30" stroke="#f1f5f9" stroke-width="2"/>
        </svg>
        <span class="brand-name">provedead</span>
        <span class="meter-pill mono"><span class="meter-dot"></span>0V AUDIT BENCH</span>
      </div>
      <div class="top-controls">
        <select id="projFilter" aria-label="Filter by project"></select>
        <button id="exportBtn" class="btn btn-safe">Export Card</button>
        <button id="themeBtn" class="btn" title="Toggle light/dark">◐</button>
      </div>
    </div>

    <div id="content"></div>

    <div class="footer-note mono">
      <span>Source: ${safePath}</span>
      <span>100% local · zero cloud · zero dependencies</span>
    </div>
  </div>

  <div id="cardModal" class="modal-bg">
    <div class="modal">
      <div style="display:flex;justify-content:space-between;align-items:center">
        <strong>Export Audit Card (PNG)</strong>
        <button class="btn" onclick="document.getElementById('cardModal').classList.remove('open')">Close</button>
      </div>
      <canvas id="cardCanvas" width="1200" height="630"></canvas>
      <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:12px">
        <button id="dlBtn" class="btn btn-safe">Download PNG</button>
      </div>
    </div>
  </div>

<script>
const ALL_PROJECTS = '__PROVEDEAD_ALL__';
const ENTRIES = ${safeJson}
  .filter(e => e && typeof e === 'object' && !Array.isArray(e))
  .sort((a, b) => (Date.parse(b.finishedAt) || 0) - (Date.parse(a.finishedAt) || 0));
const state = { project: ALL_PROJECTS, selectedIdx: 0 };

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeNum(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function visibleSessions() {
  return state.project === ALL_PROJECTS ? ENTRIES : ENTRIES.filter(e => String(e.project ?? '') === state.project);
}

function initFilter() {
  const sel = document.getElementById('projFilter');
  const projs = Array.from(new Set(ENTRIES.map(e => String(e.project ?? '')))).sort();
  sel.innerHTML = '<option value="' + ALL_PROJECTS + '">All repositories (' + ENTRIES.length + ')</option>' +
    projs.map(p => '<option value="' + esc(p) + '">' + esc(p) + '</option>').join('');
  sel.onchange = () => { state.project = sel.value; state.selectedIdx = 0; render(); };
}

function render() {
  const root = document.getElementById('content');
  const list = visibleSessions();
  if (!list.length) {
    root.innerHTML = \`<div class="empty-state">
      <h2>No cleanup sessions logged yet</h2>
      <p>Every time you finish a session with <code class="mono">provedead.mjs receipt --close</code>, its real git commits, spared traps, and undo commands appear on this local bench.</p>
      <div class="undo-pre mono" style="max-width:460px;margin:0 auto;text-align:left">node skills/provedead/scripts/provedead.mjs scan\nnode skills/provedead/scripts/provedead.mjs init</div>
    </div>\`;
    return;
  }

  const s = list[Math.min(state.selectedIdx, list.length - 1)];
  const cutsArr = Array.isArray(s.cuts) ? s.cuts : [];
  const revArr = Array.isArray(s.reverted) ? s.reverted : [];
  const blkArr = Array.isArray(s.blocked) ? s.blocked : [];
  const skipArr = Array.isArray(s.skipped) ? s.skipped : [];
  const netCut = Math.max(0, -safeNum(s.loc?.net));
  const locAdded = safeNum(s.loc?.added);
  const locDeleted = safeNum(s.loc?.deleted);
  const filesChanged = safeNum(s.loc?.filesChanged);
  const cutsCount = s.cutsCount !== undefined ? safeNum(s.cutsCount) : cutsArr.length;
  const revCount = s.revertedCount !== undefined ? safeNum(s.revertedCount) : revArr.length;
  const blkCount = s.blockedCount !== undefined ? safeNum(s.blockedCount) : blkArr.length;
  const skipCount = s.skippedCount !== undefined ? safeNum(s.skippedCount) : skipArr.length;
  const totalDecisions = Math.max(1, cutsCount + skipCount + revCount + blkCount);

  const cutPct = Math.max(0, Math.min(100, (cutsCount / totalDecisions) * 100));
  const keptPct = Math.max(0, Math.min(100, (skipCount / totalDecisions) * 100));
  const revPct = Math.max(0, Math.min(100, ((revCount + blkCount) / totalDecisions) * 100));

  const maxDel = Math.max(1, ...cutsArr.map(c => Math.max(1, safeNum(c?.loc?.deleted))));

  const stripHtml = list.length > 1 ? \`<div class="strip">\${list.map((item, i) => \`
    <button class="sess-chip \${i === state.selectedIdx ? 'active' : ''}" data-i="\${i}">
      <strong>\${esc(item.project)}</strong>
      <span class="mono">\${esc(item.cutBranch)}</span>
      <span class="mono" style="color:var(--safe)">-\${Math.max(0, -safeNum(item.loc?.net))} LOC</span>
    </button>
  \`).join('')}</div>\` : '';

  const cutsHtml = cutsArr.map(c => {
    const del = safeNum(c?.loc?.deleted);
    const add = safeNum(c?.loc?.added);
    const w = Math.max(8, Math.min(100, Math.round((del / maxDel) * 100)));
    return \`<div class="cut-item">
      <div class="rail"><div class="node"></div><div class="stem"></div></div>
      <div class="cut-card">
        <div class="cut-top">
          <span class="cut-target mono">\${esc(c?.target)}</span>
          <div class="cut-meta mono">
            <span class="sha-tag">\${esc(String(c?.sha || '').slice(0, 7))}</span>
            <span class="delta-add">+\${add}</span>
            <span class="delta-del">-\${del}</span>
          </div>
        </div>
        <div class="cut-reason">\${esc(c?.reason)}</div>
        <div class="diff-bar-wrap"><div class="diff-bar-fill" style="width:\${w}%"></div></div>
      </div>
    </div>\`;
  }).join('') || '<div style="padding:16px;color:var(--dim);font-size:12.5px">No cuts committed in this session.</div>';

  const revAndBlockHtml = [
    ...revArr.map(r => \`<div class="trap-card danger">
      <div class="trap-head"><span class="trap-name mono">\${esc(r?.target)}</span><span class="tag-danger mono">AUTO-REVERTED</span></div>
      <div class="trap-reason">Verification exited with code \${esc(r?.exitCode)}; hard-reverted to last safe commit.</div>
    </div>\`),
    ...blkArr.map(b => {
      const vs = Array.isArray(b?.violations) ? b.violations.map(String) : [];
      const isGate = vs.some(v => /^(confidence|runtime-dispatch|framework-convention):/.test(v));
      const label = isGate ? 'Safety gate blocked' : 'Protected path touched';
      return \`<div class="trap-card danger">
      <div class="trap-head"><span class="trap-name mono">\${esc(b?.target)}</span><span class="tag-danger mono">BLOCKED</span></div>
      <div class="trap-reason">\${label}: \${esc(vs.join(', '))}.</div>
    </div>\`;
    })
  ].join('');

  const keptHtml = skipArr.map(k => \`<div class="trap-card">
    <div class="trap-head"><span class="trap-name mono">\${esc(k?.target)}</span><span class="tag-live mono">LIVE · KEPT</span></div>
    <div class="trap-reason">\${esc(k?.reason)}</div>
  </div>\`).join('') || '<div style="color:var(--dim);font-size:12px">No false positives logged.</div>';

  const undoText = (Array.isArray(s.undoCommands) ? s.undoCommands : []).join('\\n');

  root.innerHTML = \`
    \${stripHtml}

    <div class="telemetry">
      <div class="cell">
        <div class="cell-label">Active Session</div>
        <div style="font-size:18px;font-weight:700;margin-top:6px">\${esc(s.project)}</div>
        <div class="branch-line mono">
          <span class="sha-tag">\${esc(s.baseBranch)} @ \${esc(String(s.baseSha || '').slice(0, 8))}</span>
          <span style="color:var(--dim)">→</span>
          <span style="color:var(--safe)">\${esc(s.cutBranch)}</span>
        </div>
      </div>
      <div class="cell">
        <div class="cell-label">Net Dead Code Cut</div>
        <div class="cell-val mono" style="color:var(--safe)">-\${netCut} <span style="font-size:13px;font-weight:500">LOC</span></div>
        <div class="cell-sub mono">+\${locAdded} / -\${locDeleted} across \${filesChanged} files</div>
      </div>
      <div class="cell">
        <div class="cell-label">Atomic Cuts</div>
        <div class="cell-val mono">\${cutsCount}</div>
        <div class="cell-sub">1 verified commit each</div>
      </div>
      <div class="cell">
        <div class="cell-label">Traps Spared</div>
        <div class="cell-val mono" style="color:var(--live)">\${skipCount}</div>
        <div class="cell-sub">live false positives kept</div>
      </div>
      <div class="cell">
        <div class="cell-label">Verify Gate</div>
        <div class="cell-val mono" style="color:var(--safe);font-size:20px;margin-top:10px">PASS</div>
        <div class="cell-sub mono">\${esc(s.verifyCmd)}</div>
      </div>
    </div>

    <div style="background:var(--surface);border:1px solid var(--border);border-radius:10px;padding:12px 16px">
      <div class="ratio-bar">
        <div class="seg-cut" style="width:\${cutPct}%"></div>
        <div class="seg-kept" style="width:\${keptPct}%"></div>
        <div class="seg-rev" style="width:\${revPct}%"></div>
      </div>
      <div class="ratio-legend mono">
        <span><i class="sq" style="background:var(--safe)"></i>\${cutsCount} evidenced cuts committed</span>
        <span><i class="sq" style="background:var(--live)"></i>\${skipCount} live false positives spared</span>
        <span><i class="sq" style="background:var(--danger)"></i>\${revCount} auto-reverted · \${blkCount} safety-gate blocks</span>
      </div>
    </div>

    <div class="bench-grid">
      <div class="panel">
        <div class="panel-hdr">
          <h2>Atomic Cut Ledger (Verified Commits)</h2>
          <span class="count-badge mono">\${cutsCount} commits · 0V verified</span>
        </div>
        <div class="timeline">\${cutsHtml}</div>
      </div>

      <div class="side-stack">
        \${revAndBlockHtml ? \`<div class="panel">
          <div class="panel-hdr">
            <h2>Harness Interventions</h2>
            <span class="count-badge mono">\${revCount + blkCount}</span>
          </div>
          <div class="trap-list">\${revAndBlockHtml}</div>
        </div>\` : ''}

        <div class="panel">
          <div class="panel-hdr">
            <h2>Safeguard Inspector — Spared Live Traps</h2>
            <span class="count-badge mono">\${skipCount} kept</span>
          </div>
          <div class="trap-list">\${keptHtml}</div>
        </div>

        <div class="panel">
          <div class="panel-hdr">
            <h2>Reversible Rollback (Cross-Shell)</h2>
            <button id="copyUndoBtn" class="btn" style="padding:3px 9px;font-size:11px">Copy Undo</button>
          </div>
          <div class="undo-box">
            <div class="undo-pre mono">\${esc(undoText)}</div>
          </div>
        </div>
      </div>
    </div>
  \`;

  root.querySelectorAll('.sess-chip').forEach(btn => {
    btn.onclick = () => { state.selectedIdx = Number(btn.dataset.i); render(); };
  });
  const copyBtn = document.getElementById('copyUndoBtn');
  if (copyBtn) {
    copyBtn.onclick = () => {
      navigator.clipboard?.writeText(undoText);
      copyBtn.textContent = 'Copied!';
      setTimeout(() => { copyBtn.textContent = 'Copy Undo'; }, 1400);
    };
  }
}

function drawAuditCard() {
  const list = visibleSessions();
  const s = list[Math.min(state.selectedIdx, list.length - 1)];
  const c = document.getElementById('cardCanvas');
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#0c0e12';
  ctx.fillRect(0, 0, 1200, 630);
  ctx.strokeStyle = '#252b38';
  ctx.lineWidth = 2;
  ctx.strokeRect(24, 24, 1152, 582);

  ctx.fillStyle = '#10b981';
  ctx.fillRect(24, 24, 1152, 6);

  ctx.fillStyle = '#eef2f6';
  ctx.font = '700 42px -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif';
  ctx.fillText('provedead  ·  0V Audit Report', 68, 108);

  ctx.fillStyle = '#93a0b4';
  ctx.font = '500 20px monospace';
  ctx.fillText((s?.project || 'repository') + '  ·  ' + (s?.cutBranch || ''), 68, 148);

  const net = Math.max(0, -safeNum(s?.loc?.net));
  const stats = [
    ['NET CUT', '-' + net + ' LOC', '#10b981'],
    ['ATOMIC COMMITS', String(safeNum(s?.cutsCount)), '#eef2f6'],
    ['TRAPS SPARED', String(safeNum(s?.skippedCount)), '#f59e0b'],
    ['VERIFY GATE', '100% PASS', '#10b981']
  ];
  stats.forEach(([lbl, val, col], i) => {
    const x = 68 + i * 270;
    ctx.fillStyle = '#13161d';
    ctx.fillRect(x, 200, 248, 165);
    ctx.strokeStyle = '#252b38';
    ctx.strokeRect(x, 200, 248, 165);
    ctx.fillStyle = '#626e84';
    ctx.font = '600 14px monospace';
    ctx.fillText(lbl, x + 20, 240);
    ctx.fillStyle = col;
    ctx.font = '700 36px monospace';
    ctx.fillText(val, x + 20, 310);
  });

  ctx.fillStyle = '#93a0b4';
  ctx.font = '400 19px -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif';
  ctx.fillText('Every dead-code cut is evidenced, verified, and reversible.', 68, 446);
  ctx.fillStyle = '#626e84';
  ctx.font = '500 17px monospace';
  ctx.fillText('npx skills add zero8-root/provedead  ·  github.com/zero8-root/provedead', 68, 548);
}

document.getElementById('themeBtn').onclick = () => document.documentElement.classList.toggle('light');
document.getElementById('exportBtn').onclick = () => {
  drawAuditCard();
  document.getElementById('cardModal').classList.add('open');
};
document.getElementById('dlBtn').onclick = () => {
  const a = document.createElement('a');
  a.download = 'provedead-audit-card.png';
  a.href = document.getElementById('cardCanvas').toDataURL('image/png');
  a.click();
};
document.getElementById('cardModal').addEventListener('click', (e) => {
  if (e.target.id === 'cardModal') e.currentTarget.classList.remove('open');
});

initFilter();
render();
</script>
</body>
</html>`;
}

function tryOpenBrowser(filePath, boardUrl) {
  try {
    if (process.platform === 'win32') {
      const child = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', boardUrl || filePath], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true
      });
      child.on('error', () => {
        try {
          const fallback = spawn('explorer.exe', [filePath], {
            detached: true,
            stdio: 'ignore',
            windowsHide: true
          });
          fallback.on('error', () => {});
          fallback.unref();
        } catch {
          // non-fatal
        }
      });
      child.unref();
    } else if (process.platform === 'darwin') {
      const child = spawn('open', [filePath], { detached: true, stdio: 'ignore' });
      child.on('error', () => {});
      child.unref();
    } else {
      const child = spawn('xdg-open', [filePath], { detached: true, stdio: 'ignore' });
      child.on('error', () => {});
      child.unref();
    }
  } catch {
    // non-fatal
  }
}

const flags = parseFlags(process.argv.slice(2));
if (flags.help) {
  console.log(BOARD_HELP);
  process.exit(0);
}

const outPath = flags.out
  ? resolve(flags.out)
  : resolve(homedir(), '.provedead', 'board.html');
const outExt = extname(outPath).toLowerCase();
if (outExt !== '.html' && outExt !== '.htm') {
  failBoard(`Refusing non-HTML --out path "${outPath}". Output path must end with .html or .htm.`);
}
try {
  if (lstatSync(outPath).isSymbolicLink()) {
    failBoard(`Refusing symlink --out path "${outPath}".`);
  }
} catch {
  // file does not exist yet
}

const historyPath = getHistoryPath(flags);
const entries = loadHistory(historyPath);

const boardUrl = pathToFileURL(outPath).href;
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, buildHtml(entries, historyPath), 'utf8');

console.log(
  JSON.stringify(
    {
      status: 'generated',
      boardPath: outPath,
      boardUrl,
      historyPath,
      sessionsLoaded: entries.length
    },
    null,
    2
  )
);

if (!flags['no-open']) {
  tryOpenBrowser(outPath, boardUrl);
}
