/**
 * team_delegate tool — PM's primary tool for dispatching work to team members.
 *
 * The PM agent calls this to spawn team-product, team-dev, or team-qa subprocesses.
 * Runs in foreground mode (PM blocks until agent completes).
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "@earendil-works/pi-ai";
import { Text } from "@earendil-works/pi-tui";
import type { TeamConfig } from "../config";
import { findAgentFile, parseAgentFile, buildAgentTask } from "../agents/context";
import { type AgentRunConfig, runAgent } from "../agents/runner";

const VALID_AGENTS = ["team-product", "team-dev", "team-qa"];

function getModelForAgent(agentName: string, config: TeamConfig, agentModel?: string): string {
  if (agentModel) return agentModel;
  if (agentName === "team-product" || agentName === "team-qa") return config.cheap_model!;
  return config.default_model!;
}

export function registerDelegateTool(pi: ExtensionAPI, config: TeamConfig, abortSignal: () => AbortSignal | undefined) {
  pi.registerTool({
    name: "team_delegate",
    label: "Delegate to Team",
    description: [
      "Delegate a task to a team member agent. This spawns a separate AI agent process.",
      `Valid agents: ${VALID_AGENTS.join(", ")}.`,
      "Use this for all code work, research, and testing. You have no direct code execution tools.",
      "The agent will run to completion and return its output. You should analyze the result.",
    ].join(" "),
    parameters: Type.Object({
      agent: Type.String({ description: `Agent name: ${VALID_AGENTS.join(", ")}` }),
      task: Type.String({ description: "Task description. Be specific and complete." }),
      context: Type.Optional(Type.String({ description: "Context from previous steps to help the agent" })),
      expectOutput: Type.Optional(Type.String({ description: "What you expect the agent to produce" })),
    }),

    async execute(_toolCallId, params, _signal, onUpdate, ctx) {
      const agentName = String(params.agent).trim();
      if (!VALID_AGENTS.includes(agentName)) {
        return {
          content: [{ type: "text", text: `Unknown agent: "${agentName}". Valid: ${VALID_AGENTS.join(", ")}` }],
          isError: true,
        };
      }

      // Find agent definition
      const agentFile = findAgentFile(agentName);
      if (!agentFile) {
        return {
          content: [{ type: "text", text: `Agent file not found for "${agentName}". Expected at ~/.pi/agents/${agentName}.md` }],
          isError: true,
        };
      }

      const agentDef = parseAgentFile(agentFile);
      if (!agentDef) {
        return {
          content: [{ type: "text", text: `Failed to parse agent file: ${agentFile}` }],
          isError: true,
        };
      }

      const task = buildAgentTask({
        task: String(params.task),
        context: params.context ? String(params.context) : undefined,
        expectOutput: params.expectOutput ? String(params.expectOutput) : undefined,
      });

      const model = getModelForAgent(agentName, config, agentDef.model);

      const runConfig: AgentRunConfig = {
        agentName: agentName,
        agentSystemPrompt: agentDef.systemPrompt,
        task,
        model,
        tools: agentDef.tools,
        cwd: ctx.cwd,
        timeoutMs: config.agent_timeout_minutes! * 60 * 1000,
        signal: abortSignal(),
      };

      if (onUpdate) {
        onUpdate({ content: [{ type: "text", text: `Starting ${agentName}...` }] });
      }

      const result = await runAgent(runConfig);

      const summary = [
        `Agent: **${agentName}**`,
        `Status: ${result.exitCode === 0 ? "completed" : `failed (exit ${result.exitCode})`}`,
        result.stopReason ? `Stop reason: ${result.stopReason}` : "",
        `Turns: ${result.turns} | Input: ${result.inputTokens} tokens | Output: ${result.outputTokens} tokens | Cost: $${result.cost.toFixed(4)}`,
        result.errorMessage ? `\nError: ${result.errorMessage}` : "",
        "",
        result.output || "(no output)",
      ].filter(Boolean).join("\n");

      return {
        content: [{ type: "text", text: summary }],
        isError: result.exitCode !== 0,
      };
    },

    renderCall(args, theme) {
      const agent = String(args.agent || "...");
      const preview = String(args.task || "...").slice(0, 60);
      return new Text(
        theme.fg("toolTitle", theme.bold("team ")) +
        theme.fg("accent", agent) +
        theme.fg("dim", ` ${preview}`),
        0, 0,
      );
    },

    renderResult(result, { expanded }, theme) {
      const text = result.content[0]?.type === "text" ? result.content[0].text : "(no output)";
      if (expanded) {
        return new Text(text, 0, 0);
      }
      const preview = text.split("\n").slice(0, 5).join("\n");
      const hasMore = text.split("\n").length > 5;
      return new Text(
        preview + (hasMore ? `\n${theme.fg("muted", "(Ctrl+O to expand)")}` : ""),
        0, 0,
      );
    },
  });
}
