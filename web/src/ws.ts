export type HubEvent = { projectId: string; type: string; [k: string]: unknown };

type Listener = (ev: HubEvent) => void;

let ws: WebSocket | null = null;
const listeners = new Set<Listener>();
const subscribed = new Set<string>();

function ensure() {
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
  const proto = location.protocol === "https:" ? "wss" : "ws";
  ws = new WebSocket(`${proto}://${location.host}/ws`);
  ws.onopen = () => {
    for (const id of subscribed) ws?.send(JSON.stringify({ type: "subscribe", projectId: id }));
  };
  ws.onmessage = (e) => {
    try {
      const ev = JSON.parse(e.data) as HubEvent;
      for (const l of listeners) l(ev);
    } catch {
      /* ignore */
    }
  };
  ws.onclose = () => setTimeout(ensure, 2000);
}

export function subscribe(projectId: string, listener: Listener): () => void {
  ensure();
  listeners.add(listener);
  if (!subscribed.has(projectId)) {
    subscribed.add(projectId);
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "subscribe", projectId }));
  }
  return () => {
    listeners.delete(listener);
  };
}
