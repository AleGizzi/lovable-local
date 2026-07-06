# Architecture of the local clone

Lovable's cloud pieces and their local replacements:

| Lovable (cloud) | Lovable Local |
|---|---|
| Fly.io sandbox VM per project | Plain folder in `workspace/` + local Vite dev-server child process |
| Claude / Gemini API | Ollama or LM Studio via OpenAI-compatible `/v1/chat/completions` |
| Native provider tool-calling | Streamed XML action tags (docs/03) — reliable on small models |
| Supabase cloud backend | Phase 2: PocketBase (single local binary) or self-hosted Supabase |
| Flux image generation | Placeholder SVGs; optional local SD/Flux later |
| GitHub sync | Local git repo per project (init + commit per turn) |

## Components

```
┌─────────────────────────────── Browser ───────────────────────────────┐
│  Builder UI (web/)                                                    │
│  ┌───────────────┐  ┌────────────────────────────┐  ┌──────────────┐  │
│  │ Chat panel    │  │ Preview iframe             │  │ Code viewer  │  │
│  │ (stream view) │  │ → http://localhost:41xx    │  │ + file tree  │  │
│  └──────┬────────┘  └──────────┬─────────────────┘  └──────────────┘  │
└─────────┼──────────────────────┼───────────────────────────────────── ┘
          │ WebSocket            │ console/error relay (injected script → WS)
┌─────────▼──────────────────────▼──────────────────────────────────────┐
│  Orchestrator (server/, Node/TS, Fastify + ws)                        │
│  • Agent loop: prompt → stream → parse action tags → execute → loop   │
│  • Tool executors (fs ops, npm, search)            (docs/03)          │
│  • Project manager: create-from-template, git, metadata               │
│  • Process manager: spawn/stop `vite` per project, allocate ports,    │
│    capture stderr/build errors                                        │
│  • Log store: per-project ring buffers (console, network, build)      │
└─────────┬─────────────────────────────────────────────────────────────┘
          │ POST /v1/chat/completions (stream)
┌─────────▼───────────────┐        ┌───────────────────────────────────┐
│ Ollama :11434 /         │        │ workspace/<project>/  (git repo)  │
│ LM Studio :1234         │        │  └── vite dev server on :41xx     │
└─────────────────────────┘        └───────────────────────────────────┘
```

## Key flows

### New project
1. `POST /projects` → copy `template/` → `workspace/<slug>/`, `npm install` (fast: template
   ships a committed lockfile; `node_modules` can be hard-linked from a warm cache), `git init` + initial commit.
2. Process manager spawns `vite --port <allocated>`; readiness = first successful HTTP 200.
3. UI loads preview iframe; first user prompt goes through the agent loop.

### Agent turn (per user message)
1. Build messages: system prompt (docs/04) + project file tree + relevant file contents
   + recent build/console errors + chat history (token-budgeted, docs/03 §Context).
2. Stream completion. The streaming parser extracts action tags as they close and
   executes them immediately (write file, npm install, …) — user sees files change and
   HMR update while the model is still talking.
3. After the stream ends: run `tsc --noEmit` (fast check) and read fresh Vite stderr.
   If errors and iteration < `MAX_AGENT_ITERATIONS`: append errors as a tool-result
   message and loop the model again. Else: finish.
4. `git add -A && git commit` with the user prompt as message. UI shows a restore point.

### Runtime error feedback ("Try to fix")
The template's `index.html` includes a tiny relay script: wraps `console.*`,
`window.onerror`, `unhandledrejection`, and `fetch` — batches entries to the orchestrator
over WebSocket, tagged by project. Errors show in the chat as a red banner with
**Try to fix**, which sends the log excerpt as a user-role message to the agent. This
reproduces `lov-read-console-logs` / `lov-read-network-requests` without any cloud infra.

### Vite HMR = the magic
Nothing special needed for "live" building: the orchestrator only writes files; the
project's own Vite dev server detects changes and hot-reloads the iframe. This is exactly
Lovable's mechanism, minus Fly.io.

## Decisions & rationale

- **No WebContainers/E2B** — extra complexity and licensing; local child processes give
  identical UX. Security note: generated code runs unsandboxed as your user — acceptable
  for a personal local tool, since you review everything the model writes anyway.
- **One stack, hardcoded** (Lovable's trick, doubly important for small local models):
  the template + system prompt assume Vite/React/TS/Tailwind/shadcn always.
- **XML tags over native tool calls**: local models fumble JSON tool-call schemas but
  imitate in-context XML examples well (proven at scale by bolt.diy). Details in docs/03.
- **Builder UI stack**: React + Vite for `web/` too (dogfoods the template), Fastify + `ws`
  on the server, `simple-git`, `execa` for processes, `openai` npm client pointed at
  `LLM_BASE_URL`.
