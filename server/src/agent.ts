import fs from "node:fs/promises";
import path from "node:path";
import { loadSettings, config } from "./config.js";
import { chatStream, type ChatMessage } from "./llm.js";
import { TagStreamParser, type Action } from "./parser.js";
import { executeAction, tscCheck } from "./tools.js";
import { buildProjectContext } from "./context.js";
import { systemPrompt } from "./prompt.js";
import { hub } from "./hub.js";
import { logsFor } from "./logs.js";
import { loadChat, saveChat, projectDir, commit, type ChatEntry } from "./projects.js";

const READ_TAGS = new Set(["lov-view", "lov-search-files", "lov-read-console-logs", "lov-read-network-requests", "lov-read-build-errors"]);

const POLISH_CHECKLIST = `DESIGN REVIEW (not from the user). The build works, but review the files below against this checklist and fix EVERY violation by emitting action tags (lov-write with the complete improved file). If — and only if — every point is already satisfied, reply exactly "DONE" with no tags.

1. Colored/gradient backgrounds must pair with a readable foreground: bg-gradient-primary or bg-primary goes with text-primary-foreground (secondary text: text-primary-foreground/80) — NEVER text-muted-foreground or raw text-white on top of them.
2. No raw colors anywhere (text-white, bg-black, bg-blue-500, #hex). Semantic tokens only.
3. Hero sections: generous padding (py-24 md:py-32), headline text-5xl md:text-6xl font-bold tracking-tight, supporting line below it, large CTA (Button size="lg").
4. Card usage: CardHeader (with CardTitle) + CardContent — never CardTitle directly inside CardContent (it loses its padding). Add a lucide-react icon to feature cards. Add hover:shadow-elegant transition-shadow.
5. Every section: <section className="py-16 md:py-24"> with a container and a section heading (text-3xl font-bold) unless it is the hero or footer.
6. Footer: border-t border-border, py-10+, muted text; no stray separators.
7. Spacing rhythm: consistent gap-* / mb-* scale; nothing cramped against an edge.
8. Responsive: grids collapse on mobile (grid md:grid-cols-*), text scales down.

Current files:`;

const busy = new Map<string, AbortController>();

export function cancelTurn(projectId: string) {
  busy.get(projectId)?.abort();
}

export function isBusy(projectId: string) {
  return busy.has(projectId);
}

/** One user message → up to maxIterations model passes with tool feedback (docs/03 §Loop). */
export async function runTurn(projectId: string, userMessage: string, mode: "build" | "plan"): Promise<void> {
  if (busy.has(projectId)) throw new Error("A turn is already running for this project");
  const abort = new AbortController();
  busy.set(projectId, abort);
  const turnStart = Date.now();
  const dir = projectDir(projectId);
  const settings = loadSettings();
  const history = loadChat(projectId);

  // recently-edited files across history inform context relevance
  const recentFiles = history.flatMap((e) => e.actions?.map((a) => a.file).filter((f): f is string => !!f) ?? []);

  const proseParts: string[] = [];
  const actionLog: { tag: string; file?: string; ok: boolean }[] = [];
  const mutatedFiles = new Set<string>();
  const failCounts = new Map<string, number>();
  let gaveUp = false;
  let mutatedAny = false;
  let lastErrors = "";
  let polishLeft = mode === "build" ? Math.max(0, settings.qualityPasses) : 0;
  const numbered = (content: string) =>
    content.split("\n").slice(0, 300).map((l, i) => `${String(i + 1).padStart(4)}| ${l}`).join("\n");

  try {
    const ctx = await buildProjectContext(dir, userMessage, recentFiles);
    const messages: ChatMessage[] = [
      { role: "system", content: systemPrompt({ ...ctx, errors: "" }, mode) },
      // Cross-turn history: user messages only in build mode. Small local models imitate
      // whatever assistant content appears in history — invented markers, elided bodies,
      // even bare "Done" claims all get parroted INSTEAD of doing work (verified three
      // times during testing). Completed work is already visible to the model as current
      // file state in the system prompt. Plan mode keeps assistant prose for discussion.
      ...history.slice(-12).flatMap((e): ChatMessage[] => {
        if (e.role === "user") return [{ role: "user", content: e.content }];
        if (mode === "plan" && e.content.trim()) return [{ role: "assistant", content: e.content.trim() }];
        return [];
      }),
      { role: "user", content: userMessage },
    ];

    for (let iteration = 1; iteration <= config.maxIterations; iteration++) {
      hub.broadcast(projectId, { type: "turn:iteration", iteration });
      const parser = new TagStreamParser();
      const feedback: string[] = [];
      let iterProse = "";
      let iterMutated = false;

      const handle = async (events: ReturnType<TagStreamParser["push"]>) => {
        for (const ev of events) {
          if (ev.type === "prose") {
            iterProse += ev.text;
            hub.broadcast(projectId, { type: "prose", delta: ev.text });
          } else if (ev.type === "action-start") {
            hub.broadcast(projectId, { type: "action:start", tag: ev.tag, file: ev.attrs.file_path });
          } else if (ev.type === "parse-error") {
            feedback.push(`PARSER: ${ev.message}`);
            hub.broadcast(projectId, { type: "action:done", tag: "parse", ok: false, error: ev.message });
          } else if (ev.type === "action") {
            await runAction(ev.action);
          }
        }
      };

      const runAction = async (action: Action) => {
        if (mode === "plan") {
          feedback.push(`Plan mode: <${action.tag}> was NOT executed. Describe changes in prose instead.`);
          return;
        }
        const res = await executeAction(action, projectId, dir);
        actionLog.push({ tag: action.tag, file: res.file ?? action.attrs.file_path, ok: res.ok });
        if (res.mutated) {
          iterMutated = true;
          mutatedAny = true;
          if (res.file) mutatedFiles.add(res.file);
        }
        if (res.feedback) feedback.push(res.feedback);
        if (!res.ok) {
          // same action failing repeatedly = the model is stuck in a loop; end the turn
          const sig = `${action.tag}:${res.file ?? action.attrs.package ?? ""}`;
          const n = (failCounts.get(sig) ?? 0) + 1;
          failCounts.set(sig, n);
          if (n >= 3) gaveUp = true;
        }
        hub.broadcast(projectId, {
          type: "action:done",
          tag: action.tag,
          file: res.file ?? action.attrs.file_path,
          ok: res.ok,
          error: res.ok ? null : res.feedback,
        });
      };

      let rawOutput = "";
      for await (const delta of chatStream(settings, messages, abort.signal)) {
        rawOutput += delta;
        await handle(parser.push(delta));
      }
      await handle(parser.end());
      // debugging aid: raw model output of the most recent iteration
      await fs.writeFile(path.join(dir, ".lovable", "last-raw.txt"), `=== iteration ${iteration} (${mode}) ===\n${rawOutput}\n`, { flag: iteration === 1 ? "w" : "a" }).catch(() => {});

      // rescue: small models sometimes print "[applied lov-write path]" + fenced code instead of real tags
      const fenceRescue = /\[applied lov-write ([^\]\s]+)\]\s*```[\w-]*\n([\s\S]*?)```/g;
      if (mode === "build") {
        let m;
        while ((m = fenceRescue.exec(iterProse))) {
          await runAction({ tag: "lov-write", attrs: { file_path: m[1] }, body: m[2] });
        }
      }
      const cleanProse = iterProse.replace(fenceRescue, "").replace(/^\[applied [^\]]*\]\s*$/gm, "").trim();

      proseParts.push(cleanProse);
      // in-turn context = the model's own raw output (minus thinking): real tags with real
      // bodies. Never inject invented formats here — the model will imitate them literally.
      const rawClean = rawOutput.replace(/<think>[\s\S]*?<\/think>/g, "").trim();
      messages.push({ role: "assistant", content: rawClean || "(no output)" });

      if (gaveUp) {
        hub.broadcast(projectId, { type: "build:error", text: "Agent stopped: the same action kept failing. See the chat for details." });
        break;
      }

      const hasErrors = feedback.some((f) => f.startsWith("ERROR") || f.startsWith("PARSER"));
      if (feedback.length > 0 && iteration < config.maxIterations) {
        const instruction = hasErrors
          ? "One or more of your actions FAILED. Fix them NOW by emitting corrected action tags. Do not summarize or claim completion."
          : "Continue the task. If everything is done, reply with a one-line summary and no tags.";
        messages.push({ role: "user", content: `TOOL RESULTS (not from the user):\n${feedback.join("\n\n").slice(0, 12000)}\n\n${instruction}` });
        continue;
      }

      if (mode === "build" && iteration < config.maxIterations) {
        const tsc = await tscCheck(dir);
        const vite = logsFor(projectId).buildSince(turnStart).filter((e) => e.level === "error").slice(-15).map((e) => e.text).join("\n");
        const errors = [tsc, vite].filter(Boolean).join("\n").trim();
        if (errors && errors === lastErrors) {
          // identical errors after another pass — even if files changed, nothing improved;
          // stop burning iterations and surface to the user
          hub.broadcast(projectId, { type: "build:error", text: errors.split("\n")[0] });
          break;
        }
        if (errors) {
          lastErrors = errors;
          hub.broadcast(projectId, { type: "turn:iteration", iteration: iteration + 1, reason: "build_errors" });
          messages.push({ role: "user", content: `BUILD ERRORS after your changes (not from the user). You MUST fix them now using action tags (lov-write with the complete corrected file is safest). Do not claim success without emitting tags.\n${errors.slice(0, 8000)}` });
          continue;
        }
        // build is clean — spend remaining quality passes on design review
        if (mutatedAny && polishLeft > 0) {
          polishLeft--;
          const files = [...mutatedFiles].slice(-4);
          const sections = await Promise.all(
            files.map(async (rel) => {
              try {
                return `=== ${rel} ===\n${numbered(await fs.readFile(path.join(dir, rel), "utf8"))}`;
              } catch {
                return null;
              }
            }),
          );
          hub.broadcast(projectId, { type: "turn:iteration", iteration: iteration + 1, reason: "polish" });
          messages.push({ role: "user", content: `${POLISH_CHECKLIST}\n\n${sections.filter(Boolean).join("\n\n").slice(0, 14000)}` });
          continue;
        }
      }
      if (!hasErrors || iteration >= config.maxIterations) break;
    }

    let sha: string | null = null;
    if (mutatedAny && config.autoCommit) sha = await commit(projectId, userMessage.split("\n")[0]);

    const finalText = proseParts.filter(Boolean).join("\n") || "(done)";
    history.push({ role: "user", content: userMessage, ts: turnStart });
    history.push({ role: "assistant", content: finalText, actions: actionLog, ts: Date.now() });
    saveChat(projectId, history);
    hub.broadcast(projectId, { type: "turn:done", commit: sha, summary: finalText.slice(0, 300) });
  } catch (e: any) {
    const aborted = abort.signal.aborted;
    if (mutatedAny && config.autoCommit) await commit(projectId, `${userMessage.split("\n")[0]} (${aborted ? "cancelled" : "failed"})`).catch(() => null);
    const msg = aborted ? "Cancelled." : `Agent error: ${e.message}`;
    history.push({ role: "user", content: userMessage, ts: turnStart });
    history.push({ role: "assistant", content: [proseParts.filter(Boolean).join("\n"), msg].filter(Boolean).join("\n"), actions: actionLog, ts: Date.now() });
    saveChat(projectId, history);
    hub.broadcast(projectId, { type: "turn:done", commit: null, summary: msg, error: !aborted });
  } finally {
    busy.delete(projectId);
  }
}
