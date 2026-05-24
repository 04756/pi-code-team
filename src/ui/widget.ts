/**
 * Progress widget — displays team agent status.
 *
 * Borrowed from @gotgenes/pi-subagents src/ui/agent-widget.ts
 */

import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { AgentRecord } from "../agents/manager";

const STATUS_ICONS: Record<string, string> = {
  queued: "○",
  running: "⏳",
  completed: "✓",
  error: "✗",
  aborted: "⊘",
};

const STATUS_COLORS: Record<string, keyof ExtensionContext["ui"]["theme"]["fg"]> = {
  queued: "dim",
  running: "accent",
  completed: "success",
  error: "error",
  aborted: "warning",
};

export class TeamWidget {
  private records: AgentRecord[] = [];

  update(records: AgentRecord[]): void {
    this.records = [...records];
  }

  render(ctx: ExtensionContext): string[] {
    if (this.records.length === 0) return [];

    const theme = ctx.ui.theme;
    const lines: string[] = [];
    lines.push(theme.fg("accent", theme.bold(" Team Progress ")));

    for (const r of this.records) {
      const icon = STATUS_ICONS[r.status] || "?";
      const colorFn = theme.fg[STATUS_COLORS[r.status] || "dim"] ||
        theme.fg.dim;
      const coloredIcon = colorFn(icon);
      const name = theme.fg("accent", r.name);

      let detail = "";
      if (r.status === "completed" && r.result) {
        const preview = r.result.output.slice(0, 50).replace(/\n/g, " ");
        detail = theme.fg("dim", preview ? ` — ${preview}…` : "");
      } else if (r.status === "running") {
        detail = theme.fg("dim", " — running...");
      } else if (r.status === "error") {
        detail = theme.fg("error", " — failed");
      } else if (r.status === "queued") {
        detail = theme.fg("dim", " — queued");
      }

      lines.push(` ${coloredIcon} ${name}${detail}`);
    }

    return lines;
  }
}
