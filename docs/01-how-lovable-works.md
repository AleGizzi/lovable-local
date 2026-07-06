# How Lovable actually works (research findings)

Sources: Lovable's own engineering blog, the leaked system prompt + tool definitions
(`x1xhlol/system-prompts-and-models-of-ai-tools` on GitHub, ~134k stars), Firecrawl's
Open Lovable, and third-party teardowns. Confidence is high — the leaked material is
consistent across several independent repos.

## 1. The product loop

1. User types a prompt in a **chat panel**; a **live preview iframe** sits next to it.
2. An LLM agent (Claude / Gemini under the hood) edits a real codebase using tools.
3. The codebase runs a **Vite dev server in a cloud sandbox**; Vite HMR pushes every
   file change into the preview within ~1s. Lovable hosts 4,000+ of these sandbox
   instances on **Fly.io**.
4. Build errors and browser console errors are captured and surfaced with a
   **"Try to fix"** button that feeds them back to the agent.
5. Every AI change is a **git commit**; users can restore any point and sync to GitHub.

## 2. The fixed stack (their key trick)

Lovable does NOT let the model choose technology. Every project is:

- **React 18 + TypeScript + Vite**
- **Tailwind CSS + shadcn/ui** (all shadcn components pre-installed in the scaffold)
- **react-router-dom** for pages, **@tanstack/react-query** for data
- Backend exclusively via **Supabase** integration (auth, Postgres, edge functions).
  No arbitrary Node/Python servers. No Next.js, Vue, Svelte, or native mobile.

This constraint is *the* reason output quality is consistent: the model always sees the
same project shape, the same import paths, the same design-system conventions. A clone
must copy this decision.

## 3. The agent

Two modes:
- **Chat/Plan mode** — reasons, inspects logs, plans; makes no edits. Notably, the leaked
  prompt says the agent should **default to discussion** unless the user uses explicit
  action words ("add", "build", "change", "fix"...).
- **Agent/Edit mode** (default builder) — multi-step loop: gather context → plan → edit
  files → verify. Lovable claims Agent mode cut build-error rates ~91% vs their old
  single-shot generation.

Workflow rules from the leaked prompt worth copying verbatim:
- Check already-provided context before reading files; never re-read what you have.
- Batch independent tool calls in parallel.
- **Prefer targeted line-replace edits over rewriting whole files.**
- Use debugging tools (console logs, network requests) FIRST before touching code.
- Keep chat replies short (< 2 lines of prose around the actions).

## 4. The full leaked tool set (26 tools)

File ops:
| Tool | Purpose |
|------|---------|
| `lov-view` | Read file (optional line ranges) |
| `lov-write` | Create/overwrite a file (discouraged for edits) |
| `lov-line-replace` | Search-and-replace with explicit first/last line numbers — the primary edit tool |
| `lov-search-files` | Regex search with include/exclude globs |
| `lov-rename`, `lov-delete`, `lov-copy` | File management |
| `lov-add-dependency`, `lov-remove-dependency` | npm install/uninstall |
| `lov-download-to-repo` | Download URL → repo file (images, assets) |

Feedback/context:
| Tool | Purpose |
|------|---------|
| `lov-read-console-logs` | Browser console output (with search filter) |
| `lov-read-network-requests` | Browser network log |
| `lov-fetch-website` | Fetch URL as markdown/HTML/screenshot |
| `websearch--web_search` | Web search |

Platform services (cloud-only, replaced or dropped in the clone):
`imagegen--generate_image` / `edit_image` (Flux), `secrets--add/update_secret`,
`supabase--docs-search/get`, `document--parse_document`, `analytics--read_project_analytics`,
`stripe--enable_stripe`, `security--run_security_scan` + 2 more security tools.

## 5. The design-system doctrine

The most distinctive part of the leaked prompt — Lovable's output looks good because the
prompt is ruthless about it:

> "USE SEMANTIC TOKENS FOR COLORS, GRADIENTS, FONTS. DO NOT use direct colors like
> text-white, text-black, bg-white."

- All colors/gradients/shadows defined as **HSL CSS variables in `index.css`** and mapped
  in `tailwind.config.ts`; components reference only semantic tokens (`bg-primary`,
  `text-muted-foreground`).
- Variants for special cases go into shadcn component customizations, never inline ad-hoc styles.
- Small focused components; no monolithic files.
- Responsive by default; SEO basics (title, meta, single H1, alt text) automatic.

## 6. Visual Edits (their blog)

Click an element in the preview → Lovable maps the DOM node back to its JSX **AST node**,
applies the style/text change to the AST, regenerates clean TSX, diffs, patches only the
changed lines, and triggers HMR. (Post-MVP for the clone; the mapping trick is a Babel
plugin that stamps elements with `data-lov-id="file:line:col"` during dev builds.)

## 7. What the open-source ecosystem does differently

- **Open Lovable (Firecrawl)** — Next.js app; scrape site → regenerate as React in an
  **E2B/Vercel cloud sandbox**. Cloud LLMs only. Good reference for prompt + apply-code flow.
- **bolt.diy** — runs the whole dev env **in-browser via StackBlitz WebContainers**;
  supports 19 providers incl. Ollama/LM Studio through the Vercel AI SDK. Emits code as
  streamed `<boltArtifact>/<boltAction>` XML tags rather than native tool calls — the right
  pattern for local models. Caveat: WebContainers needs a commercial license.
- **Dyad** — Electron desktop app, closest existing product to this spec: local-first,
  Ollama/LM Studio as first-class providers, projects are plain folders on disk.
  Validates the approach; recommends Qwen 2.5 Coder 14B/32B, same as our docs/05.

The clone (docs/02) = Lovable's fixed-stack + agent design, bolt.diy's XML action
protocol, Dyad's local-folder philosophy — minus Electron, minus WebContainers: just a
Node orchestrator and local Vite dev servers.
