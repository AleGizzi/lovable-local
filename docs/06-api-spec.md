# Orchestrator API spec

Fastify on `PORT` (default 3939). The builder UI is served from the same port. All bodies
JSON. One WebSocket endpoint multiplexes streaming.

## REST

### Projects
| Method & path | Purpose |
|---|---|
| `GET /api/projects` | List projects: `[{ id, name, createdAt, previewPort, status: "running"\|"stopped", lastCommit }]` |
| `POST /api/projects` `{ name }` | Create from template (copy, npm install, git init, start dev server). Returns project incl. `previewUrl`. Long-running → returns `202` + progress over WS. |
| `GET /api/projects/:id` | Metadata + chat history |
| `DELETE /api/projects/:id` | Stop dev server, delete folder (confirm in UI) |
| `POST /api/projects/:id/start` / `:id/stop` | Dev-server process control |

### Files (code viewer / dev-mode editing)
| `GET /api/projects/:id/files` | File tree (respecting .gitignore) |
| `GET /api/projects/:id/files/*path` | File content |
| `PUT /api/projects/:id/files/*path` `{ content }` | Manual edit (Dev Mode), commits as "manual edit" |

### History (Lovable's restore points)
| `GET /api/projects/:id/history` | `git log`: `[{ sha, message, timestamp }]` |
| `POST /api/projects/:id/restore` `{ sha }` | `git checkout sha -- .` + commit "restore to <sha>" |

### Chat
| `POST /api/projects/:id/chat` `{ message, mode: "build"\|"plan" }` | Starts an agent turn; stream arrives over WS. Returns `{ turnId }`. |
| `POST /api/projects/:id/chat/cancel` | Abort in-flight turn (abort LLM request, finish executed actions, commit what applied) |
| `POST /api/projects/:id/fix` `{ errorIds? }` | "Try to fix": synthesizes a user message from captured errors and runs a build turn |

### Settings
| `GET /api/settings` / `PUT /api/settings` | LLM base URL, model, temperature, etc. (persisted to a JSON file) |
| `GET /api/models` | Proxy of `{LLM_BASE_URL}/models` + Ollama context-size check results |

## WebSocket `/ws`

Client subscribes: `{ type: "subscribe", projectId }`.

Server → client events:
```jsonc
{ "type": "turn:start",   "turnId": "...", "iteration": 1 }
{ "type": "prose",        "turnId": "...", "delta": "Adding a pricing..." }
{ "type": "action:start", "turnId": "...", "tag": "lov-write", "file_path": "src/..." }
{ "type": "action:done",  "turnId": "...", "tag": "lov-write", "file_path": "src/...", "ok": true, "error": null }
{ "type": "turn:iteration","turnId": "...", "iteration": 2, "reason": "build_errors" }
{ "type": "turn:done",    "turnId": "...", "commit": "abc123", "summary": "..." }
{ "type": "project:status", "status": "installing" | "starting" | "running" | "crashed" }
{ "type": "console",      "level": "error", "text": "...", "source": "preview" }   // relayed from iframe
{ "type": "build:error",  "text": "..." }                                          // vite/tsc
```

Client → server: `subscribe`, `unsubscribe`, and the preview relay ingest
(`{ type: "preview:console", entries: [...] }` — sent by the injected script, docs/07).

## UI pages (web/)

1. **Home** — project grid + "New project" + settings (model picker with context-size
   warning badge).
2. **Builder** — three panes: chat (left), preview iframe (center, with
   desktop/mobile width toggle + reload), collapsible code pane (right: file tree,
   read/edit view). Top bar: mode toggle (Build/Plan), history dropdown with restore,
   open-in-browser link.
3. Error banner over the preview when `build:error`/crashed, with **Try to fix**.
