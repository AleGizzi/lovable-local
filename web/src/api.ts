export async function api<T = unknown>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api${path}`, {
    headers: { "content-type": "application/json" },
    ...init,
  });
  if (!res.ok) {
    let msg = `${res.status}`;
    try {
      msg = ((await res.json()) as { error?: string }).error || msg;
    } catch {
      /* not json */
    }
    throw new Error(msg);
  }
  const text = await res.text();
  try {
    return JSON.parse(text) as T;
  } catch {
    return text as unknown as T;
  }
}

export interface Project {
  id: string;
  name: string;
  createdAt: string;
  status: string;
  previewPort?: number;
}

export interface ChatEntry {
  role: "user" | "assistant";
  content: string;
  actions?: { tag: string; file?: string; ok: boolean }[];
  ts: number;
}

export interface FileNode {
  name: string;
  path: string;
  children?: FileNode[];
}
