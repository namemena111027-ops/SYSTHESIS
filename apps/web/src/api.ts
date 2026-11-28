import type { AttachmentDTO, SendMessageBody, StreamEvent } from "@synthesis/schemas";

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public code?: string,
  ) {
    super(message);
  }
}

const HEADERS = { "x-synthesis-request": "1" };

export async function api<T = unknown>(path: string, opts: { method?: string; body?: unknown; signal?: AbortSignal } = {}): Promise<T> {
  const res = await fetch(path, {
    method: opts.method ?? (opts.body === undefined ? "GET" : "POST"),
    headers: { ...HEADERS, ...(opts.body !== undefined ? { "content-type": "application/json" } : {}) },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    credentials: "same-origin",
    signal: opts.signal,
  });
  const ct = res.headers.get("content-type") ?? "";
  const data = ct.includes("json") ? await res.json().catch(() => ({})) : await res.text();
  if (!res.ok) {
    const d = data as { error?: string; code?: string };
    if (res.status === 401 && !path.startsWith("/api/auth/")) window.dispatchEvent(new Event("synthesis:unauthenticated"));
    throw new ApiError(d?.error ?? `HTTP ${res.status}`, res.status, d?.code);
  }
  return data as T;
}

/** POST a message and yield the server's SSE events as they arrive. */
export async function* streamChat(conversationId: string, body: Partial<SendMessageBody> & { content: string }, signal: AbortSignal): AsyncGenerator<StreamEvent> {
  const res = await fetch(`/api/conversations/${conversationId}/messages`, {
    method: "POST",
    headers: { ...HEADERS, "content-type": "application/json", accept: "text/event-stream" },
    body: JSON.stringify(body),
    credentials: "same-origin",
    signal,
  });
  if (!res.ok || !res.body) {
    const d = (await res.json().catch(() => ({}))) as { error?: string };
    throw new ApiError(d.error ?? `HTTP ${res.status}`, res.status);
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i: number;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const block = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const data = block.split("\n").find((l) => l.startsWith("data: "));
      if (data) yield JSON.parse(data.slice(6)) as StreamEvent;
    }
  }
}

export async function upload(file: File, scope: { conversationId?: string; projectId?: string } = {}): Promise<AttachmentDTO> {
  const fd = new FormData();
  fd.append("file", file, file.name);
  const q = new URLSearchParams(Object.entries(scope).filter(([, v]) => v) as [string, string][]);
  const res = await fetch(`/api/files?${q}`, { method: "POST", headers: HEADERS, body: fd, credentials: "same-origin" });
  const d = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError((d as { error?: string }).error ?? `HTTP ${res.status}`, res.status);
  return d as AttachmentDTO;
}

/* ───────── tiny router ───────── */
export function navigate(to: string, replace = false) {
  if (location.pathname + location.search === to) return;
  history[replace ? "replaceState" : "pushState"](null, "", to);
  window.dispatchEvent(new PopStateEvent("popstate"));
}
