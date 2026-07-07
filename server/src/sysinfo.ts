/**
 * System introspection: hardware specs, local provider detection, and model
 * suitability ("can my PC run this?"). Ported from ~/langgraph-local/sysinfo.py.
 *
 * Sizing heuristic (GGUF Q4_K_M rule of thumb): the model file size is roughly
 * the RAM needed for weights; add KV-cache overhead for context. We budget for
 * the 32k context this app actually uses, so overhead is higher than a chat app.
 */
import os from "node:os";
import fs from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { loadSettings } from "./config.js";

const exec = promisify(execFile);

const KV_OVERHEAD_GB = 3.0; // context/KV cache headroom at num_ctx 32768
const OS_RESERVE_GB = 3.0; // keep this much RAM for the OS/desktop

export interface Gpu {
  name: string;
  vramTotalGb: number | null;
  vramFreeGb: number | null;
  vendor: string;
}

export interface Hardware {
  cpu: string;
  cores: number;
  ramTotalGb: number;
  ramAvailableGb: number;
  gpu: Gpu | null;
  os: string;
  inDocker: boolean;
}

async function run(cmd: string, args: string[]): Promise<string> {
  try {
    const { stdout } = await exec(cmd, args, { timeout: 5000 });
    return stdout.trim();
  } catch {
    return "";
  }
}

export async function hardware(): Promise<Hardware> {
  const cpus = os.cpus();
  let ramTotal = os.totalmem() / 1e9;
  let ramAvail = os.freemem() / 1e9;
  // /proc/meminfo MemAvailable is far more realistic than freemem on Linux
  try {
    const meminfo = fs.readFileSync("/proc/meminfo", "utf8");
    const grab = (k: string) => {
      const m = meminfo.match(new RegExp(`${k}:\\s+(\\d+)`));
      return m ? (parseInt(m[1], 10) * 1024) / 1e9 : null;
    };
    ramTotal = grab("MemTotal") ?? ramTotal;
    ramAvail = grab("MemAvailable") ?? ramAvail;
  } catch {
    /* non-linux */
  }

  let gpu: Gpu | null = null;
  const smi = await run("nvidia-smi", ["--query-gpu=name,memory.total,memory.free", "--format=csv,noheader,nounits"]);
  if (smi) {
    const parts = smi.split("\n")[0].split(",").map((p) => p.trim());
    if (parts.length >= 3) {
      gpu = {
        name: parts[0],
        vramTotalGb: Math.round((parseInt(parts[1], 10) / 1024) * 10) / 10,
        vramFreeGb: Math.round((parseInt(parts[2], 10) / 1024) * 10) / 10,
        vendor: "nvidia",
      };
    }
  }
  if (!gpu) {
    const lspci = await run("lspci", []);
    const m = lspci.match(/(?:VGA|3D).*?:\s*(.+)/);
    if (m) gpu = { name: m[1].trim(), vramTotalGb: null, vramFreeGb: null, vendor: "unknown" };
  }

  return {
    cpu: cpus[0]?.model ?? "unknown",
    cores: cpus.length || 1,
    ramTotalGb: Math.round(ramTotal * 10) / 10,
    ramAvailableGb: Math.round(ramAvail * 10) / 10,
    gpu,
    os: `${os.type()} ${os.release()}`,
    inDocker: fs.existsSync("/.dockerenv"),
  };
}

// ---------------- provider detection ----------------

export interface ProviderStatus {
  name: string;
  running: boolean;
  url: string | null; // base URL to reach it from THIS process (what settings should use)
  version?: string;
}

async function probe(url: string, path: string, timeoutMs = 2500): Promise<Response | null> {
  try {
    return await fetch(`${url}${path}`, { signal: AbortSignal.timeout(timeoutMs) });
  } catch {
    return null;
  }
}

/** Candidate origins: configured base URL first, then localhost, then the Docker host gateway. */
function candidates(port: number): string[] {
  const s = loadSettings();
  const configured = (() => {
    try {
      const u = new URL(s.baseUrl);
      return u.port === String(port) ? u.origin : null;
    } catch {
      return null;
    }
  })();
  const list = [configured, `http://localhost:${port}`, `http://127.0.0.1:${port}`, `http://host.docker.internal:${port}`, port === 11434 ? "http://ollama:11434" : null];
  return [...new Set(list.filter((x): x is string => !!x))];
}

export async function detectOllama(): Promise<ProviderStatus> {
  for (const origin of candidates(11434)) {
    const res = await probe(origin, "/api/version");
    if (res?.ok) {
      const version = ((await res.json().catch(() => ({}))) as { version?: string }).version;
      return { name: "Ollama", running: true, url: origin, version };
    }
  }
  return { name: "Ollama", running: false, url: null };
}

export async function detectLmStudio(): Promise<ProviderStatus> {
  for (const origin of candidates(1234)) {
    const res = await probe(origin, "/v1/models");
    if (res?.ok) return { name: "LM Studio", running: true, url: origin };
  }
  return { name: "LM Studio", running: false, url: null };
}

// ---------------- model suitability ----------------

export type Verdict = "great" | "ok" | "tight" | "no";

const VERDICT_LABEL: Record<Verdict, string> = {
  great: "Runs great — plenty of headroom",
  ok: "Runs well",
  tight: "Will run, but close to the RAM limit — expect slowdowns",
  no: "Not enough RAM — will not run reliably",
};

function verdict(sizeGb: number, ramTotalGb: number): Verdict {
  const budget = ramTotalGb - OS_RESERVE_GB;
  const need = sizeGb + KV_OVERHEAD_GB;
  if (need <= budget * 0.55) return "great";
  if (need <= budget * 0.8) return "ok";
  if (need <= budget) return "tight";
  return "no";
}

function paramsFromName(name: string): number | null {
  const m = name.toLowerCase().match(/(\d+(?:\.\d+)?)\s*b\b/);
  return m ? parseFloat(m[1]) : null;
}

/** Coder-tuned models beat general models at this workload (docs/05). */
function coderScore(name: string): number {
  const n = name.toLowerCase();
  if (/coder|codestral|devstral|deepseek-coder/.test(n)) return 2;
  if (/embed|vision|guard|rerank/.test(n)) return -1; // not chat-usable here
  return 1;
}

export interface AssessedModel {
  id: string;
  sizeGb: number | null;
  paramsB: number | null;
  verdict: Verdict;
  verdictLabel: string;
  coder: boolean;
  usable: boolean;
}

export function assessInstalled(models: { id: string; sizeBytes?: number }[], hw: Hardware): AssessedModel[] {
  const out = models.map((m) => {
    const sizeGb = m.sizeBytes ? Math.round((m.sizeBytes / 1e9) * 10) / 10 : null;
    const v: Verdict = sizeGb != null ? verdict(sizeGb, hw.ramTotalGb) : "ok";
    const score = coderScore(m.id);
    return {
      id: m.id,
      sizeGb,
      paramsB: paramsFromName(m.id),
      verdict: v,
      verdictLabel: VERDICT_LABEL[v],
      coder: score >= 2,
      usable: score >= 0,
    };
  });
  // best first: usable, runnable, coder-tuned, then larger params
  return out.sort(
    (a, b) =>
      Number(b.usable) - Number(a.usable) ||
      Number(b.verdict !== "no") - Number(a.verdict !== "no") ||
      Number(b.coder) - Number(a.coder) ||
      (b.paramsB ?? 0) - (a.paramsB ?? 0),
  );
}

/** Catalog of pull-able coder models by approximate Q4 download size. */
const CATALOG: { model: string; sizeGb: number; note: string }[] = [
  { model: "qwen2.5-coder:32b", sizeGb: 20, note: "Best local coding quality; needs a beefy machine" },
  { model: "qwen2.5-coder:14b", sizeGb: 9, note: "Recommended sweet spot for this app" },
  { model: "qwen2.5-coder:7b", sizeGb: 4.7, note: "Works for simple iterative prompts" },
  { model: "qwen2.5-coder:3b", sizeGb: 1.9, note: "Last resort — expect rough edges" },
];

export function suggestions(hw: Hardware) {
  return CATALOG.map((c) => ({
    ...c,
    verdict: verdict(c.sizeGb, hw.ramTotalGb),
    verdictLabel: VERDICT_LABEL[verdict(c.sizeGb, hw.ramTotalGb)],
    pullCmd: hw.inDocker ? `docker exec -it lovable-ollama ollama pull ${c.model}` : `ollama pull ${c.model}`,
  }));
}

// ---------------- install guides (adapted from langgraph-local) ----------------

export const INSTALL_GUIDES = {
  ollama: {
    title: "Install Ollama",
    site: "https://ollama.com/download",
    steps: [
      { text: "Linux: install with the official script", cmd: "curl -fsSL https://ollama.com/install.sh | sh" },
      { text: "macOS / Windows: download the installer from ollama.com/download" },
      { text: "Check the server is running (it starts automatically)", cmd: "ollama --version" },
      { text: "Pull a model suited to your hardware — see the suggestions in this wizard" },
      { text: "The API listens on http://localhost:11434. No further configuration needed." },
    ],
  },
  lmstudio: {
    title: "Install LM Studio",
    site: "https://lmstudio.ai/download",
    steps: [
      { text: "Download LM Studio for your OS from lmstudio.ai/download (Linux: AppImage)" },
      { text: "Linux: make it executable and run it", cmd: "chmod +x LM-Studio-*.AppImage && ./LM-Studio-*.AppImage" },
      { text: "In the app: Discover tab → download a model (search 'qwen2.5 coder')" },
      { text: "Set the model's Context Length to 32768 in its settings (important!)" },
      { text: "Start the local server: Developer tab → Start Server (port 1234)", cmd: "~/.lmstudio/bin/lms server start" },
    ],
  },
  docker: {
    title: "Using the bundled Ollama container",
    site: null,
    steps: [
      { text: "If you started via docker compose, an Ollama service is already included" },
      { text: "Pull a model into it", cmd: "docker exec -it lovable-ollama ollama pull qwen2.5-coder:7b" },
      { text: "To use the host's Ollama instead, set LLM_BASE_URL=http://host.docker.internal:11434/v1" },
    ],
  },
};
