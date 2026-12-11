---
name: provedead-help
description: >-
  Quick-reference card for provedead modes, slash commands, confidence levels,
  rollback, and plugin update commands. One-shot display with zero file or git
  mutations. Use for /provedead-help, "provedead help", or "how do I use provedead".
---

# provedead Help

Display this quick-reference card directly when invoked. **One-shot read-only**: do **not** scan the repo, modify files, or touch git state.

## Modes & Commands

| Command | Mode / Level | What It Does |
| :--- | :--- | :--- |
| `/provedead-scan` *(or `/provedead scan`)* | **Level 1 — Scan Only** | Strictly read-only audit + trap pre-screen + confidence scores (`0` file/git edits). |
| `/provedead` *(or `/provedead assisted`)* | **Level 2 — Assisted (Default)** | Scan → show evidence & verify command → wait for approval → atomic verified cuts on an isolated branch. |
| `/provedead auto` | **Level 3 — Auto (`HIGH` only)** | Runs `init --mode auto` and cuts **only `HIGH` confidence** candidates (`MEDIUM`/`LOW`/`UNKNOWN` skipped). |
| `/provedead-diff` *(or `/provedead diff`)* | **PR / Branch Diff** | Daily driver: prune newly introduced dead code in changed files only. |
| `/provedead board` | **0V Audit Bench** | Open the local audit dashboard built from `~/.provedead/history.jsonl`. |
| `/provedead-help` | **Quick Reference** | Show this card. |

**Agent prefixes & plugin namespaces:**
- **Claude Code / Antigravity / Cursor / Gemini CLI:** `/provedead`, `/provedead-scan`, `/provedead-diff`, `/provedead-help`
- **OpenAI Codex:** `$provedead`, `$provedead-scan`, `$provedead-diff` *(via `/plugin`: `$provedead:provedead-scan`)*
- **GitHub Copilot CLI (`/plugin`):** `/provedead:provedead`, `/provedead:provedead-scan`, `/provedead:provedead-diff`

## Confidence Levels (Auto-Scored by `scan`)

| Level | Meaning | Auto Mode (`--mode auto`) | Assisted Mode |
| :--- | :--- | :---: | :---: |
| **`HIGH`** | 0 static/local references found *(not a 100% prod guarantee — DB/CMS/external dispatch can still exist)* | Allowed | Allowed |
| **`MEDIUM`** | Needs review (fallback scan, dynamic lookup, or runtime-dispatch paths like `plugins/`, `handlers/`, `webhooks/`, `jobs/`, `routes/`) | Blocked | Review & approve |
| **`LOW`** | Likely runtime trap (dynamic import, `new Worker`, config string, public export) | **Blocked (`exit 2`)** | **Blocked (`exit 2`)** |
| **`UNKNOWN`** | Unscanned (no local analyzer) or global dynamic loader (`import.meta.glob`) | **Blocked (`exit 2`)** | **Blocked (`exit 2`)** |

## Rollback & Undo

- **While a session is open:** `node <path-to-provedead>/scripts/provedead.mjs abort`
- **After closing (`receipt --close`):** run the exact 2-line `Undo all:` printed in the receipt (`git checkout <base-branch>` + `git branch -D provedead/cut-...`).
- **Scope note:** Rollback restores local git & files (backing up untracked files to `.git/provedead-backups/`), not external side effects (never point `verify` at a production DB or live API).

## Update & Uninstall

- **Claude Code auto-update (set once):** Open `/plugin` → **Marketplaces** → `provedead` → **Enable auto-update** *(manual: `/plugin marketplace update provedead`, `claude plugin update provedead@provedead`, then `/reload-plugins`)*.
- **OpenAI Codex:** `codex plugin marketplace upgrade provedead` *(remove: `codex plugin remove provedead`)*
- **GitHub Copilot CLI:** `/plugin update provedead` or `copilot plugin update provedead`
- **Antigravity CLI:** Re-run `agy plugin install https://github.com/zero8-root/provedead`
- **Gemini CLI:** `gemini extensions update provedead`
- **Universal `skills` CLI:** `npx skills update` *(remove: `npx skills remove provedead provedead-scan provedead-diff provedead-help`)*

Full docs, `.provedead.json` config, and GitHub Action: https://github.com/zero8-root/provedead
