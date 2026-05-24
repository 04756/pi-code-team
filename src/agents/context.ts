/**
 * Context builder for sub-agents.
 *
 * Borrowed from taskplane's approach of rich context injection.
 * PM decides what to pass; this handles formatting.
 */

import * as fs from "node:fs";
import * as path from "node:path";

export interface AgentContext {
  task: string;
  context?: string;
  expectOutput?: string;
}

export function buildAgentTask(agentContext: AgentContext): string {
  const parts: string[] = [];

  if (agentContext.context) {
    parts.push("## Context from previous steps");
    parts.push("");
    parts.push(agentContext.context);
    parts.push("");
  }

  parts.push("## Your task");
  parts.push("");
  parts.push(agentContext.task);

  if (agentContext.expectOutput) {
    parts.push("");
    parts.push("## Expected output");
    parts.push("");
    parts.push(agentContext.expectOutput);
  }

  parts.push("");
  parts.push("Output your result as the final message. Be thorough and complete.");

  return parts.join("\n");
}

/** Find agent markdown files in standard locations. */
export function findAgentFile(agentName: string): string | undefined {
  const home = process.env.HOME || process.env.USERPROFILE || "~";
  const candidates = [
    path.join(home, ".pi", "agents", `${agentName}.md`),
    path.join(process.cwd(), ".pi", "agents", `${agentName}.md`),
    // also try the package's own agents dir (for development)
    path.join(__dirname, "..", "..", "agents", `${agentName}.md`),
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }

  return undefined;
}

/** Parse a markdown agent file with YAML frontmatter. */
export function parseAgentFile(filePath: string): { name: string; description: string; tools: string[]; model?: string; systemPrompt: string } | undefined {
  try {
    const content = fs.readFileSync(filePath, "utf-8");
    return parseAgentContent(content);
  } catch {
    return undefined;
  }
}

export function parseAgentContent(content: string): { name: string; description: string; tools: string[]; model?: string; systemPrompt: string } | undefined {
  const lines = content.split("\n");

  // Parse frontmatter
  if (lines[0]?.trim() !== "---") return undefined;

  const endIndex = lines.slice(1).findIndex((l) => l.trim() === "---");
  if (endIndex === -1) return undefined;

  const frontmatterLines = lines.slice(1, endIndex + 1);
  const frontmatter: Record<string, string> = {};
  for (const line of frontmatterLines) {
    const colonIdx = line.indexOf(":");
    if (colonIdx === -1) continue;
    const key = line.slice(0, colonIdx).trim();
    const value = line.slice(colonIdx + 1).trim();
    if (key && value) frontmatter[key] = value;
  }

  const body = lines.slice(endIndex + 2).join("\n").trim();

  const tools = frontmatter.tools ? frontmatter.tools.split(",").map((t) => t.trim()) : [];

  return {
    name: frontmatter.name || "unknown",
    description: frontmatter.description || "",
    tools,
    model: frontmatter.model,
    systemPrompt: body,
  };
}
