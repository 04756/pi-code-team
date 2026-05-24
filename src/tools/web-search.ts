/**
 * web_search tool — bundled Brave Search API client.
 *
 * No external install needed. Requires BRAVE_API_KEY env var
 * or brave_api_key in ~/.pi-team/config.json.
 *
 * Free tier: 2000 queries/month.
 * Get key: https://brave.com/search/api/
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "@earendil-works/pi-ai";
import type { TeamConfig } from "../config";

function buildUrl(params: URLSearchParams): string {
  return `https://api.search.brave.com/res/v1/web/search?${params.toString()}`;
}

interface BraveWebResult {
  title: string;
  url: string;
  description: string;
}

interface BraveSearchResponse {
  web?: {
    results?: BraveWebResult[];
  };
}

export function registerWebSearchTool(pi: ExtensionAPI, config: TeamConfig) {
  pi.registerTool({
    name: "web_search",
    label: "Web Search",
    description: [
      "Search the web using Brave Search API.",
      "Returns titles, URLs, and descriptions for matching results.",
      "Use this to research competitors, industry standards, or technical documentation.",
    ].join(" "),
    parameters: Type.Object({
      query: Type.String({ description: "Search query" }),
      count: Type.Optional(Type.Number({ description: "Number of results (1-10, default 5)", default: 5 })),
    }),

    async execute(_toolCallId, params, signal) {
      const apiKey = config.brave_api_key || process.env.BRAVE_API_KEY;
      if (!apiKey) {
        return {
          content: [{
            type: "text",
            text: [
              "Web search is not configured.",
              "",
              "To enable web search, get a free API key at:",
              "  https://brave.com/search/api/",
              "",
              "Then either:",
              "  1. Set environment variable: export BRAVE_API_KEY=your-key",
              "  2. Or run: /team-config set brave_api_key your-key",
            ].join("\n"),
          }],
          isError: true,
        };
      }

      const query = String(params.query);
      const count = Math.min(Math.max(Number(params.count) || 5, 1), 10);

      const url = buildUrl(new URLSearchParams({ q: query, count: String(count) }));

      try {
        const controller = new AbortController();
        if (signal) {
          signal.addEventListener("abort", () => controller.abort(), { once: true });
        }

        const response = await fetch(url, {
          headers: {
            "Accept": "application/json",
            "Accept-Encoding": "gzip",
            "X-Subscription-Token": apiKey,
          },
          signal: controller.signal,
        });

        if (!response.ok) {
          const body = await response.text().catch(() => "");
          return {
            content: [{ type: "text", text: `Search failed (HTTP ${response.status}): ${body.slice(0, 200)}` }],
            isError: true,
          };
        }

        const data: BraveSearchResponse = await response.json();
        const results = data.web?.results ?? [];

        if (results.length === 0) {
          return {
            content: [{ type: "text", text: `No results found for: ${query}` }],
          };
        }

        const formatted = results
          .map((r, i) => `${i + 1}. **${r.title}**\n   ${r.url}\n   ${r.description}`)
          .join("\n\n");

        return {
          content: [{ type: "text", text: `Search results for "${query}":\n\n${formatted}` }],
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          content: [{ type: "text", text: `Search request failed: ${message}` }],
          isError: true,
        };
      }
    },
  });
}
