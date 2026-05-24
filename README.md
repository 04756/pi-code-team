# pi-code-team

AI development team in your terminal. One prompt, four agents.

```
You: "我要一个医疗系统"
  ↓
PM    → 分析需求，组织团队
  ↓
Product → 竞品调研，写 PRD
  ↓
PM    → "功能规划如上，确认吗？" ← You
  ↓
Dev   → 全栈实现
  ↓
QA    → 测试把关，报 bug
  ↓
PM    → "系统完成，验收？" ← You
```

## Install

```bash
pi install npm:pi-code-team
```

This installs the extension AND copies agent definition files to `~/.pi/agents/`.

Then `/reload` in Pi.

## Setup

### Web Search (optional but recommended)

Product agent needs web search for competitive research.

1. Get a free API key at [brave.com/search/api](https://brave.com/search/api/) (2000 queries/month free)
2. Configure:
   ```bash
   # Option A: env var
   export BRAVE_API_KEY=your-key

   # Option B: config file
   /team-config set brave_api_key your-key
   ```

## Usage

Just tell the PM agent what you want:

```
我要一个医疗预约系统，支持患者注册、医生排班、在线预约和电子病历
```

The PM agent will:
1. Call `team-product` to research and write a PRD
2. Ask you to confirm the plan
3. Call `team-dev` to build the project
4. Call `team-qa` to test it
5. Present the final deliverable

## Commands

| Command | Description |
|---|---|
| `/team-status` | Show team progress widget |
| `/team-abort` | Stop all running agents |
| `/team-config` | Show current configuration |
| `/team-config set <key> <value>` | Update config |

## Configuration

`~/.pi-code-team/config.json` (or env vars):

| Key | Env var | Default | Description |
|---|---|---|---|
| `default_model` | `PI_TEAM_DEFAULT_MODEL` | `deepseek/deepseek-v4-pro` | Model for PM and Dev |
| `cheap_model` | `PI_TEAM_CHEAP_MODEL` | `deepseek/deepseek-v4-flash` | Model for Product and QA |
| `max_concurrent` | `PI_TEAM_MAX_CONCURRENT` | `2` | Max parallel sub-agents |
| `agent_timeout_minutes` | `PI_TEAM_AGENT_TIMEOUT_MINUTES` | `15` | Timeout per agent invocation |
| `brave_api_key` | `BRAVE_API_KEY` | - | Brave Search API key |

## Team Members

### PM (Project Manager)
Orchestrates the team. Analyzes requirements, delegates tasks, checks in with you at milestones.

### Product Manager
Researches competitors, analyzes requirements, writes detailed PRDs. Has `web_search` and `web_fetch` for research.

### Developer
Full-stack implementation. Reads the PRD and builds the complete project.

### QA Engineer
Tests the developer's output against the PRD. Finds bugs, writes detailed reports.

## Architecture

```
Main Pi Process (user-facing)
  ├── PM Agent (LLM in main process)
  │   Tools: team_delegate, team_ask_user, web_search, read, write
  │
  ├── spawn("pi") → Product Agent
  │   Tools: read, write, web_search, web_fetch, bash
  │
  ├── spawn("pi") → Dev Agent
  │   Tools: read, write, edit, bash, grep, find, ls
  │
  └── spawn("pi") → QA Agent
      Tools: read, bash, grep, ls
```

Agent definitions are in `~/.pi/agents/team-*.md` — you can customize system prompts anytime.

## License

MIT
