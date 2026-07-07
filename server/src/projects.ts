import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { config, TEMPLATE_DIR } from "./config.js";
import { statusOf, setStatus, startDevServer, stopDevServer } from "./proc.js";

const exec = promisify(execFile);

export interface ProjectMeta {
  id: string;
  name: string;
  createdAt: string;
}

export interface ChatEntry {
  role: "user" | "assistant";
  content: string;
  actions?: { tag: string; file?: string; ok: boolean }[];
  ts: number;
}

export function projectDir(id: string) {
  const dir = path.resolve(config.workspaceDir, id);
  if (!dir.startsWith(config.workspaceDir + path.sep)) throw new Error("Bad project id");
  return dir;
}

function metaPath(id: string) {
  return path.join(projectDir(id), ".lovable", "meta.json");
}

export async function git(id: string, ...args: string[]): Promise<string> {
  const { stdout } = await exec("git", args, { cwd: projectDir(id), maxBuffer: 10 * 1024 * 1024 });
  return stdout;
}

export async function commit(id: string, message: string): Promise<string | null> {
  await git(id, "add", "-A");
  const status = await git(id, "status", "--porcelain");
  if (!status.trim()) return null;
  await git(id, "commit", "-m", message.slice(0, 200), "--author", "Lovable Local <agent@localhost>");
  return (await git(id, "rev-parse", "--short", "HEAD")).trim();
}

export function listProjects(): (ProjectMeta & { status: string; previewPort?: number })[] {
  if (!fs.existsSync(config.workspaceDir)) return [];
  const out: (ProjectMeta & { status: string; previewPort?: number })[] = [];
  for (const entry of fs.readdirSync(config.workspaceDir)) {
    try {
      const meta = JSON.parse(fs.readFileSync(metaPath(entry), "utf8")) as ProjectMeta;
      const s = statusOf(meta.id);
      out.push({ ...meta, status: s.status, previewPort: s.port });
    } catch {
      /* not a project folder */
    }
  }
  return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function getMeta(id: string): ProjectMeta {
  return JSON.parse(fs.readFileSync(metaPath(id), "utf8"));
}

export function loadChat(id: string): ChatEntry[] {
  try {
    return JSON.parse(fs.readFileSync(path.join(projectDir(id), ".lovable", "chat.json"), "utf8"));
  } catch {
    return [];
  }
}

export function saveChat(id: string, entries: ChatEntry[]) {
  fs.writeFileSync(path.join(projectDir(id), ".lovable", "chat.json"), JSON.stringify(entries, null, 2));
}

function slugify(name: string) {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 30) || "app";
  return `${slug}-${Math.random().toString(36).slice(2, 6)}`;
}

/** Copy the template, wire the console relay, install deps (hardlink from template when possible), git init, start vite. */
export async function createProject(name: string): Promise<ProjectMeta & { previewPort: number }> {
  if (!fs.existsSync(path.join(TEMPLATE_DIR, "package.json"))) {
    throw new Error("Template missing — run: npm --prefix template install");
  }
  const id = slugify(name);
  const dir = projectDir(id);
  await fsp.mkdir(config.workspaceDir, { recursive: true });
  await fsp.cp(TEMPLATE_DIR, dir, {
    recursive: true,
    filter: (src) => !src.includes(`${path.sep}node_modules`) && !src.endsWith(`${path.sep}.git`),
  });

  // console relay placeholders
  const indexHtml = path.join(dir, "index.html");
  let html = await fsp.readFile(indexHtml, "utf8");
  html = html.replace(/__ORCHESTRATOR_PORT__/g, String(config.port)).replace(/__PROJECT_ID__/g, id);
  await fsp.writeFile(indexHtml, html);

  const meta: ProjectMeta = { id, name, createdAt: new Date().toISOString() };
  await fsp.mkdir(path.join(dir, ".lovable"), { recursive: true });
  await fsp.writeFile(metaPath(id), JSON.stringify(meta, null, 2));
  await fsp.writeFile(path.join(dir, ".gitignore"), "node_modules\ndist\n.lovable/chat.json\n");

  setStatus(id, "installing");
  const templateModules = path.join(TEMPLATE_DIR, "node_modules");
  const targetModules = path.join(dir, "node_modules");
  if (fs.existsSync(templateModules)) {
    try {
      // hardlink copy: near-instant, no extra disk
      await exec("cp", ["-al", templateModules, targetModules]);
    } catch {
      // hardlinks cannot cross filesystems (e.g. workspace on a Docker volume) — plain copy
      await fsp.rm(targetModules, { recursive: true, force: true });
      await exec("cp", ["-a", templateModules, targetModules], { timeout: 300000 });
    }
  } else {
    await exec("npm", ["install", "--no-audit", "--no-fund"], { cwd: dir, timeout: 300000 });
  }

  await exec("git", ["init", "-b", "main"], { cwd: dir });
  await exec("git", ["config", "user.name", "Lovable Local"], { cwd: dir });
  await exec("git", ["config", "user.email", "agent@localhost"], { cwd: dir });
  await commit(id, "Initial scaffold");

  const previewPort = await startDevServer(id, dir);
  return { ...meta, previewPort };
}

export async function deleteProject(id: string) {
  await stopDevServer(id);
  await fsp.rm(projectDir(id), { recursive: true, force: true });
}

export async function history(id: string): Promise<{ sha: string; message: string; ts: string }[]> {
  const out = await git(id, "log", "--pretty=format:%h%x09%s%x09%cI", "-50");
  return out
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      const [sha, message, ts] = l.split("\t");
      return { sha, message, ts };
    });
}

export async function restore(id: string, sha: string) {
  await git(id, "checkout", sha, "--", ".");
  await commit(id, `Restore to ${sha}`);
}
