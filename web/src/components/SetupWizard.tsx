import { useCallback, useEffect, useState } from "react";
import { api } from "../api";

interface Guide {
  title: string;
  site: string | null;
  steps: { text: string; cmd?: string }[];
}

interface SetupData {
  done: boolean;
  hardware: {
    cpu: string;
    cores: number;
    ramTotalGb: number;
    gpu: { name: string; vramTotalGb: number | null } | null;
    inDocker: boolean;
  };
  providers: {
    ollama: { running: boolean; url: string | null; version?: string };
    lmstudio: { running: boolean; url: string | null };
  };
  models: { id: string; sizeGb: number | null; verdict: string; verdictLabel: string; coder: boolean; usable: boolean }[];
  suggestions: { model: string; sizeGb: number; note: string; verdict: string; verdictLabel: string; pullCmd: string }[];
  guides: { ollama: Guide; lmstudio: Guide; docker: Guide };
}

function Cmd({ cmd }: { cmd: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <code
      className="cmd"
      title="Click to copy"
      onClick={() => {
        navigator.clipboard.writeText(cmd).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1200);
        });
      }}
    >
      {cmd} {copied ? "✓" : "⧉"}
    </code>
  );
}

export default function SetupWizard({ onClose }: { onClose: () => void }) {
  const [data, setData] = useState<SetupData | null>(null);
  const [step, setStep] = useState(1);
  const [chosenModel, setChosenModel] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const refresh = useCallback(() => {
    api<SetupData>("/setup")
      .then((d) => {
        setData(d);
        if (!chosenModel && d.models.length) setChosenModel(d.models.find((m) => m.usable && m.verdict !== "no")?.id ?? "");
      })
      .catch((e) => setError(e.message));
  }, [chosenModel]);

  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 5000); // live-detect installs while the user follows the guide
    return () => clearInterval(t);
  }, [refresh]);

  if (!data) {
    return (
      <div className="wizard-backdrop">
        <div className="wizard">{error ? `Cannot reach the server: ${error}` : "Detecting your system…"}</div>
      </div>
    );
  }

  const { providers: prov, hardware: hw } = data;
  const runningProvider = prov.ollama.running ? "ollama" : prov.lmstudio.running ? "lmstudio" : null;
  const best = data.models.find((m) => m.usable && m.verdict !== "no");

  const finish = async () => {
    if (!runningProvider || !chosenModel) return;
    setSaving(true);
    try {
      const origin = runningProvider === "ollama" ? prov.ollama.url : prov.lmstudio.url;
      await api("/setup/complete", { method: "POST", body: JSON.stringify({ baseUrl: `${origin}/v1`, model: chosenModel }) });
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="wizard-backdrop">
      <div className="wizard">
        <div className="wizard-head">
          <h2>Welcome to Lovable Local</h2>
          <span className="steps">step {step} / 3</span>
        </div>
        <p className="sub">
          Build apps by chatting — with an AI that runs entirely on this machine.
          {" "}Detected: {hw.cpu.replace(/\(R\)|\(TM\)/g, "")} · {hw.cores} threads · {hw.ramTotalGb} GB RAM ·{" "}
          {hw.gpu ? `${hw.gpu.name}${hw.gpu.vramTotalGb ? ` (${hw.gpu.vramTotalGb} GB VRAM)` : ""}` : "no GPU"}
        </p>

        {step === 1 && (
          <>
            <h3>1. You need a local model runtime</h3>
            <div className="prov-grid">
              <div className={`prov ${prov.ollama.running ? "up" : ""}`}>
                <div className="prov-title">
                  Ollama {prov.ollama.running ? <span className="badge ok">running{prov.ollama.version ? ` · v${prov.ollama.version}` : ""}</span> : <span className="badge">not detected</span>}
                </div>
                {!prov.ollama.running && (
                  <ol>
                    {data.guides.ollama.steps.map((s, i) => (
                      <li key={i}>
                        {s.text}
                        {s.cmd && <Cmd cmd={s.cmd} />}
                      </li>
                    ))}
                    <li>
                      <a href={data.guides.ollama.site!} target="_blank" rel="noreferrer">
                        ollama.com/download ↗
                      </a>
                    </li>
                  </ol>
                )}
                {prov.ollama.running && <p className="hint">Recommended — this app drives it natively with the right context size.</p>}
              </div>
              <div className={`prov ${prov.lmstudio.running ? "up" : ""}`}>
                <div className="prov-title">
                  LM Studio {prov.lmstudio.running ? <span className="badge ok">running</span> : <span className="badge">not detected</span>}
                </div>
                {!prov.lmstudio.running && (
                  <ol>
                    {data.guides.lmstudio.steps.map((s, i) => (
                      <li key={i}>
                        {s.text}
                        {s.cmd && <Cmd cmd={s.cmd} />}
                      </li>
                    ))}
                    <li>
                      <a href={data.guides.lmstudio.site!} target="_blank" rel="noreferrer">
                        lmstudio.ai/download ↗
                      </a>
                    </li>
                  </ol>
                )}
              </div>
            </div>
            {hw.inDocker && (
              <p className="hint">
                Running in Docker: {data.guides.docker.steps[0].text.toLowerCase()}. <Cmd cmd={data.guides.docker.steps[1].cmd!} />
              </p>
            )}
            <div className="wizard-foot">
              <span className="hint">{runningProvider ? "" : "Waiting for a runtime… this screen re-checks every 5 seconds."}</span>
              <button className="primary" disabled={!runningProvider} onClick={() => setStep(2)}>
                Continue
              </button>
            </div>
          </>
        )}

        {step === 2 && (
          <>
            <h3>2. Pick a model</h3>
            {data.models.length > 0 ? (
              <div className="model-list">
                {data.models
                  .filter((m) => m.usable)
                  .map((m) => (
                    <label key={m.id} className={`model ${chosenModel === m.id ? "sel" : ""} ${m.verdict === "no" ? "dis" : ""}`}>
                      <input
                        type="radio"
                        name="model"
                        disabled={m.verdict === "no"}
                        checked={chosenModel === m.id}
                        onChange={() => setChosenModel(m.id)}
                      />
                      <span className="model-name">
                        {m.id} {m.sizeGb ? <em>({m.sizeGb} GB)</em> : null} {m.coder && <span className="badge ok">coder</span>}
                        {best?.id === m.id && <span className="badge rec">recommended</span>}
                      </span>
                      <span className={`fit fit-${m.verdict}`}>{m.verdictLabel}</span>
                    </label>
                  ))}
              </div>
            ) : (
              <>
                <p className="hint">No models installed yet. Based on your {hw.ramTotalGb} GB RAM, these are your options — pull one, it will appear here automatically:</p>
                <div className="model-list">
                  {data.suggestions
                    .filter((s) => s.verdict !== "no")
                    .map((s) => (
                      <div key={s.model} className="model">
                        <span className="model-name">
                          {s.model} <em>({s.sizeGb} GB)</em>
                        </span>
                        <span className={`fit fit-${s.verdict}`}>{s.note}</span>
                        <Cmd cmd={s.pullCmd} />
                      </div>
                    ))}
                </div>
              </>
            )}
            <div className="wizard-foot">
              <button onClick={() => setStep(1)}>Back</button>
              <button className="primary" disabled={!chosenModel} onClick={() => setStep(3)}>
                Continue
              </button>
            </div>
          </>
        )}

        {step === 3 && (
          <>
            <h3>3. Ready</h3>
            <p>
              Runtime: <strong>{runningProvider === "ollama" ? "Ollama" : "LM Studio"}</strong> · Model: <strong>{chosenModel}</strong>
            </p>
            <p className="hint">
              You can change both any time in Settings on the home screen. Tip: bigger models are slower but need far fewer retries — quality
              beats speed for building apps.
            </p>
            {error && <p className="warn">⚠ {error}</p>}
            <div className="wizard-foot">
              <button onClick={() => setStep(2)}>Back</button>
              <button className="primary" disabled={saving} onClick={finish}>
                {saving ? "Saving…" : "Start building"}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
