import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, "..", "..");
export const TEMPLATE_DIR = path.join(ROOT, "template");
export const DATA_DIR = path.join(ROOT, "data");
const SETTINGS_FILE = path.join(DATA_DIR, "settings.json");

export interface Settings {
  baseUrl: string;
  apiKey: string;
  model: string;
  temperature: number;
  maxTokens: number;
  numCtx: number;
  /** automatic design-polish iterations after a successful build turn (0 = off) */
  qualityPasses: number;
}

const envDefaults: Settings = {
  baseUrl: process.env.LLM_BASE_URL || "http://localhost:11434/v1",
  apiKey: process.env.LLM_API_KEY || "ollama",
  model: process.env.LLM_MODEL || "qwen2.5-coder:7b",
  temperature: Number(process.env.LLM_TEMPERATURE || 0.2),
  maxTokens: Number(process.env.LLM_MAX_TOKENS || 8192),
  numCtx: Number(process.env.LLM_NUM_CTX || 32768),
  qualityPasses: Number(process.env.LLM_QUALITY_PASSES || 1),
};

export function loadSettings(): Settings {
  try {
    return { ...envDefaults, ...JSON.parse(fs.readFileSync(SETTINGS_FILE, "utf8")) };
  } catch {
    return { ...envDefaults };
  }
}

export function saveSettings(patch: Partial<Settings>): Settings {
  const next = { ...loadSettings(), ...patch };
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(next, null, 2));
  return next;
}

export const config = {
  port: Number(process.env.PORT || 3939),
  workspaceDir: path.resolve(ROOT, process.env.WORKSPACE_DIR || "./workspace"),
  previewPorts: (process.env.PREVIEW_PORT_RANGE || "4100-4199").split("-").map(Number) as [number, number],
  maxIterations: Number(process.env.MAX_AGENT_ITERATIONS || 12),
  autoCommit: (process.env.AUTO_COMMIT || "true") === "true",
};
