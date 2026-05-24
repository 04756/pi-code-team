/**
 * team_ask_user tool — PM's tool for checkpoint confirmation with the user.
 *
 * The PM calls this at milestones. It presents a question to the user
 * in the Pi editor and returns their response.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "@earendil-works/pi-ai";
import { Text } from "@earendil-works/pi-tui";

export function registerAskUserTool(pi: ExtensionAPI) {
  pi.registerTool({
    name: "team_ask_user",
    label: "Ask User",
    description: [
      "Ask the user a question and wait for their response.",
      "Use this at project milestones: feature confirmation, go/no-go decisions, design choices.",
      "The user will see your question in the editor and can type their response.",
      "Returns the user's full response text.",
    ].join(" "),
    parameters: Type.Object({
      question: Type.String({ description: "The question to ask the user. Be clear and concise." }),
      options: Type.Optional(Type.Array(Type.String(), { description: "Pre-defined options (optional)" })),
    }),

    async execute(_toolCallId, params, _signal, _onUpdate, ctx: ExtensionContext) {
      if (!ctx.hasUI) {
        return {
          content: [{ type: "text", text: "team_ask_user requires interactive mode" }],
          isError: true,
        };
      }

      const question = String(params.question);
      const options = params.options as string[] | undefined;

      // Build prompt text
      let promptText = question + "\n";
      if (options && options.length > 0) {
        promptText += "\nOptions: " + options.join(", ");
      }

      // Use Pi's editor to get user response
      const response = await ctx.ui.editor("Team PM asks...", promptText);

      if (response === undefined) {
        return {
          content: [{ type: "text", text: "User cancelled the prompt." }],
        };
      }

      // If the user just submitted without changing, use the prompt as response
      const userResponse = response.trim() || promptText.trim();

      return {
        content: [{ type: "text", text: userResponse }],
      };
    },

    renderCall(args, theme) {
      const preview = String(args.question || "...").slice(0, 60);
      return new Text(
        theme.fg("toolTitle", theme.bold("ask ")) +
        theme.fg("warning", preview),
        0, 0,
      );
    },

    renderResult(result, _opts, theme) {
      const text = result.content[0]?.type === "text" ? result.content[0].text : "";
      const preview = text.slice(0, 80);
      return new Text(
        theme.fg("muted", "↩ ") + theme.fg("toolOutput", preview),
        0, 0,
      );
    },
  });
}
