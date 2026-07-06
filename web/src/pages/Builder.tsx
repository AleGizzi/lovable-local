import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api, type ChatEntry, type FileNode } from "../api";
import { subscribe, type HubEvent } from "../ws";

interface ProjectDetail {
  id: string;
  name: string;
  status: string;
  previewPort?: number;
  chat: ChatEntry[];
  busy: boolean;
}

interface LiveAction {
  tag: string;
  file?: string;
  ok?: boolean;
  error?: string | null;
}

export default function Builder() {
  const { id = "" } = useParams();
  const [project, setProject] = useState<ProjectDetail | null>(null);
  const [chat, setChat] = useState<ChatEntry[]>([]);
  const [input, setInput] = useState("");
  const [mode, setMode] = useState<"build" | "plan">("build");
  const [busy, setBusy] = useState(false);
  const [liveProse, setLiveProse] = useState("");
  const [liveActions, setLiveActions] = useState<LiveAction[]>([]);
  const [buildError, setBuildError] = useState("");
  const [phase, setPhase] = useState("");
  const [mobile, setMobile] = useState(false);
  const [showCode, setShowCode] = useState(false);
  const [tree, setTree] = useState<FileNode[]>([]);
  const [openFile, setOpenFile] = useState("");
  const [fileContent, setFileContent] = useState("");
  const [history, setHistory] = useState<{ sha: string; message: string; ts: string }[]>([]);
  const [showHist, setShowHist] = useState(false);
  const [iframeKey, setIframeKey] = useState(0);
  const messagesRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    const p = await api<ProjectDetail>(`/projects/${id}`);
    setProject(p);
    setChat(p.chat);
    setBusy(p.busy);
  }, [id]);

  useEffect(() => {
    load().catch(() => {});
    api<FileNode[]>(`/projects/${id}/files`).then(setTree).catch(() => {});
  }, [id, load]);

  useEffect(() => {
    return subscribe(id, (ev: HubEvent) => {
      if (ev.projectId !== id) return;
      switch (ev.type) {
        case "prose":
          setBusy(true);
          setLiveProse((p) => p + (ev.delta as string));
          break;
        case "action:start":
          setLiveActions((a) => [...a, { tag: ev.tag as string, file: ev.file as string | undefined }]);
          break;
        case "action:done":
          setLiveActions((a) => {
            const next = [...a];
            const idx = next.findIndex((x) => x.tag === ev.tag && x.ok === undefined);
            const done = { tag: ev.tag as string, file: ev.file as string | undefined, ok: ev.ok as boolean, error: ev.error as string | null };
            if (idx >= 0) next[idx] = done;
            else next.push(done);
            return next;
          });
          if (ev.ok) setIframeKey((k) => k + 1); // HMR usually handles it; key-bump covers full-reload cases
          break;
        case "turn:iteration":
          setPhase(ev.reason === "polish" ? "polishing design" : ev.reason === "build_errors" ? "fixing build errors" : "");
          break;
        case "turn:done":
          setLiveProse("");
          setLiveActions([]);
          setPhase("");
          setBusy(false);
          load().catch(() => {});
          api<FileNode[]>(`/projects/${id}/files`).then(setTree).catch(() => {});
          if (!ev.error) setBuildError("");
          break;
        case "build:error":
          setBuildError(ev.text as string);
          break;
        case "console":
          if (ev.level === "error") setBuildError(ev.text as string);
          break;
        case "project:status":
          setProject((p) => (p ? { ...p, status: ev.status as string } : p));
          if (ev.status === "running") setIframeKey((k) => k + 1);
          break;
      }
    });
  }, [id, load]);

  useEffect(() => {
    messagesRef.current?.scrollTo({ top: messagesRef.current.scrollHeight });
  }, [chat, liveProse, liveActions]);

  const send = async () => {
    const message = input.trim();
    if (!message || busy) return;
    setInput("");
    setBusy(true);
    setChat((c) => [...c, { role: "user", content: message, ts: Date.now() }]);
    try {
      await api(`/projects/${id}/chat`, { method: "POST", body: JSON.stringify({ message, mode }) });
    } catch (e) {
      setBusy(false);
      setChat((c) => [...c, { role: "assistant", content: `Error: ${(e as Error).message}`, ts: Date.now() }]);
    }
  };

  const tryFix = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await api(`/projects/${id}/fix`, { method: "POST", body: "{}" });
      setBuildError("");
    } catch (e) {
      setBusy(false);
      alert((e as Error).message);
    }
  };

  const openHistory = async () => {
    if (!showHist) setHistory(await api(`/projects/${id}/history`));
    setShowHist(!showHist);
  };

  const restore = async (sha: string) => {
    if (!confirm(`Restore project to ${sha}?`)) return;
    await api(`/projects/${id}/restore`, { method: "POST", body: JSON.stringify({ sha }) });
    setShowHist(false);
    setIframeKey((k) => k + 1);
  };

  const viewFile = async (path: string) => {
    setOpenFile(path);
    setFileContent(await api<string>(`/projects/${id}/files/${path}`));
  };

  const renderTree = (nodes: FileNode[], depth = 0) =>
    nodes.map((n) =>
      n.children ? (
        <div key={n.path}>
          <div className="dir" style={{ paddingLeft: depth * 10 }}>
            {n.name}/
          </div>
          {renderTree(n.children, depth + 1)}
        </div>
      ) : (
        <div
          key={n.path}
          className={`file ${openFile === n.path ? "active" : ""}`}
          style={{ paddingLeft: depth * 10 + 4 }}
          onClick={() => viewFile(n.path)}
        >
          {n.name}
        </div>
      ),
    );

  const previewUrl = project?.previewPort ? `http://localhost:${project.previewPort}/` : "";

  return (
    <div className="builder">
      <div className="topbar">
        <Link to="/">←</Link>
        <span className="name">{project?.name ?? id}</span>
        <span style={{ color: "var(--muted)", fontSize: 12 }}>
          <span className={`dot ${project?.status ?? "stopped"}`} />
          {project?.status}
        </span>
        <div className="spacer" />
        <div className="hist">
          <button onClick={openHistory}>History</button>
          {showHist && (
            <div className="menu">
              {history.map((h) => (
                <div className="item" key={h.sha}>
                  <span className="sha">{h.sha}</span>
                  <span className="m">{h.message}</span>
                  <button onClick={() => restore(h.sha)}>restore</button>
                </div>
              ))}
              {history.length === 0 && <div className="item">no commits</div>}
            </div>
          )}
        </div>
        <button onClick={() => setMobile(!mobile)} title="Toggle mobile preview width">
          {mobile ? "💻" : "📱"}
        </button>
        <button onClick={() => setIframeKey((k) => k + 1)}>Reload</button>
        {previewUrl && (
          <a href={previewUrl} target="_blank" rel="noreferrer">
            <button>Open ↗</button>
          </a>
        )}
        <button onClick={() => setShowCode(!showCode)}>{showCode ? "Hide code" : "Code"}</button>
      </div>

      <div className={`main ${showCode ? "with-code" : ""}`}>
        <div className="chat">
          <div className="messages" ref={messagesRef}>
            {chat.map((m, i) => (
              <div key={i} className={`msg ${m.role}`}>
                {m.content}
                {m.actions && m.actions.length > 0 && (
                  <div className="actions">
                    {m.actions.map((a, j) => (
                      <span key={j} className={`chip ${a.ok ? "" : "err"}`}>
                        {a.tag.replace("lov-", "")} {a.file ?? ""}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            ))}
            {(liveProse || liveActions.length > 0) && (
              <div className="msg assistant">
                {liveProse}
                {liveActions.length > 0 && (
                  <div className="actions">
                    {liveActions.map((a, j) => (
                      <span key={j} className={`chip ${a.ok === false ? "err" : ""}`}>
                        {a.ok === undefined ? "⏳ " : a.ok ? "✓ " : "✗ "}
                        {a.tag.replace("lov-", "")} {a.file ?? ""}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
          <div className="composer">
            <textarea
              placeholder={mode === "plan" ? "Ask or plan — no changes will be made…" : "Describe what to build or change…"}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  send();
                }
              }}
            />
            <div className="row">
              <div className="mode">
                <button className={mode === "build" ? "active" : ""} onClick={() => setMode("build")}>
                  Build
                </button>
                <button className={mode === "plan" ? "active" : ""} onClick={() => setMode("plan")}>
                  Plan
                </button>
              </div>
              {busy && (
                <span className="working">
                  <span className="spinner" /> {phase || "working"}…
                </span>
              )}
              <div className="spacer" style={{ flex: 1 }} />
              {busy ? (
                <button onClick={() => api(`/projects/${id}/chat/cancel`, { method: "POST", body: "{}" })}>Stop</button>
              ) : (
                <>
                  <button
                    title="Run a design-review pass over the current pages"
                    onClick={() => {
                      setBusy(true);
                      setChat((c) => [...c, { role: "user", content: "Improve the visual design of the current pages.", ts: Date.now() }]);
                      api(`/projects/${id}/chat`, {
                        method: "POST",
                        body: JSON.stringify({
                          message:
                            "Review the current pages and improve their visual design: readable foreground on colored backgrounds, proper Card structure (CardHeader + CardContent), lucide icons on feature cards, generous section padding (py-16 md:py-24), strong typographic hierarchy, polished footer. Emit action tags with the improved files.",
                          mode: "build",
                        }),
                      }).catch(() => setBusy(false));
                    }}
                  >
                    ✨ Improve
                  </button>
                  <button className="primary" onClick={send} disabled={!input.trim()}>
                    Send
                  </button>
                </>
              )}
            </div>
          </div>
        </div>

        <div className="preview">
          {previewUrl && project?.status === "running" ? (
            <iframe key={iframeKey} src={previewUrl} title="preview" className={mobile ? "mobile" : ""} />
          ) : (
            <div className="placeholder">
              {project?.status === "installing" ? "Installing dependencies…" : project?.status === "starting" ? "Starting dev server…" : "Preview not running"}
              {(project?.status === "stopped" || project?.status === "crashed") && (
                <button style={{ marginLeft: 12 }} onClick={() => api(`/projects/${id}/start`, { method: "POST", body: "{}" }).then(load)}>
                  Start
                </button>
              )}
            </div>
          )}
          {buildError && (
            <div className="banner">
              <div className="text">{buildError}</div>
              <button onClick={tryFix} disabled={busy}>
                Try to fix
              </button>
              <button onClick={() => setBuildError("")}>✕</button>
            </div>
          )}
        </div>

        {showCode && (
          <div className="code">
            <div className="tree">{renderTree(tree)}</div>
            <pre>{openFile ? fileContent : "Select a file"}</pre>
          </div>
        )}
      </div>
    </div>
  );
}
