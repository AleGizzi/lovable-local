import type { Settings } from "./config.js";

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

function isOllama(baseUrl: string) {
  return baseUrl.includes(":11434");
}

function ollamaOrigin(baseUrl: string) {
  return new URL(baseUrl).origin;
}

/**
 * Stream a chat completion as text deltas. Uses Ollama's native /api/chat when the
 * base URL points at Ollama (so num_ctx can be set per request — the OpenAI-compatible
 * endpoint ignores it and silently truncates context); otherwise standard OpenAI SSE.
 */
export async function* chatStream(
  s: Settings,
  messages: ChatMessage[],
  signal?: AbortSignal,
): AsyncGenerator<string> {
  if (isOllama(s.baseUrl)) {
    const res = await fetch(`${ollamaOrigin(s.baseUrl)}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      signal,
      body: JSON.stringify({
        model: s.model,
        messages,
        stream: true,
        options: { num_ctx: s.numCtx, temperature: s.temperature, num_predict: s.maxTokens },
      }),
    });
    if (!res.ok || !res.body) throw new Error(`Ollama error ${res.status}: ${await res.text()}`);
    let buf = "";
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      buf += Buffer.from(chunk).toString("utf8");
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        const obj = JSON.parse(line);
        if (obj.error) throw new Error(`Ollama: ${obj.error}`);
        const delta = obj.message?.content;
        if (delta) yield delta;
        if (obj.done) return;
      }
    }
    return;
  }

  // OpenAI-compatible SSE (LM Studio, llama.cpp server, vLLM, ...)
  const res = await fetch(`${s.baseUrl.replace(/\/$/, "")}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${s.apiKey}` },
    signal,
    body: JSON.stringify({
      model: s.model,
      messages,
      stream: true,
      temperature: s.temperature,
      max_tokens: s.maxTokens,
    }),
  });
  if (!res.ok || !res.body) throw new Error(`LLM error ${res.status}: ${await res.text()}`);
  let buf = "";
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    buf += Buffer.from(chunk).toString("utf8");
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") return;
      try {
        const delta = JSON.parse(data).choices?.[0]?.delta?.content;
        if (delta) yield delta;
      } catch {
        /* partial keep-alive lines */
      }
    }
  }
}

export async function listModels(s: Settings): Promise<{ id: string; size?: string; sizeBytes?: number }[]> {
  if (isOllama(s.baseUrl)) {
    const res = await fetch(`${ollamaOrigin(s.baseUrl)}/api/tags`);
    const data = (await res.json()) as { models: { name: string; size: number }[] };
    return data.models.map((m) => ({ id: m.name, size: `${(m.size / 1e9).toFixed(1)} GB`, sizeBytes: m.size }));
  }
  const res = await fetch(`${s.baseUrl.replace(/\/$/, "")}/models`, {
    headers: { authorization: `Bearer ${s.apiKey}` },
  });
  const data = (await res.json()) as { data: { id: string }[] };
  return data.data.map((m) => ({ id: m.id }));
}

/** List models from an arbitrary origin (used by the setup wizard before settings exist). */
export async function listModelsAt(origin: string): Promise<{ id: string; sizeBytes?: number }[]> {
  if (origin.includes(":11434") || origin.includes("ollama")) {
    const res = await fetch(`${origin}/api/tags`, { signal: AbortSignal.timeout(4000) });
    const data = (await res.json()) as { models: { name: string; size: number }[] };
    return data.models.map((m) => ({ id: m.name, sizeBytes: m.size }));
  }
  const res = await fetch(`${origin}/v1/models`, { signal: AbortSignal.timeout(4000) });
  const data = (await res.json()) as { data: { id: string }[] };
  return data.data.map((m) => ({ id: m.id }));
}
