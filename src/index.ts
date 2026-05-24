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
 *   Sub-agents run in BACKGROUND — PM calls team_delegate, gets an ID, continues
 *   When sub-agent completes, result is delivered to PM via sendUserMessage
 *   PM can check team_wait for pending results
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
import { AgentManager, type AgentRecord, type AgentStatus } from "./agents/manager";
import type { AgentRunConfig } from "./agents/runner";

// Tools available in team mode (PM agent)
const TEAM_TOOLS = ["read", "write", "bash", "team_delegate", "team_ask_user", "team_wait", "web_search"];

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
    "## How tools work",
    "",
    "- `team_delegate` spawns a sub-agent in BACKGROUND. It returns an agent ID immediately. You do NOT need to wait — the result will be delivered to you automatically when the agent completes.",
    "- `team_wait(agent_id)` checks if an agent has completed. If still running, it returns a status update. You can call it to check progress. But normally you just wait — results arrive automatically.",
    "- `team_ask_user` presents a question to the user and pauses for their response. Use this at milestones ONLY.",
    "- `web_search` searches the web. Use for competitive research.",
    "",
    "## Rules",
    "",
    "- You have NO direct write/edit/bash access. Use `team_delegate` for all code work.",
    "- After delegating a task, you can immediately delegate another task (they run in parallel, up to the concurrency limit).",
    "- When a result arrives, analyze it and decide the next step.",
    "- Use `team_ask_user` at milestones. Do NOT assume user approval.",
    "",
    `Model info: PM uses ${config.default_model}, Product/QA use ${config.cheap_model}, Dev uses ${config.default_model}. Max ${config.max_concurrent} concurrent agents.`,
  ].join("\n");
}

export default function (pi: ExtensionAPI) {
  const config = loadConfig();
  const widget = new TeamWidget();

  const getAbortSignal = (): AbortSignal | undefined => {
    return currentAbortController?.signal;
  };

  let currentAbortController: AbortController | null = null;
  let manager: AgentManager | null = null;

  function ensureManager(): AgentManager {
    if (!manager) {
      manager = new AgentManager(config.max_concurrent!);
    }
    return manager;
  }

  function resetManager() {
    manager = null;
  }

  // ---- Register tools globally (but only active in team sessions) ----

  registerWebSearchTool(pi, config);
  registerDelegateTool(pi, config, ensureManager, getAbortSignal);
  registerAskUserTool(pi);

  // ---- Background agent result delivery ----
  // Watch for tool_result_end to know when a sub-agent finishes,
  // then deliver result to PM as a user message

  const completedIds = new Set<string>();

  pi.on("tool_result_end", (event) => {
    if (event.toolCall?.name !== "team_delegate_end") return;

    const details = (event.result as any)?.details as AgentResultDetails | undefined;
    if (!details) return;

    // Avoid duplicate delivery
    if (completedIds.has(details.id)) return;
    completedIds.add(details.id);

    const resultText = details.output;
    const summary = [
      `[${details.agentName}] completed.`,
      `Status: ${details.isError ? "FAILED" : "OK"} | Turns: ${details.turns}`,
      details.isError ? `Error: ${details.stopReason || "unknown"}` : "",
      "",
      resultText || "(no output)",
    ].filter(Boolean).join("\n");

    // Deliver result as a message to PM in team session
    pi.sendMessage({
      customType: "pi-code-team-result",
      content: `**${details.agentName}** finished (turns: ${details.turns}, tokens: ${details.outputTokens})`,
      display: true,
      details,
    });

    // Also send the actual output as a follow-up user message
    // so PM gets it as input for next turn
    pi.sendUserMessage(summary, { deliverAs: "followUp" });

    // Update widget
    const m = ensureManager();
    updateWidget();
  });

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

        resetManager();
        completedIds.clear();

        const result = await ctx.newSession({
          parentSession: currentSessionFile,
          withSession: async (teamCtx) => {
            // Activate team tools for this session only
            pi.setActiveTools(TEAM_TOOLS);

            // Send PM system prompt as hidden message
            const pmPrompt = buildPmSystemPrompt(config);
            teamCtx.sendMessage({
              customType: "pi-code-team-system",
              content: pmPrompt,
              display: false,
            });

            // Send user requirement
            teamCtx.sendUserMessage(requirement);

            teamCtx.ui.notify("Team session started. PM will analyze and orchestrate...", "info");
          },
        });

        if (result.cancelled) {
          ctx.ui.notify("Team session cancelled", "info");
        }
        return;
      }

      // /team status
      if (subcommand === "status") {
        const records = ensureManager().getAllRecords();
        if (records.length === 0) {
          ctx.ui.notify("No team agents have been run yet.", "info");
          return;
        }
        widget.update(records);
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
        ensureManager().abortAll();
        ctx.ui.setWidget("pi-code-team", undefined);
        ctx.ui.notify("All team agents aborted.", "warning");
        return;
      }

      // /team config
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

  // ---- Widget ----

  function updateWidget() {
    const records = ensureManager().getAllRecords();
    widget.update(records);
  }

  // ---- Abort on shutdown ----

  pi.on("session_shutdown", () => {
    if (currentAbortController) {
      currentAbortController.abort();
    }
    currentAbortController = new AbortController();
  });
}
