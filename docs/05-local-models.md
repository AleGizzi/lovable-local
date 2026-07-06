# Local models: Ollama & LM Studio

Both expose an OpenAI-compatible API, so the orchestrator has exactly one LLM code path:
the `openai` npm client with `baseURL = LLM_BASE_URL`.

## Endpoints

| Runtime | Base URL | Notes |
|---|---|---|
| Ollama | `http://localhost:11434/v1` | `apiKey` can be any string |
| LM Studio | `http://localhost:1234/v1` | Enable "Local Server" in the app; model name = the loaded model's identifier |

Model discovery for the UI picker: `GET {base}/v1/models` works on both. (Ollama also has
richer native APIs — `/api/tags`, `/api/show` — use them if base URL contains `:11434`.)

## ⚠️ The #1 pitfall: Ollama's default context window

Ollama defaults to a small context (4096 tokens for most models unless configured). Our
prompts run 15–25k tokens. **Symptoms of silent truncation: the model ignores the tag
format, "forgets" the project, or outputs generic code.** Fix any of these ways:

1. `OLLAMA_CONTEXT_LENGTH=32768 ollama serve` (env var, global)
2. Per-request `num_ctx` — but note this only works through Ollama's *native* API
   (`/api/chat`), not the OpenAI-compatible endpoint. The orchestrator should detect
   Ollama and use the native endpoint so it can set `num_ctx: 32768` per request.
3. A custom Modelfile: `FROM qwen2.5-coder:14b` + `PARAMETER num_ctx 32768`.

The orchestrator must **verify** at startup: send a probe request and check
Ollama's `/api/show` reported context; warn loudly in the UI if < 16k.

LM Studio: context length is set per-model in the UI ("Context Length" slider) — document
32768 as the required value; it applies to the OpenAI endpoint directly.

## Recommended models (July 2026)

| Model | VRAM (Q4) | Verdict |
|---|---|---|
| `qwen2.5-coder:14b` | ~10 GB | Minimum viable. Good tag compliance, decent Tailwind. |
| `qwen2.5-coder:32b` | ~20 GB | Best quality/size for this task; Dyad's recommendation too. |
| `qwen3-coder:30b` (30B-A3B MoE) | ~20 GB, fast | Excellent; strip `<think>` blocks. |
| `devstral` (24B) | ~15 GB | Strong agentic behavior, good at multi-file edits. |
| `deepseek-coder-v2:16b` | ~10 GB | OK fallback; weaker instruction following on tags. |
| ≤ 7B models | — | Not recommended: tag format breaks down, edits get destructive. |

Rules of thumb:
- **Coder-tuned > general** models for this workload at equal size.
- Reasoning models (R1-style) are slow for the interactive loop; if used, always strip
  `<think>` and cap thinking budget where the runtime allows.

## Sampling settings

- `temperature: 0.2` (Lovable-style deterministic edits; raise to 0.7 only in Plan mode)
- `max_tokens: 8192` — full-file writes are long; anything less truncates `lov-write`
  mid-file. The parser treats an unclosed tag at stream end as an error and retries with
  a nudge ("your last file write was cut off — re-emit only that file").
- Stop sequences: none needed (tags are self-delimiting).

## Capability tiering (graceful degradation)

Small models can't do everything the prompt asks. The orchestrator adapts:
- **< 16k usable context**: drop "Relevant files" section, keep tree + pinned tokens
  only, force `lov-view` reads (more loop iterations, but grounded).
- **Model repeatedly fails `lov-line-replace`** (3 mismatches in a turn): tell it via
  tool-result to use `lov-write` with the full file instead. Track per-model stats.
- **Multi-model option** (Dyad-style): a "plan with model A, code with model B" toggle is
  cheap to add since providers are interchangeable — e.g. plan with a general chat model,
  build with the coder model.
