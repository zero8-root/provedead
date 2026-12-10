# Installation

`provedead` follows the open **Agent Skills** (`SKILL.md` + `scripts/` + `references/`) layout and works with any coding agent that supports local skills and Node.js >= 20.

## 1. Install via `skills` CLI (Recommended)

```bash
npx skills add zero8-root/provedead --skill provedead
```

## 2. Manual Installation

### Antigravity / Codex / Universal `.agents`
Copy `skills/provedead/` into your project or global skills directory:

```text
.agents/skills/provedead/
├── SKILL.md
├── scripts/provedead.mjs
└── references/
    ├── never-touch.md
    ├── lang-js-ts.md
    └── lang-python-go-rust.md
```

### Claude Code
Copy `skills/provedead/` into `.claude/skills/provedead/` (project-scoped) or `~/.claude/skills/provedead/` (user-scoped).

### Cursor
Copy `skills/provedead/` into `.agents/skills/provedead/` or reference `AGENTS.md` from your project rules.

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
