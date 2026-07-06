# Agent spec: loop, tool protocol, streaming parser

## Why XML action tags instead of native tool calling

Ollama/LM Studio expose OpenAI-style `tools`, but 7–32B models frequently emit malformed
JSON, hallucinate tool names, or refuse to call tools at all. Lovable itself uses XML-ish
`lov-*` tags, and bolt.diy ships the same pattern (`<boltAction>`) to 19 providers
successfully. Small models imitate tags shown in few-shot examples far more reliably than
they follow JSON schemas. So: **the model writes prose + action tags in one streamed
completion; the orchestrator parses and executes tags as they close.**

Keep the `lov-` names — the leaked prompt's conventions are battle-tested and any future
prompt material ports over cleanly.

## Tool set (MVP)

Emitted by the model as tags:

```xml
<lov-write file_path="src/components/Hero.tsx">
...full file content...
</lov-write>

<lov-line-replace file_path="src/pages/Index.tsx" search="  <h1 className=\"...\">Old</h1>" first_replaced_line="12" last_replaced_line="12">
  <h1 className="text-4xl font-bold">New</h1>
</lov-line-replace>

<lov-view file_path="src/App.tsx" lines="1-60" />
<lov-search-files query="useAuth" include_pattern="src/**/*.tsx" />
<lov-rename original_file_path="src/A.tsx" new_file_path="src/B.tsx" />
<lov-delete file_path="src/Unused.tsx" />
<lov-add-dependency package="framer-motion@latest" />
<lov-remove-dependency package="lodash" />
<lov-read-console-logs search="" />
<lov-read-build-errors />          <!-- our addition: vite stderr + tsc output -->
```

Execution notes:
- **write / line-replace / rename / delete** → fs ops confined to the project root
  (reject any path escaping it — resolve and check the prefix; also forbid writes to
  `package.json` scripts, `vite.config.ts` server section, and the relay script).
- **line-replace** — verify `search` matches those lines (whitespace-normalized); on
  mismatch, return an error tool-result with the actual lines so the model self-corrects.
  This mismatch-recovery matters most on local models; expect it to trigger often.
- **add-dependency** → `npm install <pkg>` via execa, 120s timeout; Vite picks it up,
  sometimes needing a dev-server restart (restart automatically on `package.json` change).
- **view / search / logs** → produce results that are fed back in the *next* loop
  iteration as a `tool` message. Tags that only read make the turn "iterative": stop the
  current stream at tag close, execute, append result, re-invoke the model.
- Unknown tag or malformed attributes → tool-result error message, loop again.

## The loop (per user message)

```
messages = [system, projectContext, ...history, userMsg]
for i in 1..MAX_AGENT_ITERATIONS:
    stream = llm.chat(messages)                # OpenAI client, stream=true
    events = parse(stream)                     # prose deltas + closed action tags
    execute mutating tags immediately (fire-and-forward to UI)
    if stream contained a read tag: append its result as tool msg; continue
    else:
        errors = tscCheck() + viteStderrSince(turnStart)
        if errors and i < MAX: append "Build errors:\n..." as tool msg; continue
        else: break
git commit; emit turn summary
```

Two chat modes as in Lovable: **Plan** (system prompt suffix forbids action tags) and
**Build** (default).

After a clean build, remaining **quality passes** (settings.qualityPasses, default 1) send a
design-review checklist plus the current content of the files changed this turn; the model
fixes violations or replies DONE. This is the "make the model iterate" lever that lifts
small-model output from functional to designed.

### The imitation law (hard-won, verified 3×)

Small local models imitate whatever assistant-side format appears in message history
INSTEAD of doing work. Invented markers (`[applied ...]`), elided tag bodies
(`…content applied…` — which the model then wrote into real files), and even bare "Done"
claims all get parroted verbatim. Consequences baked into the implementation:

- **Cross-turn history replays user messages only** in build mode. Completed work is
  visible as current file state in the system prompt; assistant transcripts are dropped.
  Plan mode keeps assistant prose (it can't act anyway).
- **In-turn iterations replay the model's own raw output verbatim** (minus `<think>`),
  never a reconstruction.
- **Placeholder guard**: `lov-write` rejects bodies containing elision markers
  ('…', '...', 'content applied', 'rest unchanged') and no-op rewrites of identical content.
- **No-progress breaker**: identical build errors after another pass end the turn.

## Streaming parser

A small state machine over the token stream (like bolt.diy's `StreamingMessageParser`):

- States: `PROSE` → on `<lov-` → `TAG_OPEN` (buffer until `>`; parse name + attributes,
  handle self-closing) → `TAG_BODY` (raw-buffer until the matching `</lov-xxx>`) → emit
  `action` event → `PROSE`.
- Emit `prose` deltas as they arrive so the chat feels live; hold back an unfinished
  `<lov-` prefix until disambiguated.
- Tag bodies are **raw text** (no entity decoding except `&lt;` `&gt;` `&amp;` in
  attributes). File content inside `lov-write` is passed through verbatim.
- Strip model "thinking" first: drop `<think>...</think>` blocks (Qwen3, DeepSeek-R1
  emit these) before the state machine.
- Resilience: unclosed tag at stream end = discard with a warning tool-result; attribute
  quotes may be single or double.

## Context construction (the hard part on 32k windows)

Budget (approx., for 32k ctx / 8k reserved for output):
1. System prompt (~2.5k tokens, docs/04)
2. **Project map** (~1k): file tree + one-line description per file, always present.
3. **Pinned files** (~2k): `index.css`, `tailwind.config.ts` token names, `App.tsx` routes.
4. **Relevant files** (~12k): files mentioned by the user, recently edited files, plus
   naive keyword match of the user message against file names/exports. No embeddings in MVP.
5. Recent history (~6k): last N turns; older turns collapsed to one-line summaries.
   Action tag bodies from old turns are dropped (the file state supersedes them).

Files sent as numbered lines (` 12| <div ...>`) so `lov-line-replace` line numbers are
grounded — this is why Lovable's edit tool uses explicit line numbers, and it works even
better locally where we fully control formatting.
