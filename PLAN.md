# pi-code-team — Development Plan

## Overview

`pi-code-team` is a Pi extension that brings an AI-powered development team into your terminal. One prompt, four agents: PM, Product, Dev, QA. The PM agent orchestrates the team, asks you for milestones confirmations, and delivers working software.

**Zero extra installs.** Web search, agent spawning, everything is bundled. Just `pi install npm:pi-code-team` and you have a team.

---

## Architecture

```
User: "我要一个医疗系统"
  │
  ▼
┌──────────────────────────────────────────────────────┐
│  Main Pi Process (user-facing)                       │
│                                                      │
│  ┌─ PM Agent (LLM in main process) ──────────────┐  │
│  │  Role: 研发项目经理                              │  │
│  │  Tools:                                         │  │
│  │    delegate_to_team  — 调度 Product/Dev/QA      │  │
│  │    ask_user          — 里程碑确认               │  │
│  │    web_search         — 竞品调研                 │  │
│  │    read / write      — 写需求文档               │  │
│  │    Progress Widget   — 显示团队进度             │  │
│  └────────────────────────────────────────────────┘  │
│         │              │              │               │
│         ▼              ▼              ▼               │
│  spawn("pi")    spawn("pi")    spawn("pi")           │
│  ┌──────────┐ ┌──────────┐ ┌──────────┐             │
│  │ Product  │ │   Dev    │ │   QA     │             │
│  │ Agent    │ │  Agent   │ │  Agent   │             │
│  │          │ │          │ │          │             │
│  │ Tools:   │ │ Tools:   │ │ Tools:   │             │
│  │ web_     │ │ read     │ │ bash     │             │
│  │ search   │ │ write    │ │ read     │             │
│  │ web_     │ │ edit     │ │ grep     │             │
│  │ fetch    │ │ bash     │ │ web_     │             │
│  │ read     │ │ grep     │ │ fetch    │             │
│  │ write    │ │ find     │ │          │             │
│  │          │ │          │ │          │             │
│  │ Output:  │ │ Output:  │ │ Output:  │             │
│  │ PRD.md   │ │ Codebase │ │ Report   │             │
│  └──────────┘ └──────────┘ └──────────┘             │
└──────────────────────────────────────────────────────┘
```

### PM is the Orchestrator

Unlike existing packages (`taskplane`, `@gotgenes/pi-subagents`) where orchestration is **declarative** (YAML config or fixed chain/parallel), `pi-code-team`'s orchestration is **LLM-driven**. The PM agent:

1. Decides which agent to call next based on current project state
2. Decides what context to pass (summarizes previous output, extracts key decisions)
3. Decides when to ask the user for milestone confirmation
4. Can re-dispatch Dev after QA finds bugs (no fixed chain)

### Agent Communication

**PM → Sub-agent**: Context is injected into the spawned `pi` process via `--message` / `--append-system-prompt`

**Sub-agent → PM**: Result is captured from the `pi` process stdout (JSONL events), PM reads the final output

**QA → PM → Dev loop**: QA's output includes bug reports. PM reads them, decides if Dev needs to re-run, and spawns Dev with the bug context.

---

## File Structure

```
pi-code-team/
├── package.json
├── README.md
├── tsconfig.json
├── src/
│   ├── index.ts              # extension entry point
│   ├── config.ts             # config loading (env + ~/.pi-code-team/config.json)
│   ├── tools/
│   │   ├── delegate-team.ts  # delegate_to_team tool (PM tool)
│   │   ├── ask-user.ts       # ask_user tool (PM tool)
│   │   └── web-search.ts     # web_search tool (bundled, Brave API)
│   ├── agents/
│   │   ├── runner.ts         # spawn pi subprocess, capture output
│   │   ├── manager.ts        # agent lifecycle (queued → running → done)
│   │   └── context.ts        # context builder for sub-agents
│   ├── prompts/
│   │   ├── team-pm.md        # PM system prompt template
│   │   ├── team-product.md   # Product agent system prompt
│   │   ├── team-dev.md       # Dev agent system prompt
│   │   └── team-qa.md        # QA agent system prompt
│   └── ui/
│       ├── widget.ts         # progress widget (agent status list)
│       └── renderer.ts       # custom message renderer
├── agents/                    # install target: ~/.pi/agents/
│   ├── team-pm.md
│   ├── team-product.md
│   ├── team-dev.md
│   └── team-qa.md
└── skills/                    # optional: pi-code-team skill for project setup
    └── pi-code-team.md
```

---

## Implementation Steps

### Step 1: Project Scaffold

- `package.json` with `pi` field pointing to `./src/index.ts`
- `tsconfig.json` (same pattern as pi-dictate)
- Agent `.md` files with frontmatter (`name`, `description`, `tools`, `model`)

### Step 2: Web Search (Bundled)

**No external install.** Implementation:

```typescript
// src/tools/web-search.ts
// Uses Brave Search API (free tier: 2000 queries/month)
// Environment variable: BRAVE_API_KEY
// Falls back to a self-hosted SearXNG endpoint if configured

async function webSearch(query: string, count: number): Promise<SearchResult[]>
```

- Registered as `web_search` tool via `pi.registerTool()`
- Available to both PM and Product agents
- If no API key configured, tool returns a helpful error explaining setup

### Step 3: Agent Runner

Borrow from `@gotgenes/pi-subagents`'s `agent-runner.ts` and pi's built-in `subagent/index.ts`:

```typescript
// src/agents/runner.ts
// Spawns "pi --mode json -p --no-session --model <model> --tools <tools> --append-system-prompt <prompt>"

interface RunnerResult {
  output: string;
  messages: Message[];
  usage: UsageStats;
  exitCode: number;
}

async function runAgent(config: AgentRunConfig): Promise<RunnerResult>
```

Key differences from existing subagent:
- Supports structured context injection (PM decides what to pass)
- Supports `--message` for initial task + `--append-system-prompt` for role
- Streaming output captured via JSONL events (same as pi-dictate + subagent)

### Step 4: Agent Manager

Borrow from `@gotgenes/pi-subagents`'s `AgentManager`:

```
Agent Lifecycle:
  queued → running → completed / error / aborted

Max concurrency: 2 (configurable via PI_TEAM_MAX_CONCURRENT)
- PM agent is always "running" (it's the main process)
- Product/Dev/QA share concurrency pool
```

### Step 5: Progress Widget

Borrow from `@gotgenes/pi-subagents`'s `AgentWidget`:

```
┌─ Team Progress ──────────────────┐
│ ✓ Product   PRD written          │
│ ✓ Dev       API implemented      │
│ ⏳ QA       Testing...           │
│ ○ PM        Waiting for QA       │
└──────────────────────────────────┘
```

Displayed via `ctx.ui.setWidget("pi-code-team", lines)`.

### Step 6: `ask_user` Tool

PM tool for milestone confirmation:

```typescript
// Uses ctx.ui.confirm() (same as pi-dictate's dictation confirmation)
// PM calls: ask_user({ question: "功能规划如上，确认后开始开发？", options: ["确认", "修改"] })
```

When PM calls `ask_user`:
1. Pi editor shows a formatted prompt
2. User types response (or picks option)
3. Response fed back to PM as tool result

### Step 7: `delegate_to_team` Tool

PM tool for dispatching work:

```typescript
delegate_to_team({
  agent: "product" | "dev" | "qa",
  task: "Design the database schema for patient records",
  context: "Previous decisions: using PostgreSQL, HIPAA compliance required",
  expectOutput: "A schema.sql file and a schema-design.md document"
})
```

PM decides:
- Which agent
- What task description
- What context from previous steps to pass
- What output format to expect

### Step 8: System Prompts

**PM Agent** (`agents/team-pm.md`):
```
你是研发项目经理。用户给你一个需求，你组织团队交付。
工作流程：
1. 用户给出需求 → 你调用 Product agent 做需求分析
2. Product 产出 PRD → 你调用 ask_user 确认方向
3. 用户确认 → 你调用 Dev agent 实现
4. Dev 完成 → 你调用 QA agent 测试
5. QA 通过 → 你调用 ask_user 验收
6. QA 发现问题 → 你分析问题，决定是否重新调度 Dev

你始终控制进度。每次 agent 完成，你评估结果，决定下一步。
你可以在任何时候调 ask_user 让用户做决策。
```

**Product Agent** (`agents/team-product.md`):
```
你是产品经理。分析用户需求，产出详细的产品定义文档。
职责：
1. 理解用户需求的核心问题
2. web_search 调研竞品
3. web_fetch 读取竞品页面
4. 输出 PRD：功能清单、用户流程、交互细节、技术约束

输出格式：markdown 文档，包含功能概述、功能清单、竞品分析、用户流程
```

**Dev Agent** (`agents/team-dev.md`):
```
你是全栈研发工程师。根据 PRD 实现完整项目。
职责：
1. 创建项目结构
2. 实现所有功能
3. 写单元测试
4. 确保代码可运行

有完整的 read/write/edit/bash/grep/find 权限。
```

**QA Agent** (`agents/team-qa.md`):
```
你是测试工程师。对研发产出进行质量把关。
职责：
1. 阅读 PRD 和代码
2. 运行项目，执行功能测试
3. 发现问题 → 输出 bug report（严重程度、复现步骤）
4. 回归测试
```

### Step 9: Integration & Polish

- `pi.install` npm lifecycle hook: copy agent `.md` files to `~/.pi/agents/`
- Config: `~/.pi-code-team/config.json` (default model per role, max concurrency)
- `/team-status` command: show current progress
- `/team-abort` command: stop all running agents
- Integration with `pi-ds-thinking-compact` (thinking compression works on sub-agents too)

---

## What We Borrow From Existing Packages (with Code References)

### 1. pi built-in subagent (`packages/coding-agent/examples/extensions/subagent/index.ts`)

**Key file**: `subagent/index.ts` (~1000 lines)

**Patterns we copy directly**:

```typescript
// Line ~850-870: spawn("pi" ...) with JSONL event stream parsing
const proc = spawn(invocation.command, invocation.args, {
  cwd: cwd ?? defaultCwd,
  shell: false,
  stdio: ["ignore", "pipe", "pipe"],
});
let buffer = "";
const processLine = (line: string) => {
  if (!line.trim()) return;
  let event: any;
  try { event = JSON.parse(line); } catch { return; }
  // Capture message_end and tool_result_end events
  if (event.type === "message_end" && event.message) { ... }
  if (event.type === "tool_result_end" && event.message) { ... }
};
proc.stdout.on("data", (data) => {
  buffer += data.toString();
  const lines = buffer.split("\n");
  buffer = lines.pop() || "";
  for (const line of lines) processLine(line);
});
```

```typescript
// Line ~140-150: Pi invocation resolution (handles bun binary vs node)
function getPiInvocation(args: string[]): { command: string; args: string[] } {
  const currentScript = process.argv[1];
  const isBunVirtualScript = currentScript?.startsWith("/$bunfs/root/");
  if (currentScript && !isBunVirtualScript && fs.existsSync(currentScript)) {
    return { command: process.execPath, args: [currentScript, ...args] };
  }
  const execName = path.basename(process.execPath).toLowerCase();
  const isGenericRuntime = /^(node|bun)(\.exe)?$/.test(execName);
  if (!isGenericRuntime) return { command: process.execPath, args };
  return { command: "pi", args };
}
```

```typescript
// Line ~188-200: System prompt injection via temp file
const tmp = await writePromptToTempFile(agent.name, agent.systemPrompt);
args.push("--append-system-prompt", tmp.filePath);
args.push(`Task: ${task}`);  // Task as message, not as arg
```

```typescript
// Line ~60-70: Concurrency limiter pattern
async function mapWithConcurrencyLimit<TIn, TOut>(
  items: TIn[], concurrency: number, fn: (item: TIn, idx: number) => Promise<TOut>
): Promise<TOut[]> {
  if (items.length === 0) return [];
  const limit = Math.max(1, Math.min(concurrency, items.length));
  const results: TOut[] = new Array(items.length);
  let nextIndex = 0;
  const workers = new Array(limit).fill(null).map(async () => {
    while (true) {
      const current = nextIndex++;
      if (current >= items.length) return;
      results[current] = await fn(items[current], current);
    }
  });
  await Promise.all(workers);
  return results;
}
```

### 2. @gotgenes/pi-subagents (installed at `/tmp/pi-subagents/`)

**Key files**:
- `src/lifecycle/agent-manager.ts` — Agent lifecycle (queued → running → done)
- `src/lifecycle/agent-runner.ts` — Session creation + execution engine
- `src/ui/agent-widget.ts` — Progress widget renderer
- `src/tools/agent-tool.ts` — `Agent` tool definition (LLM-callable)
- `src/tools/background-spawner.ts` — Background agent execution
- `src/tools/foreground-runner.ts` — Foreground (blocking) agent execution

**Pattern: Agent Lifecycle Manager** (`agent-manager.ts` lines 1-80):

```typescript
// States: queued → running → completed / error / aborted / stopped
// Background agents limited by concurrency (default 4)
// Excess agents are queued and auto-started as running agents complete

export interface AgentManagerOptions {
  runner: AgentRunner;
  registry: AgentTypeRegistry;
  getMaxConcurrent?: () => number;     // from SettingsManager
  observer?: AgentManagerObserver;       // event callbacks
}

export interface AgentManagerObserver {
  onAgentStarted(record: AgentRecord): void;
  onAgentCompleted(record: AgentRecord): void;
}

// Key spawn interface (lines 52-60):
export interface AgentSpawnConfig {
  description: string;
  model?: Model<any>;
  maxTurns?: number;
  isBackground?: boolean;     // false = foreground (blocks PM)
  signal?: AbortSignal;       // parent abort → child abort
  isolation?: IsolationMode;  // "worktree" for git isolation
}
```

**Pattern: Agent Runner's Session Assembly** (`agent-runner.ts` lines 1-80):

```typescript
// Excluded tools (sub-agents don't get the extension's own tools):
const EXCLUDED_TOOL_NAMES = ["Agent", "get_subagent_result", "steer_subagent"];

// Ours: ["delegate_to_team", "ask_user", "pi_team_status"]

function filterActiveTools(
  activeTools: string[],
  toolNames: string[],
  extensions: boolean | string[],
  disallowedSet: Set<string> | undefined,
): string[] {
  if (extensions === false) {
    if (!disallowedSet) return activeTools;
    return activeTools.filter((t) => !disallowedSet.has(t));
  }
  // Filter out extension's own tools from sub-agents
  return activeTools.filter((t) => {
    if (EXCLUDED_TOOL_NAMES.includes(t)) return false;
    if (disallowedSet?.has(t)) return false;
    // ...
  });
}
```

**Pattern: Agent Tool Definition** (`agent-tool.ts` lines 1-80):

```typescript
// LLM-callable tool with background/foreground modes
// Parameters: { type, prompt, background, model, maxTurns, ... }
// Returns: agent ID (background) or result text (foreground)

export function createAgentTool({ manager, widget, ... }: AgentToolDeps) {
  // Tool definition:
  //   name: "Agent"
  //   parameters: TypeBox schema
  //   execute: spawn or spawnAndWait
  //   renderCall: show agent name + type
  //   renderResult: show agent output + usage stats
}
```

**Pattern: Widget** (`agent-widget.ts`):

```typescript
// Displayed via ctx.ui.setWidget("pi-code-team", lines)
// Each line: [icon] [agent-name] [status] [output-preview]
// Icons: ⏳ running, ✓ done, ✗ error, ○ queued
// Auto-refreshes via manager observer callbacks
```

### 3. taskplane (installed at `/tmp/taskplane/`)

**Key files**:
- `extensions/taskplane/agent-bridge-extension.ts` — IPC mailbox for agent communication
- `extensions/taskplane/agent-host.ts` — RPC-based agent hosting
- `extensions/taskplane/extension.ts` — Main orchestrator extension (~5900 lines!)

**Pattern: Mailbox IPC** (`agent-bridge-extension.ts` lines 1-80):

```typescript
// Agents communicate via file-based mailbox:
// .pi/mailbox/{batchId}/{agentId}/outbox/  ← agent writes here
// Supervisor polls outbox, moves to inbox/

// Tools registered by bridge extension:
const ENGINE_BRIDGE_TOOLS = [
  "review_step",
  "notify_supervisor",
  "escalate_to_supervisor",
  "request_segment_expansion",
];

// For pi-code-team, we DON'T need this complexity.
// PM reads sub-agent output directly from spawn result.
// QA→PM→Dev communication is: PM reads QA output, decides to re-spawn Dev.
```

**What we DO borrow from taskplane**:
- RPC mode (`pi --mode rpc`) for cleaner JSONL event parsing (vs subagent's `--mode json`)
- Agent host pattern: `spawn()` with `shell: false`, direct pipe, no terminal session
- Outbox directory naming convention (for log files)

### 4. pi-dictate (our own package, `/Users/kelly/Desktop/projects/pi-dictate/`)

**Key files**:
- `src/config.ts` — Config loading with env override
- `src/index.ts` — Extension entry point pattern

**Pattern: Config + Env Override** (`config.ts`):

```typescript
// Load from ~/.pi-dictate/config.json
// Override with PI_DICTATE_* env vars
// Same pattern for pi-code-team: ~/.pi-code-team/config.json + PI_TEAM_* env vars
function loadConfig(): Config {
  const fileConfig = readConfigFile(CONFIG_PATH);
  return {
    stt: {
      endpoint: process.env.PI_DICTATE_ENDPOINT || fileConfig.stt?.endpoint || "http://127.0.0.1:10301",
      model: process.env.PI_DICTATE_MODEL || fileConfig.stt?.model || "ggml-base",
    },
    // ...
  };
}
```

### 5. pi package.json pattern

**How Pi discovers extensions** (from taskplane's package.json):

```json
{
  "pi": {
    "extensions": ["./extensions/task-orchestrator.ts"],
    "skills": ["./skills"]
  }
}
```

**How pi-agent-browser-native bundles tools with install hook**:

```json
{
  "scripts": {
    "postinstall": "node scripts/install.js"
  }
}
```

For pi-code-team, the install hook copies agent `.md` files to `~/.pi/agents/`:

```javascript
// scripts/install.js
const fs = require('fs');
const path = require('path');
const home = require('os').homedir();
const agentsDir = path.join(home, '.pi', 'agents');
fs.mkdirSync(agentsDir, { recursive: true });
const src = path.join(__dirname, '..', 'agents');
for (const file of fs.readdirSync(src)) {
  if (file.endsWith('.md')) {
    fs.copyFileSync(path.join(src, file), path.join(agentsDir, file));
  }
}
```

## What Makes pi-code-team Different

| Feature | taskplane | @gotgenes/pi-subagents | pi-code-team |
|---|---|---|---|
| Orchestration | Declarative (YAML) | LLM calls subagent tool | **LLM PM agent decides** |
| User interaction | None during batch | None | **ask_user at milestones** |
| Role specialization | Worker/Reviewer | Custom agents | **PM/Product/Dev/QA** |
| Web research | None | None | **Bundled web_search** |
| Context passing | Fixed (file-based) | Fixed (task string) | **PM decides what to pass** |
| Error recovery | Retry/review | Retry | **PM re-dispatches Dev** |

---

## Risks & Mitigations

| Risk | Mitigation |
|---|---|
| PM agent goes off-track | PM system prompt is strict; ask_user checkpoints keep user in control |
| Sub-agent infinite loops | Timeout per agent invocation; `/team-abort` kills all |
| Token costs (multiple LLM calls) | PM uses cheap model (Flash), Dev uses Pro; displayed in widget |
| web_search API key required | Brave Search free tier (2000/mo); clear error message with setup link |
| Agent .md files overwritten on update | `pi.install --force` flag; backup existing customizations |

---

## Timeline Estimate

- Step 1-3 (scaffold + web_search + runner): ~2 hours
- Step 4-5 (manager + widget): ~1.5 hours
- Step 6-7 (ask_user + delegate): ~1.5 hours
- Step 8 (prompts): ~1 hour
- Step 9 (integration): ~1 hour

**Total: ~7 hours**
