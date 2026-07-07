import Fastify from "fastify";
import { WebSocketServer } from "ws";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { config, loadSettings, saveSettings, DATA_DIR } from "./config.js";
import { hub } from "./hub.js";
import { logsFor } from "./logs.js";
import { listModels, listModelsAt } from "./llm.js";
import * as sysinfo from "./sysinfo.js";
import * as projects from "./projects.js";
import { startDevServer, stopDevServer, stopAll, statusOf } from "./proc.js";
import { runTurn, cancelTurn, isBusy } from "./agent.js";

const app = Fastify({ logger: { level: "warn" } });

// ── projects ─────────────────────────────────────────────────────────────────
app.get("/api/projects", async () => projects.listProjects());

app.post<{ Body: { name: string } }>("/api/projects", async (req, reply) => {
  const name = (req.body?.name || "").trim();
  if (!name) return reply.code(400).send({ error: "name required" });
  try {
    return await projects.createProject(name);
  } catch (e: any) {
    return reply.code(500).send({ error: e.message });
  }
});

app.get<{ Params: { id: string } }>("/api/projects/:id", async (req) => {
  const meta = projects.getMeta(req.params.id);
  const s = statusOf(req.params.id);
  return { ...meta, status: s.status, previewPort: s.port, chat: projects.loadChat(req.params.id), busy: isBusy(req.params.id) };
});

app.delete<{ Params: { id: string } }>("/api/projects/:id", async (req) => {
  await projects.deleteProject(req.params.id);
  return { ok: true };
});

app.post<{ Params: { id: string } }>("/api/projects/:id/start", async (req) => {
  const port = await startDevServer(req.params.id, projects.projectDir(req.params.id));
  return { previewPort: port };
});

app.post<{ Params: { id: string } }>("/api/projects/:id/stop", async (req) => {
  await stopDevServer(req.params.id);
  return { ok: true };
});

// ── files ────────────────────────────────────────────────────────────────────
const SKIP = new Set(["node_modules", ".git", ".lovable", "dist"]);

function fileTree(dir: string, base: string): unknown[] {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => !SKIP.has(e.name))
    .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
    .map((e) => {
      const rel = path.relative(base, path.join(dir, e.name));
      return e.isDirectory() ? { name: e.name, path: rel, children: fileTree(path.join(dir, e.name), base) } : { name: e.name, path: rel };
    });
}

function safe(id: string, rel: string): string {
  const dir = projects.projectDir(id);
  const abs = path.resolve(dir, rel);
  if (!abs.startsWith(dir + path.sep)) throw new Error("bad path");
  return abs;
}

app.get<{ Params: { id: string } }>("/api/projects/:id/files", async (req) => {
  const dir = projects.projectDir(req.params.id);
  return fileTree(dir, dir);
});

app.get<{ Params: { id: string; "*": string } }>("/api/projects/:id/files/*", async (req, reply) => {
  try {
    reply.type("text/plain");
    return await fsp.readFile(safe(req.params.id, req.params["*"]), "utf8");
  } catch {
    return reply.code(404).send("not found");
  }
});

app.put<{ Params: { id: string; "*": string }; Body: { content: string } }>("/api/projects/:id/files/*", async (req) => {
  await fsp.writeFile(safe(req.params.id, req.params["*"]), req.body.content);
  await projects.commit(req.params.id, `manual edit: ${req.params["*"]}`);
  return { ok: true };
});

// ── history ──────────────────────────────────────────────────────────────────
app.get<{ Params: { id: string } }>("/api/projects/:id/history", async (req) => projects.history(req.params.id));

app.post<{ Params: { id: string }; Body: { sha: string } }>("/api/projects/:id/restore", async (req, reply) => {
  if (!/^[0-9a-f]{4,40}$/i.test(req.body?.sha || "")) return reply.code(400).send({ error: "bad sha" });
  await projects.restore(req.params.id, req.body.sha);
  return { ok: true };
});

// ── chat ─────────────────────────────────────────────────────────────────────
app.post<{ Params: { id: string }; Body: { message: string; mode?: "build" | "plan" } }>("/api/projects/:id/chat", async (req, reply) => {
  const { id } = req.params;
  const message = (req.body?.message || "").trim();
  if (!message) return reply.code(400).send({ error: "message required" });
  if (isBusy(id)) return reply.code(409).send({ error: "turn already running" });
  void runTurn(id, message, req.body.mode === "plan" ? "plan" : "build");
  return reply.code(202).send({ ok: true });
});

app.post<{ Params: { id: string } }>("/api/projects/:id/chat/cancel", async (req) => {
  cancelTurn(req.params.id);
  return { ok: true };
});

app.post<{ Params: { id: string } }>("/api/projects/:id/fix", async (req, reply) => {
  const { id } = req.params;
  if (isBusy(id)) return reply.code(409).send({ error: "turn already running" });
  const errors = logsFor(id)
    .build.filter((e) => e.level === "error")
    .slice(-15)
    .map((e) => e.text);
  const consoleErrs = logsFor(id).consoleTail("", 200).filter((e) => e.level === "error").slice(-10).map((e) => e.text);
  const all = [...errors, ...consoleErrs];
  if (!all.length) return reply.code(400).send({ error: "no captured errors" });
  void runTurn(id, `The app has errors. Diagnose with the debugging tags and fix them:\n${all.join("\n").slice(0, 4000)}`, "build");
  return reply.code(202).send({ ok: true });
});

// ── setup wizard ─────────────────────────────────────────────────────────────
const setupFlag = () => path.join(DATA_DIR, "setup-done");

app.get("/api/setup", async () => {
  const [hw, ollama, lmstudio] = await Promise.all([sysinfo.hardware(), sysinfo.detectOllama(), sysinfo.detectLmStudio()]);
  let models: sysinfo.AssessedModel[] = [];
  const origin = ollama.running ? ollama.url : lmstudio.running ? lmstudio.url : null;
  if (origin) {
    try {
      models = sysinfo.assessInstalled(await listModelsAt(origin), hw);
    } catch {
      /* provider flapped between probes */
    }
  }
  return {
    done: fs.existsSync(setupFlag()),
    hardware: hw,
    providers: { ollama, lmstudio },
    models,
    suggestions: sysinfo.suggestions(hw),
    guides: sysinfo.INSTALL_GUIDES,
    settings: loadSettings(),
  };
});

app.post<{ Body: { baseUrl: string; model: string } }>("/api/setup/complete", async (req, reply) => {
  const { baseUrl, model } = req.body ?? {};
  if (!baseUrl || !model) return reply.code(400).send({ error: "baseUrl and model required" });
  const next = saveSettings({ baseUrl, model });
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(setupFlag(), new Date().toISOString());
  return next;
});

// ── settings / models ────────────────────────────────────────────────────────
app.get("/api/settings", async () => loadSettings());
app.put<{ Body: Record<string, unknown> }>("/api/settings", async (req) => saveSettings(req.body as never));
app.get("/api/models", async (_req, reply) => {
  try {
    return await listModels(loadSettings());
  } catch (e: any) {
    return reply.code(502).send({ error: `Cannot reach LLM server: ${e.message}` });
  }
});

// ── static (production build of web/, if present) ────────────────────────────
const webDist = path.resolve(config.workspaceDir, "..", "web", "dist");
if (fs.existsSync(webDist)) {
  app.get("/*", async (req, reply) => {
    const rel = (req.params as Record<string, string>)["*"] || "index.html";
    const file = path.join(webDist, rel);
    const target = fs.existsSync(file) && fs.statSync(file).isFile() ? file : path.join(webDist, "index.html");
    const types: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml" };
    reply.type(types[path.extname(target)] || "application/octet-stream");
    return fsp.readFile(target);
  });
}

// ── boot + websocket ─────────────────────────────────────────────────────────
const start = async () => {
  await app.listen({ port: config.port, host: "0.0.0.0" });

  const wss = new WebSocketServer({ noServer: true });
  app.server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url || "/", "http://x");
    if (url.pathname !== "/ws") return socket.destroy();
    wss.handleUpgrade(req, socket, head, (ws) => {
      const previewId = url.searchParams.get("preview");
      if (previewId) {
        // console relay from a generated app's browser tab
        ws.on("message", (raw) => {
          try {
            const msg = JSON.parse(String(raw));
            if (msg.type !== "preview:console" || !Array.isArray(msg.entries)) return;
            for (const e of msg.entries.slice(0, 50)) {
              const entry = { level: String(e.level).slice(0, 10), text: String(e.text).slice(0, 2000), ts: Number(e.ts) || Date.now() };
              logsFor(previewId).push("console", entry);
              if (entry.level === "error" || entry.level === "network") hub.broadcast(previewId, { type: "console", ...entry });
            }
          } catch {
            /* ignore */
          }
        });
      } else {
        hub.addClient(ws);
      }
    });
  });

  console.log(`Lovable Local orchestrator on http://localhost:${config.port}`);
  const s = loadSettings();
  console.log(`LLM: ${s.model} @ ${s.baseUrl} (num_ctx ${s.numCtx})`);
};

process.on("SIGINT", async () => {
  await stopAll();
  process.exit(0);
});
process.on("SIGTERM", async () => {
  await stopAll();
  process.exit(0);
});

start();
