/**
 * pi-code-team — AI development team in your terminal
 *
 * Main extension entry point. Registers:
 *   - team_delegate tool  — PM dispatches work to team members
 *   - team_ask_user tool  — PM asks user for milestone confirmation
 *   - team_status command — Show team progress
 *   - web_search tool     — Competitive research (bundled, no extra install)
 *   - Progress widget     — Real-time agent status display
 *
 * Borrows from:
 *   - pi built-in subagent (packages/coding-agent/examples/extensions/subagent/)
 *   - @gotgenes/pi-subagents (agent lifecycle + widget patterns)
 *   - taskplane (context injection approach)
 *   - pi-dictate (config pattern)
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { loadConfig, saveConfig, type TeamConfig } from "./config";
import { registerWebSearchTool } from "./tools/web-search";
import { registerDelegateTool } from "./tools/delegate-team";
import { registerAskUserTool } from "./tools/ask-user";
import { TeamWidget } from "./ui/widget";
import type { AgentRecord } from "./agents/manager";

export default function (pi: ExtensionAPI) {
  const config = loadConfig();
  const widget = new TeamWidget();
  let teamRecords: AgentRecord[] = [];
  let currentAbortController: AbortController | null = null;

  const getAbortSignal = (): AbortSignal | undefined => {
    return currentAbortController?.signal;
  };

  // ---- Register tools ----

  registerWebSearchTool(pi, config);
  registerDelegateTool(pi, config, getAbortSignal);
  registerAskUserTool(pi);

  // ---- Commands ----

  pi.registerCommand("team-status", {
    description: "Show current team agent status",
    handler: async (_args, ctx) => {
      if (teamRecords.length === 0) {
        ctx.ui.notify("No team agents have been run yet.", "info");
        return;
      }

      const lines = widget.render(ctx);
      if (lines.length === 0) return;

      ctx.ui.setWidget("pi-code-team", lines);
      ctx.ui.notify("Team status widget displayed.", "info");
    },
  });

  pi.registerCommand("team-abort", {
    description: "Abort all running team agents",
    handler: async (_args, ctx) => {
      if (currentAbortController) {
        currentAbortController.abort();
        currentAbortController = null;
      }
      ctx.ui.setWidget("pi-code-team", undefined);
      ctx.ui.notify("All team agents aborted.", "warning");
    },
  });

  pi.registerCommand("team-config", {
    description: "Show or update team configuration",
    handler: async (args, ctx) => {
      const parts = args.trim().split(/\s+/);

      if (parts.length === 0 || parts[0] === "show") {
        ctx.ui.notify(JSON.stringify(config, null, 2), "info");
        return;
      }

      if (parts[0] === "set" && parts.length >= 3) {
        const key = parts[1];
        const value = parts[2];

        if (key === "brave_api_key") {
          (config as any)[key] = value;
        } else if (key === "max_concurrent") {
          config.max_concurrent = Number(value);
        } else if (key === "default_model") {
          config.default_model = value;
        } else if (key === "cheap_model") {
          config.cheap_model = value;
        } else if (key === "agent_timeout_minutes") {
          config.agent_timeout_minutes = Number(value);
        } else {
          ctx.ui.notify(`Unknown config key: ${key}`, "error");
          return;
        }

        saveConfig(config);
        ctx.ui.notify(`Config updated: ${key} = ${value}`, "info");
        return;
      }

      ctx.ui.notify("Usage: /team-config show | /team-config set <key> <value>", "error");
    },
  });

  // ---- Widget update helper ----

  function updateWidget(ctx?: ExtensionContext): void {
    // ctx may not be available during event callbacks,
    // widget renders on next command call or /team-status
    widget.update(teamRecords);
  }

  function addRecord(record: AgentRecord): void {
    teamRecords = [...teamRecords.filter((r) => r.id !== record.id), record];
    updateWidget();
  }

  // ---- Track delegate results to update widget ----

  pi.on("tool_result_end", (event) => {
    if (event.toolCall?.name !== "team_delegate") return;

    // Extract agent name and status from result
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

    const record: AgentRecord = {
      id: `${agentName}-${Date.now()}`,
      name: agentName,
      task: "",
      status: isError ? "error" : "completed",
      result: { agentName, output: resultText, messages: [], inputTokens: 0, outputTokens: 0, cost: 0, turns: 0, exitCode: isError ? 1 : 0 },
      startedAt: Date.now() - 1000,
      completedAt: Date.now(),
    };

    addRecord(record);
  });

  // ---- Agent start tracking ----

  pi.on("tool_call", (event) => {
    if (event.toolCall?.name !== "team_delegate") return;

    const args = event.toolCall.arguments as Record<string, unknown>;
    const agentName = String(args?.agent || "unknown");

    const record: AgentRecord = {
      id: `${agentName}-${Date.now()}`,
      name: agentName,
      task: String(args?.task || "").slice(0, 50),
      status: "running",
      startedAt: Date.now(),
    };

    addRecord(record);
  });

  // ---- Abort on shutdown ----

  pi.on("session_shutdown", () => {
    if (currentAbortController) {
      currentAbortController.abort();
    }
    currentAbortController = new AbortController();
  });

  // ---- Notify on load ----

  // Deferred notification — extension context not available at module load time.
  // The first command call will see the widget via /team-status.
}
