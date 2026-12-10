#!/usr/bin/env node
/**
 * provedead board — Zero-dependency local HTML dashboard generator.
 * Reads ~/.provedead/history.jsonl (or PROVEDEAD_HISTORY_PATH) and writes a
 * self-contained dark-mode board with stacked area charts, hex heatmap,
 * searchable sessions, and a PNG Share Card generator.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { spawn } from 'node:child_process';

function parseFlags(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (t.startsWith('--')) {
      const k = t.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) flags[k] = true;
      else {
        flags[k] = next;
        i += 1;
      }
    }
  }
  return flags;
}

function getHistoryPath() {
  if (process.env.PROVEDEAD_HISTORY_PATH) return resolve(process.env.PROVEDEAD_HISTORY_PATH);
  return resolve(homedir(), '.provedead', 'history.jsonl');
}

function loadHistory(historyPath) {
  if (!existsSync(historyPath)) return [];
  const raw = readFileSync(historyPath, 'utf8').trim();
  if (!raw) return [];
  const entries = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      entries.push(JSON.parse(line));
    } catch {
      // skip malformed line
    }
  }
  return entries;
}

function makeDemoEntries() {
  const now = Date.now();
  const day = 86_400_000;
  const projects = [
    { name: 'storefront-web', verify: 'npm run verify' },
    { name: 'billing-api', verify: 'npm run build && npm test' },
    { name: 'docs-site', verify: 'npm test' },
    { name: 'worker-svc', verify: 'go test ./...' },
    { name: 'acme-svc', verify: 'npm run verify' }
  ];
  const samples = [
    [0, 1, 7, 142, 0, 0, 4, 'Pruned legacy checkout helpers & orphan modal'],
    [1, 2, 5, 218, 1, 0, 5, 'Removed dead invoice serializers; reverted dynamic webhook handler'],
    [2, 3, 4, 96, 0, 0, 2, 'Stripped unused MDX components & dead sidebar hooks'],
    [0, 5, 6, 310, 0, 1, 3, 'Deleted unused A/B experiment branch; blocked test config edit'],
    [3, 6, 3, 184, 0, 0, 2, 'Pruned unreachable Go queue worker adapters'],
    [4, 7, 7, 35, 0, 0, 6, 'Removed dead cycle, unused export, unreachable VAT branch'],
    [1, 9, 8, 412, 1, 0, 7, 'Cleaned v1 Stripe adapter; auto-reverted legacy refund hook'],
    [0, 11, 5, 165, 0, 0, 3, 'Removed unused cart formatting utils & dead exports'],
    [2, 14, 3, 88, 0, 0, 1, 'Cleaned unused Algolia index helpers'],
    [3, 16, 4, 240, 0, 0, 4, 'Pruned deprecated protobuf bridge helpers'],
    [1, 19, 6, 295, 0, 0, 5, 'Removed orphaned tax calculator module & mutual cycle'],
    [0, 22, 9, 520, 1, 0, 6, 'Major post-vibe cleanup across storefront/components'],
    [4, 25, 4, 112, 0, 0, 3, 'Cleaned dead CLI subcommand & unused locals'],
    [2, 28, 3, 74, 0, 0, 2, 'Removed stale search fallback helper']
  ];

  return samples.map(([pIdx, daysAgo, cuts, deleted, rev, blk, skip, summary], idx) => {
    const ts = new Date(now - daysAgo * day - idx * 3_600_000);
    const p = projects[pIdx];
    const stamp = ts.toISOString().replace(/[-:T]/g, '').slice(0, 14);
    const branch = `provedead/cut-${stamp}`;
    const baseSha = (0x49544400 + idx * 1337).toString(16).padStart(8, 'a');
    const headSha = (0x803d8100 + idx * 7919).toString(16).padStart(8, 'f');
    return {
      version: '0.2.0',
      demo: true,
      finishedAt: ts.toISOString(),
      startedAt: new Date(ts.getTime() - 42_000).toISOString(),
      project: p.name,
      repoRoot: `~/code/${p.name}`,
      baseBranch: 'main',
      cutBranch: branch,
      baseSha,
      headSha,
      verifyCmd: p.verify,
      loc: { added: Math.max(0, Math.floor(cuts / 2)), deleted, net: Math.max(0, Math.floor(cuts / 2)) - deleted, filesChanged: cuts + 1 },
      cutsCount: cuts,
      revertedCount: rev,
      blockedCount: blk,
      skippedCount: skip,
      cuts: [
        { sha: headSha, target: summary, reason: 'Evidenced unreachable; verified clean pass', loc: { added: 0, deleted, net: -deleted } }
      ],
      reverted: rev ? [{ target: 'dynamic-handler.ts', exitCode: 1 }] : [],
      blocked: blk ? [{ target: 'tests/checkout.test.ts', violations: ['tests/checkout.test.ts'] }] : [],
      skipped: [{ target: `${skip} runtime false positive(s)`, reason: 'Dynamic import / public export / arity guard' }],
      undoCommands: ['git checkout main', `git branch -D ${branch}`]
    };
  });
}

function buildHtml(entries, isDemo, historyPath) {
  const safeJson = JSON.stringify(entries).replace(/</g, '\\u003c');
  const safePath = historyPath.replace(/\\/g, '/').replace(/</g, '&lt;');

  return `<!DOCTYPE html>
<html lang="en" class="dark">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>provedead board — Local Cleanup Dashboard</title>
<style>
  :root {
    --bg: #08090c;
    --sidebar: #0b0c10;
    --card: #111319;
    --card-hover: #161922;
    --border: rgba(255, 255, 255, 0.08);
    --border-strong: rgba(255, 255, 255, 0.14);
    --text: #f1f5f9;
    --muted: #8b95a7;
    --dim: #5c6577;
    --green: #34d399;
    --blue: #60a5fa;
    --amber: #fbbf24;
    --purple: #c084fc;
    --pink: #f472b6;
    --teal: #2dd4bf;
  }
  html.light {
    --bg: #f8fafc;
    --sidebar: #ffffff;
    --card: #ffffff;
    --card-hover: #f1f5f9;
    --border: rgba(15, 23, 42, 0.09);
    --border-strong: rgba(15, 23, 42, 0.18);
    --text: #0f172a;
    --muted: #475569;
    --dim: #94a3b8;
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Roboto, sans-serif;
    background: var(--bg);
    color: var(--text);
    min-height: 100vh;
    display: flex;
    font-feature-settings: "cv02", "cv03", "cv04", "cv11";
    -webkit-font-smoothing: antialiased;
  }
  .mono { font-family: ui-monospace, SFMono-Regular, "JetBrains Mono", Menlo, Consolas, monospace; font-variant-numeric: tabular-nums; }

  /* Sidebar */
  aside {
    width: 236px;
    flex-shrink: 0;
    background: var(--sidebar);
    border-right: 1px solid var(--border);
    display: flex;
    flex-direction: column;
    padding: 20px 14px;
    justify-content: space-between;
  }
  .brand {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 4px 8px 20px;
    font-weight: 700;
    font-size: 16px;
    letter-spacing: -0.02em;
  }
  .section-label {
    font-size: 10px;
    font-weight: 600;
    letter-spacing: 0.08em;
    color: var(--dim);
    padding: 8px 10px 6px;
    text-transform: uppercase;
  }
  .proj-list { display: flex; flex-direction: column; gap: 2px; }
  .proj-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 8px 10px;
    border-radius: 8px;
    cursor: pointer;
    font-size: 13px;
    color: var(--muted);
    border: 1px solid transparent;
    background: transparent;
    width: 100%;
    text-align: left;
    transition: all 0.14s ease;
  }
  .proj-item:hover { background: var(--card-hover); color: var(--text); }
  .proj-item.active { background: var(--card); color: var(--text); border-color: var(--border-strong); font-weight: 500; }
  .proj-left { display: flex; align-items: center; gap: 8px; overflow: hidden; }
  .dot { width: 7px; height: 7px; border-radius: 50%; flex-shrink: 0; }
  .proj-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .proj-count { font-size: 11px; color: var(--dim); }
  .sidebar-footer {
    border-top: 1px solid var(--border);
    padding-top: 14px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: 11px;
    color: var(--dim);
  }
  .theme-btn {
    background: var(--card);
    border: 1px solid var(--border);
    color: var(--muted);
    border-radius: 7px;
    padding: 5px 8px;
    cursor: pointer;
    font-size: 12px;
  }
  .theme-btn:hover { color: var(--text); border-color: var(--border-strong); }

  /* Main */
  main {
    flex: 1;
    padding: 24px 32px 40px;
    max-width: 1320px;
    width: 100%;
    margin: 0 auto;
    display: flex;
    flex-direction: column;
    gap: 18px;
  }
  header {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 16px;
    flex-wrap: wrap;
  }
  .crumb { font-size: 12px; color: var(--dim); margin-bottom: 4px; }
  h1 { font-size: 24px; font-weight: 700; letter-spacing: -0.025em; display: flex; align-items: center; gap: 10px; }
  .demo-pill {
    font-size: 10px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    padding: 3px 8px;
    border-radius: 99px;
    background: rgba(251, 191, 36, 0.14);
    color: var(--amber);
    border: 1px solid rgba(251, 191, 36, 0.3);
  }
  .sub { font-size: 12.5px; color: var(--muted); margin-top: 4px; }
  .header-actions { display: flex; align-items: center; gap: 8px; }
  .seg {
    display: inline-flex;
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 2px;
  }
  .seg button {
    background: transparent;
    border: none;
    color: var(--muted);
    font-size: 12px;
    padding: 5px 10px;
    border-radius: 6px;
    cursor: pointer;
    font-weight: 500;
  }
  .seg button.active { background: rgba(255,255,255,0.09); color: var(--text); }
  html.light .seg button.active { background: rgba(15,23,42,0.08); }
  .share-btn {
    background: var(--card);
    border: 1px solid var(--border-strong);
    color: var(--text);
    font-size: 12px;
    font-weight: 500;
    padding: 7px 13px;
    border-radius: 8px;
    cursor: pointer;
  }
  .share-btn:hover { background: var(--card-hover); }

  /* KPI Grid */
  .kpi-grid {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 14px;
  }
  .kpi-card {
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 14px;
    padding: 16px 18px 0;
    overflow: hidden;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    min-height: 132px;
  }
  .kpi-head { display: flex; align-items: center; gap: 7px; font-size: 12px; color: var(--muted); }
  .kpi-val { font-size: 28px; font-weight: 700; letter-spacing: -0.03em; margin-top: 6px; }
  .kpi-sub { font-size: 11px; color: var(--dim); margin-top: 2px; }
  .spark { width: calc(100% + 36px); margin-left: -18px; height: 42px; display: block; margin-top: 8px; }

  /* Chart Card */
  .panel {
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 14px;
    padding: 18px 20px;
  }
  .panel-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 14px;
    flex-wrap: wrap;
  }
  .panel-title { font-size: 12.5px; color: var(--muted); }
  .panel-big { font-size: 24px; font-weight: 700; letter-spacing: -0.025em; margin-top: 2px; }
  .chart-wrap { position: relative; width: 100%; height: 220px; }
  .chart-svg { width: 100%; height: 100%; display: block; }
  .legend { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
  .legend-pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 11.5px;
    padding: 4px 10px;
    border-radius: 99px;
    background: rgba(255,255,255,0.03);
    border: 1px solid var(--border);
    color: var(--muted);
    cursor: pointer;
  }
  .legend-pill.dimmed { opacity: 0.35; }

  /* Bottom Grid */
  .bottom-grid {
    display: grid;
    grid-template-columns: minmax(0, 1.55fr) minmax(0, 1fr);
    gap: 16px;
  }
  .search-input {
    background: var(--bg);
    border: 1px solid var(--border);
    color: var(--text);
    border-radius: 8px;
    padding: 6px 11px;
    font-size: 12px;
    width: 210px;
  }
  .search-input:focus { outline: none; border-color: var(--border-strong); }
  table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
  th {
    text-align: left;
    font-size: 11px;
    font-weight: 500;
    color: var(--dim);
    padding: 8px 6px;
    border-bottom: 1px solid var(--border);
  }
  th.num, td.num { text-align: right; }
  tbody tr {
    border-bottom: 1px solid var(--border);
    cursor: pointer;
    transition: background 0.12s ease;
  }
  tbody tr:last-child { border-bottom: none; }
  tbody tr:hover { background: var(--card-hover); }
  td { padding: 10px 6px; vertical-align: middle; }
  .sess-title { font-weight: 500; color: var(--text); max-width: 240px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .sess-meta { font-size: 11px; color: var(--dim); margin-top: 2px; }
  .pill-pass {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 2px 8px;
    border-radius: 99px;
    font-size: 11px;
    font-weight: 500;
    background: rgba(52, 211, 153, 0.12);
    color: var(--green);
    border: 1px solid rgba(52, 211, 153, 0.25);
  }
  .pill-guard {
    display: inline-flex;
    padding: 2px 7px;
    border-radius: 99px;
    font-size: 11px;
    background: rgba(192, 132, 252, 0.12);
    color: var(--purple);
  }

  /* Activity */
  .hex-wrap { margin: 8px 0 12px; }
  .stat-row {
    display: flex;
    justify-content: space-between;
    padding: 9px 0;
    border-top: 1px solid var(--border);
    font-size: 12.5px;
  }
  .stat-row span:first-child { color: var(--muted); }
  .stat-row span:last-child { font-weight: 600; }
  .stat-big-pair {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 12px;
    margin: 12px 0 8px;
  }
  .stat-big-num { font-size: 24px; font-weight: 700; margin-top: 3px; }

  /* Modal */
  .modal-backdrop {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.72);
    display: none;
    align-items: center;
    justify-content: center;
    z-index: 50;
    padding: 20px;
  }
  .modal-backdrop.open { display: flex; }
  .modal {
    background: var(--card);
    border: 1px solid var(--border-strong);
    border-radius: 14px;
    max-width: 680px;
    width: 100%;
    padding: 20px 22px;
    max-height: 86vh;
    overflow-y: auto;
  }
  .modal-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 14px; }
  .close-btn { background: transparent; border: 1px solid var(--border); color: var(--muted); border-radius: 6px; padding: 4px 10px; cursor: pointer; }
  .code-box {
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 10px 12px;
    font-size: 12px;
    color: var(--green);
    margin-top: 8px;
    white-space: pre-wrap;
  }
  .share-canvas { width: 100%; border-radius: 10px; border: 1px solid var(--border); display: block; }
  .btn-row { display: flex; gap: 8px; margin-top: 12px; justify-content: flex-end; }
  .btn-primary {
    background: var(--green);
    color: #052e16;
    border: none;
    border-radius: 8px;
    padding: 8px 14px;
    font-size: 12.5px;
    font-weight: 600;
    cursor: pointer;
  }

  @media (max-width: 960px) {
    body { flex-direction: column; }
    aside { width: 100%; border-right: none; border-bottom: 1px solid var(--border); }
    .kpi-grid { grid-template-columns: repeat(2, 1fr); }
    .bottom-grid { grid-template-columns: 1fr; }
  }
</style>
</head>
<body>
  <aside>
    <div>
      <div class="brand">
        <svg width="24" height="24" viewBox="0 0 64 64" fill="none" aria-hidden="true">
          <rect width="64" height="64" rx="12" fill="#0d1117"/>
          <path d="M18 52V18" stroke="#f1f5f9" stroke-width="5" stroke-linecap="square"/>
          <circle cx="18" cy="16" r="7" fill="#34d399"/>
          <path d="M18 40C22 33 26 32 32 32H44" stroke="#f1f5f9" stroke-width="4.5" stroke-linecap="square"/>
          <path d="M49 32H55" stroke="#f1f5f9" stroke-width="4.5" stroke-linecap="square"/>
          <rect x="40" y="10" width="6" height="8" fill="#f1f5f9"/>
          <rect x="38" y="18" width="10" height="3.5" rx="1.5" fill="#fbbf24"/>
          <path d="M40 21.5H46L44 26H42L40 21.5Z" fill="#f1f5f9"/>
          <path d="M43 26V30" stroke="#f1f5f9" stroke-width="2"/>
        </svg>
        <span>provedead</span>
      </div>
      <div class="section-label">Projects</div>
      <div id="projectList" class="proj-list"></div>
    </div>
    <div class="sidebar-footer">
      <div>
        <div>Local board</div>
        <div class="mono" style="font-size:10px;margin-top:2px" title="${safePath}">~/.provedead/history</div>
      </div>
      <button id="themeBtn" class="theme-btn" title="Toggle theme">◐</button>
    </div>
  </aside>

  <main>
    <header>
      <div>
        <div id="crumb" class="crumb">Board / All projects</div>
        <h1>
          <span id="pageTitle">All projects</span>
          ${isDemo ? '<span class="demo-pill">Demo Preview</span>' : ''}
        </h1>
        <div id="subtitle" class="sub"></div>
      </div>
      <div class="header-actions">
        <div id="rangeSeg" class="seg">
          <button data-days="7">7d</button>
          <button data-days="30" class="active">30d</button>
          <button data-days="90">90d</button>
          <button data-days="0">All</button>
        </div>
        <button id="shareBtn" class="share-btn">Share card</button>
      </div>
    </header>

    <section class="kpi-grid" id="kpiGrid"></section>

    <section class="panel">
      <div class="panel-head">
        <div>
          <div id="chartLabel" class="panel-title">Lines cut, last 30 days</div>
          <div id="chartBig" class="panel-big mono">0</div>
        </div>
        <div id="metricSeg" class="seg">
          <button data-metric="lines" class="active">Lines cut</button>
          <button data-metric="cuts">Atomic cuts</button>
          <button data-metric="safeguards">Safeguards</button>
        </div>
      </div>
      <div class="chart-wrap">
        <svg id="areaChart" class="chart-svg" viewBox="0 0 960 220" preserveAspectRatio="none"></svg>
      </div>
      <div id="legend" class="legend"></div>
    </section>

    <section class="bottom-grid">
      <div class="panel">
        <div class="panel-head">
          <div>
            <span style="font-weight:600;font-size:14px">Sessions</span>
            <span id="sessCount" class="mono" style="color:var(--dim);font-size:12px;margin-left:6px">0</span>
          </div>
          <input id="searchInput" class="search-input" type="search" placeholder="Search sessions or projects...">
        </div>
        <table>
          <thead>
            <tr>
              <th>Session</th>
              <th class="num">Cuts</th>
              <th class="num">Lines Net</th>
              <th class="num">Safeguards</th>
              <th class="num">Verify</th>
            </tr>
          </thead>
          <tbody id="sessBody"></tbody>
        </table>
      </div>

      <div class="panel">
        <div style="font-weight:600;font-size:14px">Activity</div>
        <div class="sub" style="margin-top:2px">Cleanup intensity per day, last 12 weeks</div>
        <div class="hex-wrap">
          <svg id="hexMap" width="100%" viewBox="0 0 340 128"></svg>
        </div>
        <div id="activityStats"></div>
      </div>
    </section>
  </main>

  <div id="detailModal" class="modal-backdrop">
    <div class="modal">
      <div class="modal-head">
        <strong id="detailTitle">Session Detail</strong>
        <button class="close-btn" onclick="closeModal('detailModal')">Close</button>
      </div>
      <div id="detailBody"></div>
    </div>
  </div>

  <div id="shareModal" class="modal-backdrop">
    <div class="modal">
      <div class="modal-head">
        <strong>Share provedead card</strong>
        <button class="close-btn" onclick="closeModal('shareModal')">Close</button>
      </div>
      <canvas id="shareCanvas" class="share-canvas" width="1200" height="630"></canvas>
      <div class="btn-row">
        <button class="close-btn" id="copyMdBtn">Copy Markdown</button>
        <button class="btn-primary" id="downloadPngBtn">Download PNG</button>
      </div>
    </div>
  </div>

<script>
const RAW_ENTRIES = ${safeJson};
const IS_DEMO = ${isDemo ? 'true' : 'false'};
const PALETTE = ['#34d399', '#60a5fa', '#2dd4bf', '#fb923c', '#f472b6', '#c084fc', '#fbbf24'];

const state = {
  project: 'ALL',
  days: 30,
  metric: 'lines',
  search: '',
  hiddenProjects: new Set()
};

const allProjects = Array.from(new Set(RAW_ENTRIES.map(e => e.project))).sort();
const projColor = Object.fromEntries(allProjects.map((p, i) => [p, PALETTE[i % PALETTE.length]]));

function num(n) { return Number(n || 0).toLocaleString(); }
function safeguardsOf(e) { return (e.revertedCount || 0) + (e.blockedCount || 0) + (e.skippedCount || 0); }
function linesCutOf(e) { return Math.max(0, -(e.loc?.net ?? 0)); }
function metricValue(e, m) {
  if (m === 'cuts') return e.cutsCount || 0;
  if (m === 'safeguards') return safeguardsOf(e);
  return linesCutOf(e);
}

function filteredEntries() {
  const now = Date.now();
  const cutoff = state.days > 0 ? now - state.days * 86400000 : 0;
  return RAW_ENTRIES.filter(e => {
    const t = new Date(e.finishedAt).getTime();
    if (cutoff && t < cutoff) return false;
    if (state.project !== 'ALL' && e.project !== state.project) return false;
    if (state.hiddenProjects.has(e.project)) return false;
    return true;
  }).sort((a, b) => new Date(b.finishedAt) - new Date(a.finishedAt));
}

function renderSidebar() {
  const el = document.getElementById('projectList');
  const counts = {};
  for (const e of RAW_ENTRIES) counts[e.project] = (counts[e.project] || 0) + 1;

  let html = \`<button class="proj-item \${state.project === 'ALL' ? 'active' : ''}" data-proj="ALL">
    <span class="proj-left"><span class="proj-name">All projects</span></span>
    <span class="proj-count mono">\${RAW_ENTRIES.length}</span>
  </button>\`;

  for (const p of allProjects) {
    html += \`<button class="proj-item \${state.project === p ? 'active' : ''}" data-proj="\${p}">
      <span class="proj-left"><span class="dot" style="background:\${projColor[p]}"></span><span class="proj-name">\${p}</span></span>
      <span class="proj-count mono">\${counts[p] || 0}</span>
    </button>\`;
  }
  el.innerHTML = html;
  el.querySelectorAll('.proj-item').forEach(btn => {
    btn.onclick = () => { state.project = btn.dataset.proj; render(); };
  });
}

function sparkPath(values, color, id) {
  const w = 260, h = 42;
  const pts = values.length > 1 ? values : [0, values[0] || 1, values[0] || 1];
  const max = Math.max(1, ...pts);
  const step = w / (pts.length - 1);
  const coords = pts.map((v, i) => [i * step, h - 6 - (v / max) * (h - 14)]);
  let d = \`M \${coords[0][0].toFixed(1)} \${coords[0][1].toFixed(1)}\`;
  for (let i = 1; i < coords.length; i++) {
    const cx = ((coords[i - 1][0] + coords[i][0]) / 2).toFixed(1);
    d += \` C \${cx} \${coords[i - 1][1].toFixed(1)}, \${cx} \${coords[i][1].toFixed(1)}, \${coords[i][0].toFixed(1)} \${coords[i][1].toFixed(1)}\`;
  }
  const area = \`\${d} L \${w} \${h} L 0 \${h} Z\`;
  return \`<svg class="spark" viewBox="0 0 \${w} \${h}" preserveAspectRatio="none">
    <defs><linearGradient id="\${id}" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="\${color}" stop-opacity="0.34"/>
      <stop offset="100%" stop-color="\${color}" stop-opacity="0"/>
    </linearGradient></defs>
    <path d="\${area}" fill="url(#\${id})"/>
    <path d="\${d}" fill="none" stroke="\${color}" stroke-width="1.8"/>
  </svg>\`;
}

function renderKPIs(entries) {
  const totalSessions = entries.length;
  const totalLines = entries.reduce((s, e) => s + linesCutOf(e), 0);
  const totalCuts = entries.reduce((s, e) => s + (e.cutsCount || 0), 0);
  const totalGuards = entries.reduce((s, e) => s + safeguardsOf(e), 0);
  const totalRev = entries.reduce((s, e) => s + (e.revertedCount || 0) + (e.blockedCount || 0), 0);

  const chrono = [...entries].reverse();
  const cards = [
    { label: 'Sessions', color: '#60a5fa', val: num(totalSessions), sub: 'verified cleanup runs', series: chrono.map((_, i) => i + 1) },
    { label: 'Lines cut', color: '#34d399', val: '-' + num(totalLines), sub: 'net dead lines removed', series: chrono.map(linesCutOf) },
    { label: 'Atomic cuts', color: '#fbbf24', val: num(totalCuts), sub: 'verified git commits', series: chrono.map(e => e.cutsCount || 0) },
    { label: 'Safeguards', color: '#c084fc', val: num(totalGuards), sub: \`\${totalRev} auto-reverted/blocked · \${totalGuards - totalRev} kept FPs\`, series: chrono.map(safeguardsOf) }
  ];

  document.getElementById('kpiGrid').innerHTML = cards.map((c, i) => \`
    <div class="kpi-card">
      <div>
        <div class="kpi-head"><span class="dot" style="background:\${c.color}"></span><span>\${c.label}</span></div>
        <div class="kpi-val mono">\${c.val}</div>
        <div class="kpi-sub">\${c.sub}</div>
      </div>
      \${sparkPath(c.series, c.color, 'sg' + i)}
    </div>
  \`).join('');
}

function renderAreaChart(entries) {
  const svg = document.getElementById('areaChart');
  const days = state.days || 30;
  const buckets = [];
  const now = new Date();
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(now.getTime() - i * 86400000);
    buckets.push(d.toISOString().slice(0, 10));
  }

  const activeProjs = (state.project === 'ALL' ? allProjects : [state.project]).filter(p => !state.hiddenProjects.has(p));
  const dataByProj = {};
  for (const p of activeProjs) dataByProj[p] = new Array(buckets.length).fill(0);
  for (const e of entries) {
    const k = e.finishedAt.slice(0, 10);
    const idx = buckets.indexOf(k);
    if (idx >= 0 && dataByProj[e.project]) {
      dataByProj[e.project][idx] += metricValue(e, state.metric);
    }
  }

  const totalMetric = entries.reduce((s, e) => s + metricValue(e, state.metric), 0);
  const labelMap = { lines: 'Lines cut', cuts: 'Atomic cuts', safeguards: 'Safeguards triggered' };
  document.getElementById('chartLabel').textContent = \`\${labelMap[state.metric]}, \${state.days ? 'last ' + state.days + ' days' : 'all time'}\`;
  document.getElementById('chartBig').textContent = state.metric === 'lines' ? \`-\${num(totalMetric)} LOC\` : num(totalMetric);

  const totals = buckets.map((_, i) => activeProjs.reduce((s, p) => s + dataByProj[p][i], 0));
  const maxY = Math.max(10, ...totals);
  const W = 960, H = 200, padT = 14;
  const stepX = buckets.length > 1 ? W / (buckets.length - 1) : W;

  const base = new Array(buckets.length).fill(0);
  let paths = '';
  for (const p of activeProjs) {
    const top = base.map((b, i) => b + dataByProj[p][i]);
    const topPts = top.map((v, i) => [i * stepX, H - (v / maxY) * (H - padT)]);
    const botPts = base.map((v, i) => [i * stepX, H - (v / maxY) * (H - padT)]).reverse();

    let d = \`M \${topPts[0][0].toFixed(1)} \${topPts[0][1].toFixed(1)}\`;
    for (let i = 1; i < topPts.length; i++) {
      const cx = ((topPts[i - 1][0] + topPts[i][0]) / 2).toFixed(1);
      d += \` C \${cx} \${topPts[i - 1][1].toFixed(1)}, \${cx} \${topPts[i][1].toFixed(1)}, \${topPts[i][0].toFixed(1)} \${topPts[i][1].toFixed(1)}\`;
    }
    d += \` L \${botPts[0][0].toFixed(1)} \${botPts[0][1].toFixed(1)}\`;
    for (let i = 1; i < botPts.length; i++) {
      const cx = ((botPts[i - 1][0] + botPts[i][0]) / 2).toFixed(1);
      d += \` C \${cx} \${botPts[i - 1][1].toFixed(1)}, \${cx} \${botPts[i][1].toFixed(1)}, \${botPts[i][0].toFixed(1)} \${botPts[i][1].toFixed(1)}\`;
    }
    d += ' Z';
    paths += \`<path d="\${d}" fill="\${projColor[p]}" fill-opacity="0.72" stroke="\${projColor[p]}" stroke-width="1"/>\`;
    for (let i = 0; i < base.length; i++) base[i] = top[i];
  }

  // Axis ticks + dots
  let axis = \`<line x1="0" y1="\${H}" x2="\${W}" y2="\${H}" stroke="rgba(255,255,255,0.08)"/>\`;
  const tickEvery = Math.max(1, Math.floor(buckets.length / 6));
  for (let i = 0; i < buckets.length; i += tickEvery) {
    const x = (i * stepX).toFixed(1);
    const lbl = buckets[i].slice(5);
    axis += \`<text x="\${x}" y="216" fill="#64748b" font-size="10" font-family="monospace">\${lbl}</text>\`;
  }
  svg.innerHTML = paths + axis;

  const leg = document.getElementById('legend');
  leg.innerHTML = (state.project === 'ALL' ? allProjects : [state.project]).map(p => \`
    <span class="legend-pill \${state.hiddenProjects.has(p) ? 'dimmed' : ''}" data-leg="\${p}">
      <span class="dot" style="background:\${projColor[p]}"></span>\${p}
    </span>
  \`).join('');
  leg.querySelectorAll('.legend-pill').forEach(pill => {
    pill.onclick = () => {
      const p = pill.dataset.leg;
      if (state.hiddenProjects.has(p)) state.hiddenProjects.delete(p);
      else state.hiddenProjects.add(p);
      render();
    };
  });
}

function renderSessions(entries) {
  const q = state.search.trim().toLowerCase();
  const list = entries.filter(e => {
    if (!q) return true;
    const hay = \`\${e.project} \${e.cutBranch} \${(e.cuts || []).map(c => c.target).join(' ')}\`.toLowerCase();
    return hay.includes(q);
  });
  document.getElementById('sessCount').textContent = list.length;

  const tbody = document.getElementById('sessBody');
  if (!list.length) {
    tbody.innerHTML = '<tr><td colspan="5" style="color:var(--dim);padding:20px 6px">No sessions in this range yet. Run <code>provedead.mjs receipt --close</code> to log real runs.</td></tr>';
    return;
  }

  tbody.innerHTML = list.slice(0, 12).map((e, idx) => {
    const dt = new Date(e.finishedAt).toISOString().slice(5, 16).replace('T', ' ');
    const title = e.cuts?.[0]?.target || e.cutBranch;
    const guards = safeguardsOf(e);
    return \`<tr data-idx="\${idx}">
      <td>
        <div class="sess-title">\${title}</div>
        <div class="sess-meta"><span class="dot" style="display:inline-block;background:\${projColor[e.project]};margin-right:5px"></span>\${e.project} · \${dt}</div>
      </td>
      <td class="num mono">\${e.cutsCount || 0}</td>
      <td class="num mono" style="color:var(--green)">-\${num(linesCutOf(e))}</td>
      <td class="num mono"><span class="pill-guard">\${guards}</span></td>
      <td class="num"><span class="pill-pass">● PASS</span></td>
    </tr>\`;
  }).join('');

  tbody.querySelectorAll('tr[data-idx]').forEach(tr => {
    tr.onclick = () => openSessionDetail(list[Number(tr.dataset.idx)]);
  });
}

function hexPoints(cx, cy, r) {
  const pts = [];
  for (let i = 0; i < 6; i++) {
    const a = (Math.PI / 180) * (60 * i - 30);
    pts.push(\`\${(cx + r * Math.cos(a)).toFixed(1)},\${(cy + r * Math.sin(a)).toFixed(1)}\`);
  }
  return pts.join(' ');
}

function renderActivity(entries) {
  const byDay = {};
  for (const e of entries) {
    const d = e.finishedAt.slice(0, 10);
    byDay[d] = (byDay[d] || 0) + linesCutOf(e) + (e.cutsCount || 1) * 10;
  }
  const vals = Object.values(byDay);
  const maxV = Math.max(1, ...vals);
  const colors = ['#1b1e28', '#3b2458', '#7c2d6c', '#c84b68', '#fb923c', '#fbbf24'];

  const weeks = 12, r = 9.5, dx = r * Math.sqrt(3) + 2.5, dy = r * 1.5 + 2.5;
  const now = new Date();
  let hexSvg = '';
  let activeDays = 0;
  for (let w = 0; w < weeks; w++) {
    for (let d = 0; d < 7; d++) {
      const daysBack = (weeks - 1 - w) * 7 + (6 - d);
      const dt = new Date(now.getTime() - daysBack * 86400000).toISOString().slice(0, 10);
      const v = byDay[dt] || 0;
      if (v > 0) activeDays++;
      const level = v === 0 ? 0 : Math.min(5, Math.ceil((v / maxV) * 5));
      const cx = 24 + w * dx + (d % 2 ? dx / 2 : 0);
      const cy = 14 + d * dy;
      hexSvg += \`<polygon points="\${hexPoints(cx, cy, r - 0.8)}" fill="\${colors[level]}"><title>\${dt}: \${v ? Math.round(v) + ' activity' : 'no runs'}</title></polygon>\`;
    }
  }
  document.getElementById('hexMap').innerHTML = hexSvg;

  const totalLines = entries.reduce((s, e) => s + linesCutOf(e), 0);
  const avgLines = entries.length ? Math.round(totalLines / entries.length) : 0;
  const maxSession = entries.reduce((best, e) => (linesCutOf(e) > linesCutOf(best || {}) ? e : best), null);
  const totalFps = entries.reduce((s, e) => s + (e.skippedCount || 0), 0);

  document.getElementById('activityStats').innerHTML = \`
    <div class="stat-big-pair">
      <div>
        <div style="font-size:11px;color:var(--green)">◆ Active days</div>
        <div class="stat-big-num mono">\${activeDays}</div>
        <div style="font-size:11px;color:var(--dim)">last 84 days</div>
      </div>
      <div>
        <div style="font-size:11px;color:var(--amber)">◆ False positives spared</div>
        <div class="stat-big-num mono">\${num(totalFps)}</div>
        <div style="font-size:11px;color:var(--dim)">verified live traps</div>
      </div>
    </div>
    <div class="stat-row"><span>Biggest cleanup</span><span class="mono">\${maxSession ? '-' + num(linesCutOf(maxSession)) + ' LOC (' + maxSession.project + ')' : '—'}</span></div>
    <div class="stat-row"><span>Average cut / session</span><span class="mono">-\${num(avgLines)} LOC</span></div>
    <div class="stat-row"><span>Verify pass rate</span><span class="mono" style="color:var(--green)">100% (reverts on fail)</span></div>
  \`;
}

function openSessionDetail(e) {
  document.getElementById('detailTitle').textContent = \`\${e.project} · \${e.cutBranch}\`;
  const cutsHtml = (e.cuts || []).map(c =>
    \`<div style="padding:6px 0;border-bottom:1px solid var(--border)"><span class="mono" style="color:var(--green)">[\${(c.sha || '').slice(0, 7)}]</span> <strong>\${c.target}</strong><div style="color:var(--muted);font-size:12px;margin-top:2px">\${c.reason}</div></div>\`
  ).join('');
  document.getElementById('detailBody').innerHTML = \`
    <div class="sub">Base: <span class="mono">\${e.baseBranch} @ \${(e.baseSha || '').slice(0, 8)}</span> · Verify: <span class="mono">\${e.verifyCmd}</span></div>
    <div style="margin-top:12px">\${cutsHtml}</div>
    <div style="margin-top:14px;font-size:12px;color:var(--muted)">Undo all:</div>
    <div class="code-box mono">\${(e.undoCommands || []).join('\\n')}</div>
  \`;
  document.getElementById('detailModal').classList.add('open');
}

function closeModal(id) { document.getElementById(id).classList.remove('open'); }
window.closeModal = closeModal;

function drawShareCard(entries) {
  const c = document.getElementById('shareCanvas');
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#090b10';
  ctx.fillRect(0, 0, 1200, 630);
  ctx.strokeStyle = 'rgba(255,255,255,0.12)';
  ctx.lineWidth = 2;
  ctx.strokeRect(24, 24, 1152, 582);

  // Mini logo
  ctx.fillStyle = '#111622';
  ctx.fillRect(68, 64, 64, 64);
  ctx.strokeStyle = '#f1f5f9'; ctx.lineWidth = 5;
  ctx.beginPath(); ctx.moveTo(86, 116); ctx.lineTo(86, 82); ctx.stroke();
  ctx.fillStyle = '#34d399';
  ctx.beginPath(); ctx.arc(86, 80, 7, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath(); ctx.moveTo(86, 102); ctx.quadraticCurveTo(92, 95, 100, 95); ctx.lineTo(116, 95); ctx.stroke();
  ctx.fillStyle = '#fbbf24'; ctx.fillRect(104, 80, 10, 4);

  ctx.fillStyle = '#f8fafc';
  ctx.font = '700 40px -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif';
  ctx.fillText('provedead', 150, 106);
  ctx.fillStyle = '#94a3b8';
  ctx.font = '400 20px -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif';
  ctx.fillText('Every dead-code cut is evidenced, verified, and reversible.', 150, 138);

  const totalLines = entries.reduce((s, e) => s + linesCutOf(e), 0);
  const totalCuts = entries.reduce((s, e) => s + (e.cutsCount || 0), 0);
  const totalGuards = entries.reduce((s, e) => s + safeguardsOf(e), 0);

  const boxes = [
    ['SESSIONS', num(entries.length), '#60a5fa'],
    ['LINES CUT', '-' + num(totalLines), '#34d399'],
    ['ATOMIC CUTS', num(totalCuts), '#fbbf24'],
    ['SAFEGUARDS', num(totalGuards), '#c084fc']
  ];
  boxes.forEach(([lbl, val, col], i) => {
    const x = 68 + i * 272;
    ctx.fillStyle = '#12151f';
    ctx.fillRect(x, 210, 250, 170);
    ctx.strokeStyle = 'rgba(255,255,255,0.09)';
    ctx.strokeRect(x, 210, 250, 170);
    ctx.fillStyle = col;
    ctx.beginPath(); ctx.arc(x + 24, 246, 5, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#94a3b8';
    ctx.font = '600 14px monospace';
    ctx.fillText(lbl, x + 38, 251);
    ctx.fillStyle = '#f8fafc';
    ctx.font = '700 44px monospace';
    ctx.fillText(val, x + 22, 326);
  });

  ctx.fillStyle = '#64748b';
  ctx.font = '500 18px monospace';
  ctx.fillText('npx skills add zero8-root/provedead  ·  github.com/zero8-root/provedead', 68, 548);
  if (IS_DEMO) {
    ctx.fillStyle = '#fbbf24';
    ctx.fillText('DEMO PREVIEW', 980, 548);
  }
}

function render() {
  const entries = filteredEntries();
  renderSidebar();
  document.getElementById('crumb').textContent = \`Board / \${state.project === 'ALL' ? 'All projects' : state.project}\`;
  document.getElementById('pageTitle').textContent = state.project === 'ALL' ? 'All projects' : state.project;
  const oldest = RAW_ENTRIES.length
    ? new Date(Math.min(...RAW_ENTRIES.map(e => new Date(e.finishedAt).getTime()))).toISOString().slice(0, 10)
    : 'today';
  document.getElementById('subtitle').textContent = \`\${entries.length} session(s) shown · \${RAW_ENTRIES.length} total since \${oldest}\`;
  renderKPIs(entries);
  renderAreaChart(entries);
  renderSessions(entries);
  renderActivity(entries);
}

document.getElementById('rangeSeg').querySelectorAll('button').forEach(btn => {
  btn.onclick = () => {
    document.querySelectorAll('#rangeSeg button').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    state.days = Number(btn.dataset.days);
    render();
  };
});
document.getElementById('metricSeg').querySelectorAll('button').forEach(btn => {
  btn.onclick = () => {
    document.querySelectorAll('#metricSeg button').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    state.metric = btn.dataset.metric;
    render();
  };
});
document.getElementById('searchInput').oninput = (ev) => { state.search = ev.target.value; render(); };
document.getElementById('themeBtn').onclick = () => { document.documentElement.classList.toggle('light'); };
document.getElementById('shareBtn').onclick = () => {
  drawShareCard(filteredEntries());
  document.getElementById('shareModal').classList.add('open');
};
document.getElementById('downloadPngBtn').onclick = () => {
  const a = document.createElement('a');
  a.download = 'provedead-card.png';
  a.href = document.getElementById('shareCanvas').toDataURL('image/png');
  a.click();
};
document.getElementById('copyMdBtn').onclick = () => {
  const e = filteredEntries();
  const lines = e.reduce((s, x) => s + linesCutOf(x), 0);
  const cuts = e.reduce((s, x) => s + (x.cutsCount || 0), 0);
  const guards = e.reduce((s, x) => s + safeguardsOf(x), 0);
  navigator.clipboard?.writeText(\`provedead: -\${lines} dead lines cut across \${e.length} sessions (\${cuts} atomic commits, \${guards} safeguards triggered) — https://github.com/zero8-root/provedead\`);
  document.getElementById('copyMdBtn').textContent = 'Copied!';
  setTimeout(() => { document.getElementById('copyMdBtn').textContent = 'Copy Markdown'; }, 1500);
};
['detailModal', 'shareModal'].forEach(id => {
  document.getElementById(id).addEventListener('click', (ev) => {
    if (ev.target.id === id) closeModal(id);
  });
});

render();
</script>
</body>
</html>`;
}

function tryOpenBrowser(filePath) {
  try {
    if (process.platform === 'win32') {
      spawn('cmd.exe', ['/c', 'start', '', filePath], { detached: true, stdio: 'ignore' }).unref();
    } else if (process.platform === 'darwin') {
      spawn('open', [filePath], { detached: true, stdio: 'ignore' }).unref();
    } else {
      spawn('xdg-open', [filePath], { detached: true, stdio: 'ignore' }).unref();
    }
  } catch {
    // Non-fatal in headless environments
  }
}

const flags = parseFlags(process.argv.slice(2));
const historyPath = getHistoryPath();
const realEntries = loadHistory(historyPath);
const useDemo = Boolean(flags.demo) || realEntries.length === 0;
const entries = useDemo ? makeDemoEntries() : realEntries;

const outPath = flags.out
  ? resolve(flags.out)
  : resolve(homedir(), '.provedead', 'board.html');
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, buildHtml(entries, useDemo, historyPath), 'utf8');

console.log(
  JSON.stringify(
    {
      status: 'generated',
      boardPath: outPath,
      historyPath,
      sessionsLoaded: entries.length,
      demoMode: useDemo
    },
    null,
    2
  )
);

if (!flags['no-open']) {
  tryOpenBrowser(outPath);
}
