/** Per-project ring buffers for browser console entries and vite/tsc build output. */
export interface LogEntry {
  level: string;
  text: string;
  ts: number;
}

const RING = 500;

class ProjectLogs {
  console: LogEntry[] = [];
  build: LogEntry[] = [];

  push(kind: "console" | "build", entry: LogEntry) {
    const buf = this[kind];
    buf.push(entry);
    if (buf.length > RING) buf.splice(0, buf.length - RING);
  }

  consoleTail(search = "", limit = 100): LogEntry[] {
    const q = search.toLowerCase();
    return this.console.filter((e) => !q || e.text.toLowerCase().includes(q)).slice(-limit);
  }

  buildSince(ts: number): LogEntry[] {
    return this.build.filter((e) => e.ts >= ts);
  }
}

const all = new Map<string, ProjectLogs>();

export function logsFor(projectId: string): ProjectLogs {
  let l = all.get(projectId);
  if (!l) {
    l = new ProjectLogs();
    all.set(projectId, l);
  }
  return l;
}
