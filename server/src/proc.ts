import { spawn, ChildProcess } from "node:child_process";
import net from "node:net";
import path from "node:path";
import { config } from "./config.js";
import { logsFor } from "./logs.js";
import { hub } from "./hub.js";

export type ProjectStatus = "stopped" | "installing" | "starting" | "running" | "crashed";

interface Proc {
  child?: ChildProcess;
  port?: number;
  status: ProjectStatus;
}

const procs = new Map<string, Proc>();

function get(id: string): Proc {
  let p = procs.get(id);
  if (!p) {
    p = { status: "stopped" };
    procs.set(id, p);
  }
  return p;
}

export function statusOf(id: string): { status: ProjectStatus; port?: number } {
  const p = get(id);
  return { status: p.status, port: p.port };
}

export function setStatus(id: string, status: ProjectStatus) {
  get(id).status = status;
  hub.broadcast(id, { type: "project:status", status });
}

async function portFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once("error", () => resolve(false));
    srv.once("listening", () => srv.close(() => resolve(true)));
    srv.listen(port, "127.0.0.1");
  });
}

async function allocatePort(): Promise<number> {
  const [lo, hi] = config.previewPorts;
  const used = new Set([...procs.values()].map((p) => p.port));
  for (let port = lo; port <= hi; port++) {
    if (!used.has(port) && (await portFree(port))) return port;
  }
  throw new Error("No free preview ports");
}

async function waitForHttp(port: number, timeoutMs = 30000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://localhost:${port}/`, { signal: AbortSignal.timeout(1500) });
      if (res.ok) return true;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  return false;
}

export async function startDevServer(id: string, dir: string): Promise<number> {
  const p = get(id);
  if (p.status === "running" && p.port) return p.port;
  await stopDevServer(id);
  const port = p.port ?? (await allocatePort());
  p.port = port;
  setStatus(id, "starting");

  const viteBin = path.join(dir, "node_modules", ".bin", "vite");
  const child = spawn(viteBin, ["--port", String(port), "--strictPort", "--host"], {
    cwd: dir,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, FORCE_COLOR: "0" },
  });
  p.child = child;
  const logs = logsFor(id);
  const onOut = (level: string) => (chunk: Buffer) => {
    for (const line of chunk.toString("utf8").split("\n")) {
      const text = line.trim();
      if (!text) continue;
      logs.push("build", { level, text, ts: Date.now() });
      if (/error/i.test(text)) hub.broadcast(id, { type: "build:error", text });
    }
  };
  child.stdout?.on("data", onOut("info"));
  child.stderr?.on("data", onOut("error"));
  child.on("exit", (code) => {
    if (p.child === child) {
      p.child = undefined;
      setStatus(id, code === 0 || code === null ? "stopped" : "crashed");
    }
  });

  if (await waitForHttp(port)) setStatus(id, "running");
  else if (p.status === "starting") setStatus(id, "crashed");
  return port;
}

export async function stopDevServer(id: string) {
  const p = get(id);
  const child = p.child;
  if (!child?.pid) return;
  p.child = undefined;
  try {
    process.kill(-child.pid, "SIGTERM"); // negative pid = kill the detached group (vite + esbuild)
  } catch {
    try {
      child.kill("SIGTERM");
    } catch {
      /* already gone */
    }
  }
  await new Promise((r) => setTimeout(r, 300));
  setStatus(id, "stopped");
}

export async function restartDevServer(id: string, dir: string) {
  await stopDevServer(id);
  return startDevServer(id, dir);
}

export async function stopAll() {
  await Promise.all([...procs.keys()].map((id) => stopDevServer(id)));
}
