import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Action } from "./parser.js";
import { logsFor } from "./logs.js";
import { restartDevServer } from "./proc.js";

const exec = promisify(execFile);

export interface ToolResult {
  ok: boolean;
  /** shown to the model on the next loop iteration (read tools + errors) */
  feedback?: string;
  /** file this action touched, for UI + relevance tracking */
  file?: string;
  mutated: boolean;
}

const PROTECTED = ["package.json", "package-lock.json", "vite.config.ts", "tsconfig.json", "postcss.config.js", ".gitignore"];

function safePath(dir: string, rel: string): string {
  const abs = path.resolve(dir, rel);
  if (!abs.startsWith(dir + path.sep)) throw new Error(`Path escapes project: ${rel}`);
  const norm = path.relative(dir, abs);
  if (norm.startsWith(".git") || norm.startsWith(".lovable") || norm.startsWith("node_modules")) {
    throw new Error(`Path not allowed: ${rel}`);
  }
  if (PROTECTED.includes(norm)) throw new Error(`${rel} is managed by the system — do not modify it. Use lov-add-dependency for packages.`);
  return abs;
}

function numberLines(content: string, from = 1): string {
  return content
    .split("\n")
    .map((l, i) => `${String(i + from).padStart(4)}| ${l}`)
    .join("\n");
}

/** naive glob → regex, enough for src/**\/*.tsx style patterns */
function globToRegex(glob: string): RegExp {
  const re = glob
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*\//g, "(.*/)?")
    .replace(/\*\*/g, ".*")
    .replace(/\*/g, "[^/]*")
    .replace(/\?/g, ".");
  return new RegExp(`^${re}$`);
}

async function* walk(dir: string, base = dir): AsyncGenerator<string> {
  for (const entry of await fsp.readdir(dir, { withFileTypes: true })) {
    if (["node_modules", ".git", ".lovable", "dist"].includes(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(full, base);
    else yield path.relative(base, full);
  }
}

export async function tscCheck(dir: string): Promise<string> {
  const tsc = path.join(dir, "node_modules", ".bin", "tsc");
  if (!fs.existsSync(tsc)) return "";
  try {
    await exec(tsc, ["--noEmit", "--pretty", "false"], { cwd: dir, timeout: 90000 });
    return "";
  } catch (e: any) {
    return String(e.stdout || e.message || "").slice(0, 4000);
  }
}

export async function executeAction(action: Action, projectId: string, dir: string): Promise<ToolResult> {
  const { tag, attrs, body } = action;
  try {
    switch (tag) {
      case "lov-write": {
        const rel = attrs.file_path;
        if (!rel) throw new Error("lov-write requires file_path");
        const abs = safePath(dir, rel);
        const trimmed = body.trim();
        // guard against placeholder bodies — models sometimes echo elision markers as content
        if (trimmed.length < 20 || /content applied|rest of (the )?file|unchanged/i.test(trimmed.slice(0, 80)) || /^(\.\.\.|…)/.test(trimmed)) {
          throw new Error("lov-write body must be the COMPLETE file content. Placeholders like '…', '...' or 'content applied' are not allowed — emit the entire file.");
        }
        if (path.relative(dir, abs) === "index.html" && !body.includes("preview:console")) {
          throw new Error("index.html must keep the console relay <script>. Edit only titles/meta within it.");
        }
        const existing = await fsp.readFile(abs, "utf8").catch(() => null);
        if (existing !== null && existing.trim() === trimmed) {
          throw new Error(`${rel} already contains exactly this content — nothing changed. Do not rewrite it again; if a problem remains it is elsewhere.`);
        }
        await fsp.mkdir(path.dirname(abs), { recursive: true });
        await fsp.writeFile(abs, body.endsWith("\n") ? body : body + "\n");
        return { ok: true, file: rel, mutated: true };
      }

      case "lov-line-replace": {
        const rel = attrs.file_path;
        const abs = safePath(dir, rel);
        const first = parseInt(attrs.first_replaced_line, 10);
        const last = parseInt(attrs.last_replaced_line, 10);
        if (!rel || !Number.isFinite(first) || !Number.isFinite(last) || first < 1 || last < first) {
          throw new Error("lov-line-replace needs file_path, first_replaced_line and last_replaced_line (1-based, first<=last)");
        }
        const lines = (await fsp.readFile(abs, "utf8")).split("\n");
        const norm = (s: string) => s.replace(/\s+/g, " ").trim();
        const target = lines.slice(first - 1, last).join("\n");
        const search = attrs.search ?? "";
        let f = first, l = last;
        if (norm(target) !== norm(search)) {
          // recovery: locate the search text elsewhere if it appears exactly once
          const flat = norm(search);
          const hits: number[] = [];
          const span = last - first + 1;
          for (let i = 0; i + span <= lines.length; i++) {
            if (norm(lines.slice(i, i + span).join("\n")) === flat) hits.push(i + 1);
          }
          if (flat && hits.length === 1) {
            f = hits[0];
            l = hits[0] + span - 1;
          } else {
            // small models rarely recover line numbers — hand them the whole file and steer to lov-write
            const wholeFile = lines.length <= 150
              ? `Here is the CURRENT full content of ${rel}:\n${numberLines(lines.join("\n"))}\n\nDo NOT retry lov-line-replace on this file. Emit <lov-write file_path="${rel}"> with the complete updated file instead.`
              : `Actual lines ${first}-${last}:\n${numberLines(lines.slice(Math.max(0, first - 4), Math.min(lines.length, last + 3)).join("\n"), Math.max(1, first - 3))}\nRe-check line numbers or use lov-write with the full file.`;
            throw new Error(`search text does not match lines ${first}-${last} of ${rel}. ${wholeFile}`);
          }
        }
        lines.splice(f - 1, l - f + 1, ...body.split("\n"));
        await fsp.writeFile(abs, lines.join("\n"));
        return { ok: true, file: rel, mutated: true };
      }

      case "lov-view": {
        const rel = attrs.file_path;
        const abs = safePath(dir, rel);
        const content = await fsp.readFile(abs, "utf8");
        let out = "";
        if (attrs.lines) {
          const all = content.split("\n");
          for (const range of attrs.lines.split(",")) {
            const [a, b] = range.trim().split("-").map((n) => parseInt(n, 10));
            out += numberLines(all.slice(a - 1, b ?? a).join("\n"), a) + "\n";
          }
        } else {
          out = numberLines(content);
        }
        return { ok: true, file: rel, mutated: false, feedback: `Contents of ${rel}:\n${out.slice(0, 12000)}` };
      }

      case "lov-search-files": {
        const query = new RegExp(attrs.query, attrs.case_sensitive === "true" ? "" : "i");
        const inc = globToRegex(attrs.include_pattern || "src/**/*");
        const excl = attrs.exclude_pattern ? globToRegex(attrs.exclude_pattern) : null;
        const hits: string[] = [];
        for await (const rel of walk(dir)) {
          if (!inc.test(rel) || (excl && excl.test(rel))) continue;
          const lines = (await fsp.readFile(path.join(dir, rel), "utf8")).split("\n");
          lines.forEach((line, i) => {
            if (hits.length < 50 && query.test(line)) hits.push(`${rel}:${i + 1}: ${line.trim().slice(0, 160)}`);
          });
          if (hits.length >= 50) break;
        }
        return { ok: true, mutated: false, feedback: hits.length ? `Search results:\n${hits.join("\n")}` : "No matches." };
      }

      case "lov-rename": {
        const from = safePath(dir, attrs.original_file_path);
        const to = safePath(dir, attrs.new_file_path);
        await fsp.mkdir(path.dirname(to), { recursive: true });
        await fsp.rename(from, to);
        return { ok: true, file: attrs.new_file_path, mutated: true };
      }

      case "lov-copy": {
        const from = safePath(dir, attrs.source_file_path);
        const to = safePath(dir, attrs.destination_file_path);
        await fsp.mkdir(path.dirname(to), { recursive: true });
        await fsp.cp(from, to, { recursive: true });
        return { ok: true, file: attrs.destination_file_path, mutated: true };
      }

      case "lov-delete": {
        const rel = attrs.file_path;
        const abs = safePath(dir, rel);
        // refuse to delete a module other files still import — 7B models delete their own work
        if (/\.(tsx?|css)$/.test(rel)) {
          const spec = rel.replace(/^src\//, "@/").replace(/\.(tsx?|css)$/, "");
          const importers: string[] = [];
          for await (const f of walk(dir)) {
            if (f === rel || !/\.tsx?$/.test(f)) continue;
            const src = await fsp.readFile(path.join(dir, f), "utf8");
            if (src.includes(`"${spec}"`) || src.includes(`'${spec}'`)) importers.push(f);
          }
          if (importers.length) {
            throw new Error(`${rel} is still imported by: ${importers.join(", ")}. Do NOT delete it. Fix the importing file(s) instead, or remove those imports first.`);
          }
        }
        await fsp.rm(abs, { force: true });
        return { ok: true, file: rel, mutated: true };
      }

      case "lov-add-dependency":
      case "lov-remove-dependency": {
        const pkg = (attrs.package || "").trim();
        if (!/^[\w@][\w@/.^~-]*$/.test(pkg)) throw new Error(`Invalid package spec: ${pkg}`);
        const bare = pkg.replace(/(.)@.*$/, "$1");
        if (/^@?shadcn/.test(bare) || bare === "ui") {
          throw new Error("shadcn/ui is not an npm package — its components already exist in src/components/ui. Import them directly (e.g. @/components/ui/button). Nothing to install.");
        }
        if (tag === "lov-add-dependency") {
          const pj = JSON.parse(await fsp.readFile(path.join(dir, "package.json"), "utf8"));
          if (pj.dependencies?.[bare] || pj.devDependencies?.[bare]) {
            return { ok: true, mutated: false, feedback: `${bare} is already installed — no action needed. Import it directly.` };
          }
        }
        const verb = tag === "lov-add-dependency" ? "install" : "uninstall";
        await exec("npm", [verb, pkg, "--no-audit", "--no-fund"], { cwd: dir, timeout: 180000 });
        await restartDevServer(projectId, dir);
        return { ok: true, mutated: true, feedback: `npm ${verb} ${pkg}: done. Dev server restarted.` };
      }

      case "lov-read-console-logs": {
        const entries = logsFor(projectId).consoleTail(attrs.search || "");
        const text = entries.map((e) => `[${e.level}] ${e.text}`).join("\n") || "(console is empty)";
        return { ok: true, mutated: false, feedback: `Browser console:\n${text.slice(-6000)}` };
      }

      case "lov-read-network-requests": {
        const entries = logsFor(projectId).consoleTail(attrs.search || "").filter((e) => e.level === "network");
        return { ok: true, mutated: false, feedback: `Network log:\n${entries.map((e) => e.text).join("\n") || "(no failed requests recorded)"}` };
      }

      case "lov-read-build-errors": {
        const tsc = await tscCheck(dir);
        const vite = logsFor(projectId)
          .build.filter((e) => e.level === "error")
          .slice(-20)
          .map((e) => e.text)
          .join("\n");
        const out = [tsc && `TypeScript:\n${tsc}`, vite && `Vite:\n${vite}`].filter(Boolean).join("\n\n");
        return { ok: true, mutated: false, feedback: out || "No build errors." };
      }

      default:
        throw new Error(`Unknown tool: ${tag}`);
    }
  } catch (e: any) {
    return { ok: false, mutated: false, file: attrs.file_path, feedback: `ERROR in <${tag}>: ${e.message}` };
  }
}
