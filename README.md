# Lovable Local

A local-first clone of [Lovable](https://lovable.dev) — an AI app builder where you describe
an app in chat and watch it get built live — powered entirely by **local LLMs** via
**Ollama** or **LM Studio**. No cloud APIs, no per-token cost, code never leaves your machine.

## What this folder is

A complete specification for building the clone. Read the docs in order:

| Doc | Contents |
|-----|----------|
| [docs/01-how-lovable-works.md](docs/01-how-lovable-works.md) | Research findings: Lovable's real architecture, agent loop, and full leaked tool set |
| [docs/02-architecture.md](docs/02-architecture.md) | Architecture of the local clone (orchestrator, workspace, preview, feedback loop) |
| [docs/03-agent-spec.md](docs/03-agent-spec.md) | Agent loop, tool protocol (XML action tags), streaming parser spec |
| [docs/04-system-prompt.md](docs/04-system-prompt.md) | The actual system prompt to ship, adapted from Lovable's for small local models |
| [docs/05-local-models.md](docs/05-local-models.md) | Ollama / LM Studio setup, endpoints, recommended models, context-window pitfalls |
| [docs/06-api-spec.md](docs/06-api-spec.md) | Orchestrator HTTP + WebSocket API |
| [docs/07-project-template.md](docs/07-project-template.md) | The Vite + React + Tailwind + shadcn scaffold every generated app starts from |
| [docs/08-roadmap.md](docs/08-roadmap.md) | MVP → v1 build plan, cut lines, risks |

## The one-paragraph summary

Lovable is a chat UI next to a live preview iframe. Each project is a **fixed-stack**
Vite + React + TypeScript + Tailwind + shadcn/ui codebase running a dev server in a cloud
sandbox (Fly.io VMs). An LLM agent edits that codebase through file tools (`lov-write`,
`lov-line-replace`, …), Vite HMR pushes changes into the preview instantly, and runtime
console errors / build failures are fed back to the agent so it can fix its own mistakes.
The clone reproduces exactly that, but the "sandbox" is a plain folder on disk running a
local Vite dev server, and the LLM is served by Ollama (`localhost:11434`) or LM Studio
(`localhost:1234`) through their OpenAI-compatible APIs.

## Repo layout

```
lovable-local/
├── server/          # Node/TS orchestrator: agent loop, tools, project + process management
├── web/             # The builder UI: chat panel, preview iframe, code viewer, model picker
├── template/        # Scaffold copied for each new project (see docs/07)
├── workspace/       # Generated projects live here, one folder each, git-versioned
└── docs/            # The specs
```

## Quickstart (Docker — recommended)

```bash
docker compose up -d
```

Open **http://localhost:3939**. A bundled Ollama container is included; the first-run
**setup wizard** detects your hardware, walks you through installing a runtime if needed,
lists installed models with a "can my PC run this?" verdict, and recommends the best one.
Pull models into the bundled Ollama with:

```bash
docker exec -it lovable-ollama ollama pull qwen2.5-coder:14b
```

To use a runtime on the host instead, set `LLM_BASE_URL=http://host.docker.internal:11434/v1`
in docker-compose.yml — and note a host Ollama must listen beyond loopback
(`OLLAMA_HOST=0.0.0.0`, e.g. via `systemctl edit ollama`).

## Quickstart (native)

```bash
npm run setup        # installs root workspaces + template deps
npm run dev          # starts orchestrator (:3939) + builder UI (:5599)
```

Open **http://localhost:5599** — the setup wizard appears on first run. Preview apps run
on ports 4100-4199. Settings (LLM base URL, model, context size, polish passes) are
editable on the home page.

Prerequisites: Node ≥ 18, git, and Ollama (`ollama serve`) **or** LM Studio with its
local server enabled. Pull a coding model — `qwen2.5-coder:14b` minimum recommended;
7B works for simple iterative prompts but needs more retries (see docs/05).

Configuration: copy `.env.example` to `.env` (optional — sane defaults). Everything is
driven by two values: an OpenAI-compatible `LLM_BASE_URL` and an `LLM_MODEL` name —
which is what makes Ollama and LM Studio interchangeable.

## Implementation status (v0.1, tested end-to-end)

Working: project creation from template (instant via hardlinked node_modules), per-project
Vite dev servers + live preview, streaming agent loop with `lov-*` tag parsing, all file
tools, npm dependency tools, TypeScript/Vite build-error feedback loop with self-correction,
browser console relay + "Try to fix", git commit per turn + restore points, Plan/Build modes,
model picker, and **quality iteration**: after each clean build the agent runs N automatic
design-review passes against a concrete checklist ("Polish passes" in settings, default 1),
plus a manual ✨ Improve button in the builder. Verified with `qwen2.5-coder:7b` on Ollama: builds a styled multi-component
landing page over 2 prompts, recovering from its own failed edits automatically.

Deviations from the specs (docs/): template ships a curated shadcn subset (11 components)
rather than all ~50; read-tags are executed at stream end rather than interrupting the
stream; three small-model resilience layers were added during testing — full-file feedback
on `lov-line-replace` mismatch with steering to `lov-write`, a rescue parser for
code-fence-wrapped writes, and action replay as tag syntax in chat history (small models
imitate whatever format history shows them).

## Troubleshooting

- **`fetch failed` / npm `EHOSTUNREACH`**: this machine's IPv6 route is broken; run with
  `NODE_OPTIONS=--dns-result-order=ipv4first` (the dev scripts and proxy already pin 127.0.0.1).
- **Model ignores the tag format / forgets the project**: context truncation — check the
  num_ctx warning on the home page (docs/05).
- **Preview says stopped after the orchestrator restarts**: dev servers are killed on
  shutdown by design; hit Start in the top bar.
