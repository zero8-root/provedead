# Installation

`provedead` follows the open **Agent Skills** (`SKILL.md` + `scripts/` + `references/`) layout and works with any coding agent that supports local skills and Node.js >= 20.

## 1. Install via `skills` CLI (Recommended)

Install the full 3-skill suite (`provedead`, `provedead-scan`, `provedead-diff`):

```bash
npx skills add zero8-root/provedead
```

Or install only the core skill:

```bash
npx skills add zero8-root/provedead --skill provedead
```

### Invocation by Agent

Each agent binds the skill `name` from `SKILL.md` to its native trigger prefix automatically:

| Agent | Full Cleanup | Read-Only Scan | PR / Branch Diff |
| :--- | :---: | :---: | :---: |
| **Claude Code / Antigravity / Cursor** | `/provedead` | `/provedead-scan` | `/provedead-diff` |
| **OpenAI Codex** | `$provedead` | `$provedead-scan` | `$provedead-diff` |
| **Natural prompt (all agents)** | *"clean dead code with provedead"* | *"scan dead code read-only"* | *"prune dead code in this branch diff"* |

## 2. Manual Installation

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

## 3. Standalone Harness Usage (Without Any AI Agent)

You can also run the deterministic git/verification harness directly from any repository:

```bash
# 1. Start isolated session on a clean repo (optionally wipe untracked build dir before every verify)
node /path/to/provedead/skills/provedead/scripts/provedead.mjs init \
  --verify "npm run verify" \
  --clean "dist" \
  --protect "src/billing"

# 2. Delete or edit one dead-code target, then verify & commit atomically
node /path/to/provedead/skills/provedead/scripts/provedead.mjs commit-cut \
  --target "src/utils/date-format.ts" \
  --reason "Unreachable from all package entrypoints"

# 3. Print receipt from real git stats and close session
node /path/to/provedead/skills/provedead/scripts/provedead.mjs receipt --close
```
