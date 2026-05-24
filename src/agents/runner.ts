/**
 * Agent runner — spawns pi subprocesses for team agents.
 *
 * Borrowed from:
 *   - pi built-in subagent (packages/coding-agent/examples/extensions/subagent/index.ts)
 *   - @gotgenes/pi-subagents src/lifecycle/agent-runner.ts
 */

import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import type { Message } from "@earendil-works/pi-ai";
import { withFileMutationQueue } from "@earendil-works/pi-coding-agent";

export interface AgentRunConfig {
  agentName: string;
  agentSystemPrompt: string;
  task: string;
  context?: string;
  model: string;
  tools: string[];
  cwd: string;
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface AgentRunResult {
  agentName: string;
  output: string;
  messages: Message[];
  inputTokens: number;
  outputTokens: number;
  cost: number;
  turns: number;
  exitCode: number;
  stopReason?: string;
  errorMessage?: string;
}

/** Resolve the pi binary path. Same logic as built-in subagent. */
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

async function writeTempFile(agentName: string, content: string): Promise<{ dir: string; filePath: string }> {
  const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "pi-team-"));
  const safeName = agentName.replace(/[^\w.-]+/g, "_");
  const filePath = path.join(tmpDir, `prompt-${safeName}.md`);
  await withFileMutationQueue(filePath, async () => {
    await fs.promises.writeFile(filePath, content, { encoding: "utf-8", mode: 0o600 });
  });
  return { dir: tmpDir, filePath };
}

function getFinalOutput(messages: Message[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (msg.role === "assistant") {
      for (const part of msg.content) {
        if (part.type === "text") return part.text;
      }
    }
  }
  return "";
}

export async function runAgent(config: AgentRunConfig): Promise<AgentRunResult> {
  const result: AgentRunResult = {
    agentName: config.agentName,
    output: "",
    messages: [],
    inputTokens: 0,
    outputTokens: 0,
    cost: 0,
    turns: 0,
    exitCode: 0,
  };

  // Build args
  const args: string[] = ["--mode", "json", "-p", "--no-session", "--model", config.model];
  if (config.tools.length > 0) args.push("--tools", config.tools.join(","));

  let tmpDir: string | null = null;

  try {
    // Write system prompt to temp file
    if (config.agentSystemPrompt.trim()) {
      const tmp = await writeTempFile(config.agentName, config.agentSystemPrompt);
      tmpDir = tmp.dir;
      args.push("--append-system-prompt", tmp.filePath);
    }

    // Task with optional context
    let taskText = config.task;
    if (config.context) {
      taskText = `## Context from previous steps\n\n${config.context}\n\n## Your task\n\n${config.task}`;
    }
    args.push(taskText);

    const invocation = getPiInvocation(args);

    const exitCode = await new Promise<number>((resolve) => {
      const proc = spawn(invocation.command, invocation.args, {
        cwd: config.cwd,
        shell: false,
        stdio: ["ignore", "pipe", "pipe"],
      });

      let buffer = "";
      const timeout = setTimeout(() => {
        proc.kill("SIGTERM");
        setTimeout(() => { if (!proc.killed) proc.kill("SIGKILL"); }, 5000);
      }, config.timeoutMs);

      if (config.signal) {
        const onAbort = () => {
          clearTimeout(timeout);
          proc.kill("SIGTERM");
          setTimeout(() => { if (!proc.killed) proc.kill("SIGKILL"); }, 5000);
        };
        if (config.signal.aborted) onAbort();
        else config.signal.addEventListener("abort", onAbort, { once: true });
      }

      const processLine = (line: string) => {
        if (!line.trim()) return;
        let event: any;
        try { event = JSON.parse(line); } catch { return; }

        if (event.type === "message_end" && event.message) {
          const msg = event.message as Message;
          result.messages.push(msg);

          if (msg.role === "assistant") {
            result.turns++;
            if (msg.usage) {
              result.inputTokens += msg.usage.input || 0;
              result.outputTokens += msg.usage.output || 0;
              result.cost += msg.usage.cost?.total || 0;
            }
            if (msg.stopReason) result.stopReason = msg.stopReason;
            if (msg.errorMessage) result.errorMessage = msg.errorMessage;
          }
        }

        if (event.type === "tool_result_end" && event.message) {
          result.messages.push(event.message as Message);
        }
      };

      proc.stdout.on("data", (data) => {
        buffer += data.toString();
        const lines = buffer.split("\n");
        buffer = lines.pop() || "";
        for (const line of lines) processLine(line);
      });

      proc.stderr.on("data", (data) => {
        // stderr is noise from the subprocess, don't clobber output
      });

      proc.on("close", (code) => {
        clearTimeout(timeout);
        if (buffer.trim()) processLine(buffer);
        resolve(code ?? 0);
      });

      proc.on("error", () => {
        clearTimeout(timeout);
        resolve(1);
      });
    });

    result.exitCode = exitCode;
    result.output = getFinalOutput(result.messages);

    return result;
  } finally {
    if (tmpDir) {
      try { fs.rmSync(tmpDir, { recursive: true }); } catch { /* ignore */ }
    }
  }
}
