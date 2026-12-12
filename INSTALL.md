# Installation

`provedead` ships native **Plugin Marketplace / Extension** manifests (`.claude-plugin/`, `.codex-plugin/`, `.agents/plugins/`, `plugin.json`, `gemini-extension.json`, `commands/`) alongside the open **Agent Skills** (`SKILL.md` + `scripts/` + `references/`) layout. Requires Node.js >= 20 and Git.

## 1. Install via Native `/plugin` Marketplace & Extensions

### Claude Code

Send the two `/plugin` commands as separate prompts:

```text
/plugin marketplace add zero8-root/provedead
```
```text
/plugin install provedead@provedead
```

> **Auto-update tip:** Open `/plugin` → **Marketplaces** → select `provedead` → **Enable auto-update**. Claude Code will then pull new releases automatically at startup (run `/reload-plugins` when prompted).

### OpenAI Codex

```bash
codex plugin marketplace add zero8-root/provedead
codex plugin add provedead@provedead
```

*(When installed as a Codex plugin, skills are namespaced under `$provedead:*`, e.g. `$provedead:provedead-scan`.)*

### GitHub Copilot CLI

```bash
copilot plugin marketplace add zero8-root/provedead
copilot plugin install provedead@provedead
```

Or inside an interactive Copilot CLI session:

```text
/plugin marketplace add zero8-root/provedead
/plugin install provedead@provedead
```

*(Copilot CLI namespaces plugin skills under `/provedead:*`, e.g. `/provedead:provedead-scan`.)*

### Antigravity CLI

```bash
agy plugin install https://github.com/zero8-root/provedead
```

### Gemini CLI / Qwen Code

```bash
gemini extensions install https://github.com/zero8-root/provedead
```

*(Qwen Code: `qwen extensions install zero8-root/provedead:provedead`.)*

### Update & Uninstall Plugins / Extensions

`provedead` never phones home or auto-updates in the background. Pull new releases or uninstall anytime:

| Platform | Update | Uninstall |
| :--- | :--- | :--- |
| **Claude Code** | `/plugin marketplace update provedead` → `claude plugin update provedead@provedead` *(then `/reload-plugins`)* | `/plugin uninstall provedead@provedead` *(or `claude plugin uninstall provedead`)* |
| **OpenAI Codex** | `codex plugin marketplace upgrade provedead` | `codex plugin remove provedead` *(or disable/remove via `/plugin`)* |
| **GitHub Copilot CLI** | `copilot plugin update provedead` *(or `/plugin update provedead`)* | `copilot plugin uninstall provedead` *(or `/plugin uninstall provedead`)* |
| **Antigravity CLI** | Re-run `agy plugin install https://github.com/zero8-root/provedead` | `agy plugin uninstall provedead` |
| **Gemini CLI** | `gemini extensions update provedead` | `gemini extensions uninstall provedead` |

## 2. Install via Universal `skills` CLI (All Agents)

Install the full 4-skill suite (`provedead`, `provedead-scan`, `provedead-diff`, `provedead-help`):

```bash
npx skills add zero8-root/provedead
```

> **Tip for sandboxed agents:** Project-local install (omitting `-g`) places `provedead.mjs` inside your workspace (`.agents/skills/provedead/`), allowing strict terminal sandboxes to execute the harness directly on the first try without cross-workspace retries.

Or install only the core skill:

```bash
npx skills add zero8-root/provedead --skill provedead
```

### Update & Uninstall (`skills` CLI)

```bash
# Update installed skills
npx skills update
# (or re-install globally: npx skills add zero8-root/provedead -g -y)

# Remove all 4 skills
npx skills remove provedead provedead-scan provedead-diff provedead-help
```

Check your installed harness version anytime with `node .agents/skills/provedead/scripts/provedead.mjs --version`.

### Invocation by Agent

| Agent | Full Cleanup (Assisted / Auto) | Read-Only Scan | PR / Branch Diff | Quick Reference |
| :--- | :---: | :---: | :---: | :---: |
| **Claude Code / Antigravity / Cursor / Gemini CLI** | `/provedead` *(or `/provedead auto`)* | `/provedead-scan` *(or `/provedead scan`)* | `/provedead-diff` *(or `/provedead diff`)* | `/provedead-help` |
| **OpenAI Codex** | `$provedead` *(plugin: `$provedead:provedead`)* | `$provedead-scan` *(plugin: `$provedead:provedead-scan`)* | `$provedead-diff` *(plugin: `$provedead:provedead-diff`)* | `$provedead-help` |
| **GitHub Copilot CLI (`/plugin`)** | `/provedead:provedead` | `/provedead:provedead-scan` | `/provedead:provedead-diff` | `/provedead:provedead-help` |
| **Natural prompt (all agents)** | *"clean dead code with provedead"* | *"scan dead code read-only"* | *"prune dead code in this branch diff"* | *"provedead help"* |

## 3. Manual Installation

### Antigravity / Codex / Universal `.agents`
Copy `skills/provedead/`, `skills/provedead-scan/`, `skills/provedead-diff/`, and `skills/provedead-help/` into your project or global skills directory:

```text
.agents/skills/
├── provedead/
│   ├── SKILL.md
│   ├── scripts/
│   │   ├── provedead.mjs
│   │   ├── board.mjs
│   │   ├── ci-report.mjs
│   │   └── lib/            (js-lexer.mjs, pkg-entries.mjs, orphan-proof.mjs, text.mjs: required by provedead.mjs)
│   └── references/
│       ├── never-touch.md
│       ├── lang-js-ts.md
│       └── lang-python-go-rust.md
├── provedead-scan/
│   └── SKILL.md
├── provedead-diff/
│   └── SKILL.md
└── provedead-help/
    └── SKILL.md
```

### Claude Code
Copy those folders into `.claude/skills/` (project-scoped) or `~/.claude/skills/` (user-scoped).

### Cursor
Copy those folders into `.cursor/skills/` or `.agents/skills/`, or reference `AGENTS.md` from your project rules.

## 4. Standalone Harness Usage (Zero Flags Needed)

You can run the deterministic harness directly from any repository without an AI agent. `init` automatically reads `.provedead.json` or detects your package manager (`npm`/`pnpm`/`yarn`/`bun`), verify command, and untracked build folder (`tsconfig.json` `outDir`):

```bash
# 1. Read-only scan + confidence & trap pre-screen (JS/TS, Python, Go, Rust)
node /path/to/provedead/skills/provedead/scripts/provedead.mjs scan

# 2. Start isolated session on a clean repo (auto-detects PM, verify & clean dir)
node /path/to/provedead/skills/provedead/scripts/provedead.mjs init

# 3. Delete or edit one dead-code target, then verify & commit atomically
node /path/to/provedead/skills/provedead/scripts/provedead.mjs commit-cut \
  --target "src/utils/date-format.ts" \
  --confidence HIGH \
  --reason "Unreachable from all package entrypoints"

# 4. Print receipt from real git stats, close session, and log to ~/.provedead/history.jsonl
node /path/to/provedead/skills/provedead/scripts/provedead.mjs receipt --close

# 5. Open your local 0V Audit Bench UI
node /path/to/provedead/skills/provedead/scripts/provedead.mjs board
```

Optional overrides on `init`: `--mode assisted|auto`, `--verify "<cmd>"`, `--clean "dist,.next"`, `--protect "src/billing"`, `--timeout <sec>` (or save them once in `.provedead.json`).

> **Security note:** `init` and `commit-cut` run the detected verification command; inspect the command via `scan` first, never point `verify` at a production database or live API, and never run `provedead` on untrusted repositories.

## 5. Team CI (GitHub Actions Marketplace)

Published on **[GitHub Marketplace](https://github.com/marketplace/actions/provedead-read-only-scan)**. Runs a read-only scan of your repository source/git tree (zero code edits), pins internal Actions by full commit SHA, uploads optional CI artifacts, and posts an idempotent PR comment (automatically skipping PR comments without failing CI on read-only fork or Dependabot tokens):

```yaml
- uses: zero8-root/provedead@v0.7.0
  with:
    post-pr-comment: 'true'
    upload-artifact: 'true'
    fail-on-dead: 'false'
```
