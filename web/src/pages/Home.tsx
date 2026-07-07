import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api, type Project } from "../api";
import SetupWizard from "../components/SetupWizard";

interface Settings {
  baseUrl: string;
  model: string;
  numCtx: number;
  temperature: number;
  qualityPasses: number;
}

export default function Home() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [name, setName] = useState("");
  const [creating, setCreating] = useState(false);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [models, setModels] = useState<{ id: string; size?: string }[]>([]);
  const [llmError, setLlmError] = useState("");
  const [wizard, setWizard] = useState(false);
  const nav = useNavigate();

  const refresh = () => api<Project[]>("/projects").then(setProjects).catch(() => {});

  useEffect(() => {
    refresh();
    api<{ done: boolean }>("/setup").then((s) => setWizard(!s.done)).catch(() => {});
    api<Settings>("/settings").then(setSettings).catch(() => {});
    api<{ id: string; size?: string }[]>("/models")
      .then((m) => {
        setModels(m);
        setLlmError("");
      })
      .catch((e) => setLlmError(e.message));
  }, []);

  const create = async () => {
    if (!name.trim() || creating) return;
    setCreating(true);
    try {
      const p = await api<Project>("/projects", { method: "POST", body: JSON.stringify({ name }) });
      nav(`/p/${p.id}`);
    } catch (e) {
      alert(`Create failed: ${(e as Error).message}`);
    } finally {
      setCreating(false);
    }
  };

  const remove = async (id: string) => {
    if (!confirm(`Delete project ${id}? This removes its folder permanently.`)) return;
    await api(`/projects/${id}`, { method: "DELETE" });
    refresh();
  };

  const saveSettings = async (patch: Partial<Settings>) => {
    const next = await api<Settings>("/settings", { method: "PUT", body: JSON.stringify(patch) });
    setSettings(next);
    api<{ id: string; size?: string }[]>("/models")
      .then((m) => {
        setModels(m);
        setLlmError("");
      })
      .catch((e) => setLlmError(e.message));
  };

  return (
    <div className="home">
      {wizard && <SetupWizard onClose={() => { setWizard(false); window.location.reload(); }} />}
      <h1>
        Lovable Local
        <button style={{ float: "right", fontSize: 13 }} onClick={() => setWizard(true)}>
          ⚙ Setup wizard
        </button>
      </h1>
      <p className="sub">Describe an app. Watch it get built — entirely on your machine.</p>

      <div className="toolbar">
        <input
          placeholder="Name a new project (e.g. habit tracker)"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && create()}
        />
        <button className="primary" onClick={create} disabled={creating || !name.trim()}>
          {creating ? "Creating (npm install)…" : "Create"}
        </button>
      </div>

      <div className="grid">
        {projects.map((p) => (
          <div className="card" key={p.id}>
            <Link to={`/p/${p.id}`}>{p.name}</Link>
            <div className="meta">
              <span>
                <span className={`dot ${p.status}`} />
                {p.status}
              </span>
              <button className="danger" onClick={() => remove(p.id)}>
                delete
              </button>
            </div>
          </div>
        ))}
        {projects.length === 0 && <p style={{ color: "var(--muted)" }}>No projects yet.</p>}
      </div>

      {settings && (
        <div className="settings">
          <h2>LLM settings</h2>
          <div className="row">
            <label>Base URL</label>
            <input value={settings.baseUrl} onChange={(e) => setSettings({ ...settings, baseUrl: e.target.value })} onBlur={(e) => saveSettings({ baseUrl: e.target.value })} />
          </div>
          <div className="row">
            <label>Model</label>
            {models.length > 0 ? (
              <select value={settings.model} onChange={(e) => saveSettings({ model: e.target.value })}>
                {!models.some((m) => m.id === settings.model) && <option value={settings.model}>{settings.model}</option>}
                {models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.id} {m.size ? `(${m.size})` : ""}
                  </option>
                ))}
              </select>
            ) : (
              <input value={settings.model} onChange={(e) => setSettings({ ...settings, model: e.target.value })} onBlur={(e) => saveSettings({ model: e.target.value })} />
            )}
          </div>
          <div className="row">
            <label>Context (num_ctx)</label>
            <input
              type="number"
              value={settings.numCtx}
              onChange={(e) => setSettings({ ...settings, numCtx: Number(e.target.value) })}
              onBlur={(e) => saveSettings({ numCtx: Number(e.target.value) })}
            />
          </div>
          <div className="row">
            <label>Polish passes</label>
            <input
              type="number"
              min={0}
              max={3}
              value={settings.qualityPasses}
              onChange={(e) => setSettings({ ...settings, qualityPasses: Number(e.target.value) })}
              onBlur={(e) => saveSettings({ qualityPasses: Number(e.target.value) })}
            />
          </div>
          {llmError && <p className="warn">⚠ {llmError} — is Ollama / LM Studio running?</p>}
          {settings.numCtx < 16384 && <p className="warn">⚠ Context under 16k will truncate prompts and degrade results badly. Use 32768 if your hardware allows.</p>}
          <p className="warn" style={{ color: "var(--muted)" }}>
            Ollama: http://localhost:11434/v1 · LM Studio: http://localhost:1234/v1 (set context length inside LM Studio itself)
          </p>
        </div>
      )}
    </div>
  );
}
