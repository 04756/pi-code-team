/**
 * team_delegate tool — PM's tool for dispatching background work.
 *
 * Spawns sub-agents in BACKGROUND. Returns immediately with agent ID.
 * When agent completes, result is delivered to PM via sendUserMessage.
 *
 * If PM wants to check status, use team_wait(agent_id).
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "@earendil-works/pi-ai";
import { Text } from "@earendil-works/pi-tui";
import type { TeamConfig } from "../config";
import { findAgentFile, parseAgentFile, buildAgentTask } from "../agents/context";
import type { AgentManager } from "../agents/manager";
import type { AgentRunConfig } from "../agents/runner";

const VALID_AGENTS = ["team-product", "team-dev", "team-qa"];

function getModelForAgent(agentName: string, config: TeamConfig, agentModel?: string): string {
  if (agentModel) return agentModel;
  if (agentName === "team-product" || agentName === "team-qa") return config.cheap_model!;
  return config.default_model!;
}

export interface AgentResultDetails {
  id: string;
  agentName: string;
  output: string;
  isError: boolean;
  turns: number;
  inputTokens: number;
  outputTokens: number;
  cost: number;
  stopReason?: string;
}

export function registerDelegateTool(
  pi: ExtensionAPI,
  config: TeamConfig,
  getManager: () => AgentManager,
  abortSignal: () => AbortSignal | undefined,
) {
  // ---- team_delegate ----
  pi.registerTool({
    name: "team_delegate",
    label: "Delegate to Team",
    description: [
      "Spawn a team agent in the BACKGROUND. Returns immediately with agent ID.",
      "The agent runs asynchronously. When complete, its result will be delivered to you automatically.",
      "You can check status with team_wait(agent_id) if needed.",
      `Valid agents: ${VALID_AGENTS.join(", ")}.`,
      "Use this for all research, development, and testing work.",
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

      const taskText = buildAgentTask({
        task: String(params.task),
        context: params.context ? String(params.context) : undefined,
        expectOutput: params.expectOutput ? String(params.expectOutput) : undefined,
      });

      const model = getModelForAgent(agentName, config, agentDef.model);

      const runConfig: AgentRunConfig = {
        agentName,
        agentSystemPrompt: agentDef.systemPrompt,
        task: taskText,
        model,
        tools: agentDef.tools,
        cwd: ctx.cwd,
        timeoutMs: config.agent_timeout_minutes! * 60 * 1000,
        signal: abortSignal(),
      };

      const manager = getManager();

      // Configure observer to deliver result when agent completes
      const onComplete = (record: typeof manager extends AgentManager ? ReturnType<AgentManager["getRecord"]> : never) => {
        if (!record?.result) return;

        const details: AgentResultDetails = {
          id: record.id,
          agentName: record.name,
          output: record.result.output,
          isError: record.status === "error",
          turns: record.result.turns,
          inputTokens: record.result.inputTokens,
          outputTokens: record.result.outputTokens,
          cost: record.result.cost,
          stopReason: record.result.stopReason,
        };

        // Emit as tool result — index.ts watches tool_result_end for team_delegate_end
        // and delivers result to PM via sendUserMessage
        (pi as any).events?.emit?.("tool_result_end", {
          toolCall: { name: "team_delegate_end", arguments: {} },
          result: {
            content: [{ type: "text", text: details.output }],
            details,
          },
        });
      };

      // Spawn in background — returns immediately
      const record = manager.spawn(runConfig, onComplete);
      if (!record) {
        return {
          content: [{ type: "text", text: `Failed to start ${agentName}` }],
          isError: true,
        };
      }

      if (onUpdate) {
        onUpdate({
          content: [{ type: "text", text: `${agentName} started (id: ${record.id})` }],
        });
      }

      return {
        content: [{
          type: "text",
          text: [
            `**${agentName}** dispatched (id: \`${record.id}\`). Running in background...`,
            "",
            `Task: ${String(params.task).slice(0, 100)}${String(params.task).length > 100 ? "..." : ""}`,
            "",
            "Result will arrive automatically when complete. No need to wait.",
          ].join("\n"),
        }],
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
      if (expanded) return new Text(text, 0, 0);
      const preview = text.split("\n").slice(0, 3).join("\n");
      return new Text(preview, 0, 0);
    },
  });

  // ---- team_wait ----
  pi.registerTool({
    name: "team_wait",
    label: "Wait for Agent",
    description: [
      "Check the status of a background agent.",
      "Returns the agent's current status and result if completed.",
      "You can also just wait — results arrive automatically.",
    ].join(" "),
    parameters: Type.Object({
      agent_id: Type.String({ description: "Agent ID returned by team_delegate" }),
    }),

    async execute(_toolCallId, params) {
      const manager = getManager();
      const record = manager.getRecord(String(params.agent_id));

      if (!record) {
        return {
          content: [{ type: "text", text: `Agent not found: ${params.agent_id}` }],
          isError: true,
        };
      }

      if (record.status === "running" || record.status === "queued") {
        return {
          content: [{ type: "text", text: `**${record.name}** is still ${record.status}...` }],
        };
      }

      if (record.status === "completed" && record.result) {
        return {
          content: [{ type: "text", text: record.result.output || "(no output)" }],
        };
      }

      return {
        content: [{ type: "text", text: `**${record.name}** ${record.status}${record.result?.errorMessage ? `: ${record.result.errorMessage}` : ""}` }],
        isError: record.status === "error",
      };
    },
  });
}
