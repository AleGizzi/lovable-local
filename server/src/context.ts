import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";

/** Builds the {{...}} sections of the system prompt (docs/03 §Context). */

const IGNORE = new Set(["node_modules", ".git", ".lovable", "dist"]);

async function tree(dir: string, prefix = "", depth = 0): Promise<string[]> {
  if (depth > 5) return [];
  const out: string[] = [];
  const entries = (await fsp.readdir(dir, { withFileTypes: true }))
    .filter((e) => !IGNORE.has(e.name))
    .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
  for (const e of entries) {
    if (e.isDirectory()) {
      out.push(`${prefix}${e.name}/`);
      out.push(...(await tree(path.join(dir, e.name), prefix + "  ", depth + 1)));
    } else {
      out.push(`${prefix}${e.name}`);
    }
  }
  return out;
}

function numbered(content: string, maxLines: number): string {
  const lines = content.split("\n").slice(0, maxLines);
  const body = lines.map((l, i) => `${String(i + 1).padStart(4)}| ${l}`).join("\n");
  const total = content.split("\n").length;
  return total > maxLines ? `${body}\n ...(${total - maxLines} more lines — use lov-view to read them)` : body;
}

async function fileSection(dir: string, rel: string, maxLines: number): Promise<string | null> {
  try {
    const content = await fsp.readFile(path.join(dir, rel), "utf8");
    return `=== ${rel} ===\n${numbered(content, maxLines)}`;
  } catch {
    return null;
  }
}

export async function buildProjectContext(dir: string, userMessage: string, recentFiles: string[]): Promise<{
  fileTree: string;
  pinned: string;
  relevant: string;
  uiComponents: string;
}> {
  const fileTree = (await tree(dir)).join("\n");

  const uiDir = path.join(dir, "src", "components", "ui");
  const uiComponents = fs.existsSync(uiDir)
    ? fs.readdirSync(uiDir).map((f) => f.replace(/\.tsx?$/, "")).join(", ")
    : "(none)";

  const pinnedParts = await Promise.all([
    fileSection(dir, "src/index.css", 140),
    fileSection(dir, "src/App.tsx", 60),
  ]);
  const pinned = pinnedParts.filter(Boolean).join("\n\n");

  // relevance: entry page always (models hallucinate its content otherwise),
  // plus recently-edited files + files whose basename appears in the message
  const chosen = new Set<string>(["src/pages/Index.tsx", ...recentFiles.slice(-4)]);
  const msg = userMessage.toLowerCase();
  const walkAll = (d: string, base: string): string[] =>
    fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => {
      if (IGNORE.has(e.name)) return [];
      const full = path.join(d, e.name);
      return e.isDirectory() ? walkAll(full, base) : [path.relative(base, full)];
    });
  const srcDir = path.join(dir, "src");
  const allFiles = fs.existsSync(srcDir) ? walkAll(srcDir, dir) : [];
  for (const rel of allFiles) {
    const stem = path.basename(rel).replace(/\.\w+$/, "").toLowerCase();
    if (stem.length > 2 && msg.includes(stem)) chosen.add(rel);
    if (chosen.size >= 6) break;
  }
  chosen.delete("src/index.css");
  chosen.delete("src/App.tsx");

  const relevantParts = await Promise.all([...chosen].slice(0, 6).map((rel) => fileSection(dir, rel, 300)));
  const relevant = relevantParts.filter(Boolean).join("\n\n") || "(none loaded — use lov-view)";

  return { fileTree, pinned, relevant, uiComponents };
}
