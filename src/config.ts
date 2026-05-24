import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";

const CONFIG_DIR = path.join(os.homedir(), ".pi-code-team");
const CONFIG_PATH = path.join(CONFIG_DIR, "config.json");

export interface TeamConfig {
  default_model?: string; // model for PM, Dev (pro-level tasks)
  cheap_model?: string; // model for Product, QA (research/testing)
  max_concurrent?: number; // max parallel sub-agents (default 2)
  agent_timeout_minutes?: number; // timeout per agent invocation (default 15)
  brave_api_key?: string; // Brave Search API key for web_search
}

const DEFAULTS: TeamConfig = {
  default_model: "deepseek/deepseek-v4-pro",
  cheap_model: "deepseek/deepseek-v4-flash",
  max_concurrent: 2,
  agent_timeout_minutes: 15,
};

export function loadConfig(): TeamConfig {
  let fileConfig: Partial<TeamConfig> = {};
  try {
    if (fs.existsSync(CONFIG_PATH)) {
      fileConfig = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf-8"));
    }
  } catch {
    // invalid JSON or read error — use defaults
  }

  return {
    default_model: process.env.PI_CODE_TEAM_DEFAULT_MODEL || fileConfig.default_model || DEFAULTS.default_model,
    cheap_model: process.env.PI_CODE_TEAM_CHEAP_MODEL || fileConfig.cheap_model || DEFAULTS.cheap_model,
    max_concurrent: Number(process.env.PI_CODE_TEAM_MAX_CONCURRENT) || fileConfig.max_concurrent || DEFAULTS.max_concurrent,
    agent_timeout_minutes: Number(process.env.PI_CODE_TEAM_AGENT_TIMEOUT_MINUTES) || fileConfig.agent_timeout_minutes || DEFAULTS.agent_timeout_minutes,
    brave_api_key: process.env.BRAVE_API_KEY || fileConfig.brave_api_key,
  };
}

export function saveConfig(config: TeamConfig): void {
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2));
}

export { CONFIG_DIR, CONFIG_PATH };
