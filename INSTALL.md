# Installation

`provedead` ships both native **Plugin Marketplace** manifests (`.claude-plugin/`, `.codex-plugin/`, `.agents/plugins/`, `plugin.json`) and the open **Agent Skills** (`SKILL.md` + `scripts/` + `references/`) layout. Requires Node.js >= 20 and Git.

## 1. Install via Native `/plugin` Marketplace

### Claude Code

Send the two `/plugin` commands as separate prompts:

```text
/plugin marketplace add zero8-root/provedead
```
```text
/plugin install provedead@provedead
```

### OpenAI Codex

```bash
codex plugin marketplace add zero8-root/provedead
codex plugin add provedead@provedead
```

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

*(Copilot CLI namespaces plugin skills under the plugin name, e.g. `/provedead:provedead-scan`.)*

### Antigravity CLI

```bash
agy plugin install https://github.com/zero8-root/provedead
```

### Update & Uninstall Plugins

`provedead` never phones home or auto-updates in the background. Pull new releases or uninstall anytime:

| Platform | Update | Uninstall |
| :--- | :--- | :--- |
| **Claude Code** | `/plugin marketplace update provedead` → `claude plugin update provedead@provedead` *(then `/reload-plugins`)* | `/plugin remove provedead` |
| **OpenAI Codex** | `codex plugin marketplace upgrade provedead` | `codex plugin remove provedead` |
| **GitHub Copilot CLI** | `copilot plugin update provedead` *(or `/plugin update provedead`)* | `copilot plugin uninstall provedead` *(or `/plugin uninstall provedead`)* |
| **Antigravity CLI** | Re-run `agy plugin install https://github.com/zero8-root/provedead` | `agy plugin uninstall provedead` |

## 2. Install via Universal `skills` CLI (All Agents)

Install the full 3-skill suite (`provedead`, `provedead-scan`, `provedead-diff`):

```bash
npx skills add zero8-root/provedead
```

> **Tip for sandboxed agents:** Project-local install (omitting `-g`) places `provedead.mjs` inside your workspace (`.agents/skills/provedead/`), allowing strict terminal sandboxes to execute the harness directly on the first try without cross-workspace retries.

Or install only the core skill:

```bash
npx skills add zero8-root/provedead --skill provedead
```

### Update & Uninstall

`provedead` never phones home or auto-updates in the background. Pull the latest version manually anytime:

```bash
# Update installed skills
npx skills update
# (or re-install globally: npx skills add zero8-root/provedead -g -y)

# Remove all 3 skills
npx skills remove provedead provedead-scan provedead-diff
```

Check your installed harness version anytime with `node .agents/skills/provedead/scripts/provedead.mjs --version`.

### Invocation by Agent

Each agent binds the skill `name` from `SKILL.md` to its native trigger prefix automatically:

| Agent | Full Cleanup | Read-Only Scan | PR / Branch Diff |
| :--- | :---: | :---: | :---: |
| **Claude Code / Antigravity / Cursor** | `/provedead` | `/provedead-scan` | `/provedead-diff` |
| **OpenAI Codex** | `$provedead` | `$provedead-scan` | `$provedead-diff` |
| **Natural prompt (all agents)** | *"clean dead code with provedead"* | *"scan dead code read-only"* | *"prune dead code in this branch diff"* |

## 3. Manual Installation

### Antigravity / Codex / Universal `.agents`
Copy `skills/provedead/`, `skills/provedead-scan/`, and `skills/provedead-diff/` into your project or global skills directory:

```text
.agents/skills/
├── provedead/
│   ├── SKILL.md
│   ├── scripts/provedead.mjs
│   └── references/
│       ├── never-touch.md
│       ├── lang-js-ts.md
│       └── lang-python-go-rust.md
├── provedead-scan/
│   └── SKILL.md
└── provedead-diff/
    └── SKILL.md
```

### Claude Code
Copy those folders into `.claude/skills/` (project-scoped) or `~/.claude/skills/` (user-scoped).

### Cursor
Copy those folders into `.cursor/skills/` or `.agents/skills/`, or reference `AGENTS.md` from your project rules.

## 4. Standalone Harness Usage (Zero Flags Needed)

You can run the deterministic harness directly from any repository without an AI agent. `init` automatically reads `.provedead.json` or detects your package manager (`npm`/`pnpm`/`yarn`/`bun`), verify command, and untracked build folder (`tsconfig.json` `outDir`):

```bash
# 1. Read-only scan + trap pre-screen (JS/TS, Python, Go, Rust)
node /path/to/provedead/skills/provedead/scripts/provedead.mjs scan

# 2. Start isolated session on a clean repo (auto-detects PM, verify & clean dir)
node /path/to/provedead/skills/provedead/scripts/provedead.mjs init

# 3. Delete or edit one dead-code target, then verify & commit atomically
node /path/to/provedead/skills/provedead/scripts/provedead.mjs commit-cut \
  --target "src/utils/date-format.ts" \
  --reason "Unreachable from all package entrypoints"

# 4. Print receipt from real git stats, close session, and log to ~/.provedead/history.jsonl
node /path/to/provedead/skills/provedead/scripts/provedead.mjs receipt --close

# 5. Open your local 0V Audit Bench UI
node /path/to/provedead/skills/provedead/scripts/provedead.mjs board
```

Optional overrides on `init`: `--verify "<cmd>"`, `--clean "dist,.next"`, `--protect "src/billing"`, `--timeout <sec>` (or save them once in `.provedead.json`).

> **Security note:** `init` and `commit-cut` run the detected verification command in a shell. Inspect the command via `scan` first and never run `provedead` on untrusted repositories.

## 5. Team CI (GitHub Action)

Add [action.yml](./action.yml) to any pull-request workflow to upload scan reports and maintain an idempotent PR comment:

```yaml
- uses: zero8-root/provedead@v0.5.1
  with:
    post-pr-comment: 'true'
    upload-artifact: 'true'
    fail-on-dead: 'false'
```
