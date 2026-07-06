# Roadmap

> **Status (2026-07-06):** Phase 0 ✅ (proven in-product), Phase 1 ✅ shipped and tested
> end-to-end with qwen2.5-coder:7b. Phase 2: console relay ✅, Try-to-fix ✅, Plan mode ✅,
> line-replace recovery ✅, history restore ✅, plus quality/polish iteration passes
> (not in original plan). Remaining in phase 2: per-mode model selection, export zip,
> open-in-VS-Code. Phase 3 (PocketBase) not started.

## Phase 0 — Prove the loop (a day of work)
A CLI spike, no UI: script that takes a prompt, streams from Ollama with the docs/04
system prompt against a copy of the template, parses tags, writes files, runs `tsc`.
**Exit criterion:** `qwen2.5-coder:14b` reliably (8/10 runs) produces a landing page with
zero build errors. This de-risks the only real unknown — local-model tag compliance —
before any product code exists.

## Phase 1 — MVP builder
- Orchestrator: project manager (template copy, git, npm), process manager (Vite spawn,
  port allocation, stderr capture), agent loop + streaming parser, WS streaming.
- Tools: write, line-replace, view, search, rename, delete, add/remove-dependency,
  read-build-errors.
- UI: home + builder (chat, preview iframe, file tree/viewer), model picker with
  Ollama/LM Studio auto-detect and context-size warning.
- Build-error feedback loop + auto-commit per turn.

**Done when:** create project → 3–4 iterative prompts → working styled app, restore works.

## Phase 2 — Lovable parity features
- Console/network relay + "Try to fix" (runtime errors, not just build errors).
- Plan mode; per-mode model selection (plan with general model, build with coder).
- History UI with visual restore points; export as zip; "open in VS Code".
- line-replace mismatch auto-recovery + per-model fallback stats (docs/05 tiering).

## Phase 3 — Backend for generated apps
Lovable uses Supabase cloud; locally, integrate **PocketBase** (single binary, SQLite,
auth + CRUD + realtime out of the box): orchestrator downloads/starts one PocketBase
instance per project on demand; system prompt gains a "backend" section + the
`pocketbase` JS SDK pre-installed in the template. (Alternative kept open: self-hosted
Supabase via docker-compose for closer parity — heavier but identical APIs to real Lovable.)

## Phase 4 — Polish / stretch
- Visual Edits: Babel plugin stamping `data-lov-id="file:line:col"` (same mechanism as
  Lovable's `lovable-tagger` package), click-to-select in iframe, AST edit via
  recast/babel for text/class changes without an LLM round-trip.
- Image generation via local SD/Flux (ComfyUI endpoint) replacing placeholder.svg.
- Multi-page screenshots into the loop (headless Chromium) so the model can *see* its UI —
  only worthwhile with a local vision model; measure benefit first.
- GitHub sync (push generated repos).

## Risks, honestly ranked

1. **Local-model quality is the product ceiling.** A 14B model will not one-shot what
   Claude one-shots. Mitigations are already designed in: fixed stack, pre-installed deps,
   few-shot-heavy prompt, error feedback loop, line-number grounding, capability tiering.
   Expectation set: good results on iterative small steps, not "build me Airbnb" one-shots.
2. **Context truncation** (Ollama defaults) silently destroys behavior — hence the startup
   probe + UI warning (docs/05).
3. **Long full-file writes** hitting `max_tokens` — hence 8192 output budget + truncation
   retry (docs/05).
4. npm install latency/flakiness — mitigated by fat template with lockfile.
