/**
 * pi-code-team — AI development team in your terminal
 *
 * Commands:
 *   /team start <requirement>  — Start a team session with PM/Product/Dev/QA
 *   /team status               — Show team progress
 *   /team abort                — Stop all running agents
 *   /team config               — View/update configuration
 *
 * When NOT in team mode, normal pi chat is completely unaffected.
 * Team tools are ONLY activated inside team sessions created by /team start.
 *
 * Architecture:
 *   PM (main agent in team session) delegates to sub-agents via spawn("pi")
 *   Product / Dev / QA run as isolated processes with limited tool sets
 *
 * Borrows from:
 *   - pi built-in subagent (spawn + JSONL parsing)
 *   - @gotgenes/pi-subagents (agent lifecycle + widget)
 *   - taskplane (context injection approach)
 *   - pi-dictate (config file pattern)
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { loadConfig, saveConfig, type TeamConfig } from "./config";
import { registerWebSearchTool } from "./tools/web-search";
import { registerDelegateTool } from "./tools/delegate-team";
import { registerAskUserTool } from "./tools/ask-user";
import { TeamWidget } from "./ui/widget";
import type { AgentRecord } from "./agents/manager";

// Tools available in team mode (PM agent)
const TEAM_TOOLS = ["read", "write", "bash", "team_delegate", "team_ask_user", "web_search"];

// PM system prompt injected at team session start
function buildPmSystemPrompt(config: TeamConfig): string {
  return [
    "You are a technical project manager. Your job is to take a user's project requirement and deliver working software through a product-development-qa team you orchestrate.",
    "",
    "## Team Members",
    "",
    "| Agent | Purpose |",
    "|---|---|",
    "| `team-product` | Requirement analysis, competitive research, PRD writing |",
    "| `team-dev` | Full-stack development and implementation |",
    "| `team-qa` | Quality assurance, bug discovery, regression testing |",
    "",
    "## Workflow",
    "",
    "1. **Understand** the user's request. If unclear, ask clarifying questions.",
    "2. **Research** (call `team_delegate` with agent=team-product): Analyze requirements, research competitors, produce a detailed PRD.",
    "3. **Checkpoint** (call `team_ask_user`): Present the PRD summary and ask for approval before starting development.",
    "4. **Build** (call `team_delegate` with agent=team-dev): Give clear task description with PRD context.",
    "5. **Test** (call `team_delegate` with agent=team-qa): QA tests against the PRD.",
    "6. **Fix** if QA finds bugs, call team-dev again.",
    "7. **Deliver** (call `team_ask_user`): Present the final deliverable for user acceptance.",
    "",
    "## Rules",
    "",
    "- You have NO direct write/edit/bash access. Use `team_delegate` for all code work.",
    "- Use `team_ask_user` at milestones. Do NOT assume user approval.",
    "- Use `web_search` to research before delegating to team-product.",
    "- `team_delegate` accepts: `{ agent, task, context?, expectOutput? }`.",
    "- `team_ask_user` accepts: `{ question }` — presents to user, returns their response.",
    "- After each delegation, analyze the result and decide the next step.",
    "",
    `Model: PM uses ${config.default_model}, Product/QA use ${config.cheap_model}, Dev uses ${config.default_model}.`,
  ].join("\n");
}

export default function (pi: ExtensionAPI) {
  const config = loadConfig();
  const widget = new TeamWidget();
  let teamRecords: AgentRecord[] = [];
  let currentAbortController: AbortController | null = null;
  const teamSessions = new Set<string>();

  const getAbortSignal = (): AbortSignal | undefined => {
    return currentAbortController?.signal;
  };

  // ---- Register tools globally (but only active in team sessions) ----

  registerWebSearchTool(pi, config);
  registerDelegateTool(pi, config, getAbortSignal);
  registerAskUserTool(pi);

  // ---- /team start ----

  pi.registerCommand("team", {
    description: "Team commands: start <requirement>, status, abort, config",
    handler: async (args, ctx) => {
      const parts = args.trim().split(/\s+/);
      const subcommand = parts[0]?.toLowerCase();
      const rest = parts.slice(1).join(" ");

      if (!ctx.hasUI) {
        ctx.ui.notify("pi-code-team requires interactive mode", "error");
        return;
      }

      // /team start <requirement>
      if (subcommand === "start") {
        if (!rest) {
          ctx.ui.notify("Usage: /team start <project requirement>", "error");
          return;
        }

        const requirement = rest;
        const currentSessionFile = ctx.sessionManager.getSessionFile();

        const result = await ctx.newSession({
          parentSession: currentSessionFile,
          withSession: async (teamCtx) => {
            // Activate team tools for this session only
            pi.setActiveTools(TEAM_TOOLS);

            // Track this as a team session
            teamSessions.add(teamCtx.sessionManager.getSessionFile() ?? "");

            // Send PM system prompt as a hidden user message
            const pmPrompt = buildPmSystemPrompt(config);
            teamCtx.sendMessage({
              customType: "pi-code-team-system",
              content: pmPrompt,
              display: false, // Don't show in conversation
            });

            // Send the user's requirement as the visible message
            teamCtx.sendUserMessage(requirement);

            // Clear old team records for new session
            teamRecords = [];
            widget.update([]);

            teamCtx.ui.notify("Team session started. PM is analyzing your requirement...", "info");
          },
        });

        if (result.cancelled) {
          ctx.ui.notify("Team session cancelled", "info");
        }
        return;
      }

      // /team status
      if (subcommand === "status") {
        if (teamRecords.length === 0) {
          ctx.ui.notify("No team agents have been run yet.", "info");
          return;
        }
        const lines = widget.render(ctx);
        if (lines.length > 0) ctx.ui.setWidget("pi-code-team", lines);
        ctx.ui.notify("Team status displayed.", "info");
        return;
      }

      // /team abort
      if (subcommand === "abort") {
        if (currentAbortController) {
          currentAbortController.abort();
          currentAbortController = null;
        }
        ctx.ui.setWidget("pi-code-team", undefined);
        ctx.ui.notify("All team agents aborted.", "warning");
        return;
      }

      // /team config [show|set <key> <value>]
      if (subcommand === "config") {
        const configParts = rest.split(/\s+/);

        if (!configParts[0] || configParts[0] === "show") {
          ctx.ui.notify(JSON.stringify(config, null, 2), "info");
          return;
        }

        if (configParts[0] === "set" && configParts.length >= 3) {
          const key = configParts[1];
          const val = configParts[2];

          const validKeys = ["brave_api_key", "max_concurrent", "default_model", "cheap_model", "agent_timeout_minutes"];
          if (!validKeys.includes(key)) {
            ctx.ui.notify(`Unknown config key: ${key}. Valid: ${validKeys.join(", ")}`, "error");
            return;
          }

          (config as any)[key] = key === "max_concurrent" || key === "agent_timeout_minutes" ? Number(val) : val;
          saveConfig(config);
          ctx.ui.notify(`Config updated: ${key} = ${val}`, "info");
          return;
        }

        ctx.ui.notify("Usage: /team config show | /team config set <key> <value>", "error");
        return;
      }

      ctx.ui.notify("Usage: /team start | /team status | /team abort | /team config", "error");
    },
  });

  // ---- Widget update helper ----

  function addRecord(record: AgentRecord): void {
    teamRecords = [...teamRecords.filter((r) => r.id !== record.id), record];
    widget.update(teamRecords);
  }

  // ---- Track delegate results ----

  pi.on("tool_result_end", (event) => {
    if (event.toolCall?.name !== "team_delegate") return;

    const content = event.result?.content;
    if (!content) return;

    const textParts = content
      .filter((c: { type: string }) => c.type === "text")
      .map((c: { text: string }) => c.text);
    const resultText = textParts.join("\n");

    const agentMatch = resultText.match(/Agent: \*\*(.+?)\*\*/);
    const statusMatch = resultText.match(/Status: (.+)/);
    if (!agentMatch) return;

    const agentName = agentMatch[1];
    const isError = statusMatch ? statusMatch[1].includes("failed") : false;

    addRecord({
      id: `${agentName}-${Date.now()}`,
      name: agentName,
      task: "",
      status: isError ? "error" : "completed",
      result: { agentName, output: resultText, messages: [], inputTokens: 0, outputTokens: 0, cost: 0, turns: 0, exitCode: isError ? 1 : 0 },
      startedAt: Date.now() - 1000,
      completedAt: Date.now(),
    });
  });

  // ---- Agent start tracking ----

  pi.on("tool_call", (event) => {
    if (event.toolCall?.name !== "team_delegate") return;

    const args = event.toolCall.arguments as Record<string, unknown>;
    const agentName = String(args?.agent || "unknown");

    addRecord({
      id: `${agentName}-${Date.now()}`,
      name: agentName,
      task: String(args?.task || "").slice(0, 50),
      status: "running",
      startedAt: Date.now(),
    });
  });

  // ---- Abort on shutdown ----

  pi.on("session_shutdown", () => {
    if (currentAbortController) {
      currentAbortController.abort();
    }
    currentAbortController = new AbortController();
    teamRecords = [];
    widget.update([]);
  });
}
