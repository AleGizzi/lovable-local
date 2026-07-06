import { WebSocket } from "ws";

/** WebSocket hub: builder-UI clients subscribe per project; preview relays feed console logs in. */
export type HubEvent = { type: string; [k: string]: unknown };

class Hub {
  private clients = new Map<WebSocket, Set<string>>();

  addClient(ws: WebSocket) {
    this.clients.set(ws, new Set());
    ws.on("close", () => this.clients.delete(ws));
    ws.on("message", (raw) => {
      try {
        const msg = JSON.parse(String(raw));
        const subs = this.clients.get(ws);
        if (!subs) return;
        if (msg.type === "subscribe" && typeof msg.projectId === "string") subs.add(msg.projectId);
        if (msg.type === "unsubscribe" && typeof msg.projectId === "string") subs.delete(msg.projectId);
      } catch {
        /* ignore malformed frames */
      }
    });
  }

  broadcast(projectId: string, event: HubEvent) {
    const payload = JSON.stringify({ projectId, ...event });
    for (const [ws, subs] of this.clients) {
      if (subs.has(projectId) && ws.readyState === WebSocket.OPEN) ws.send(payload);
    }
  }
}

export const hub = new Hub();
