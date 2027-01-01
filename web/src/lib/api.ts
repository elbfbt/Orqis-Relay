// UI -> API only. No provider key, no direct LLM/Oracle/D1 call from the browser.
export type ModelView = {
  id: string; name: string; provider: string; effort: boolean; vision: boolean;
  trainsOnData: boolean; context: number; limits: unknown; dateChecked: string;
};
export type Session = { userId: string; role: "owner" | "guest"; zeroCostMode: boolean; infrastructureSpend: string; preview?: boolean };
export type ProviderView = { provider: string; enabled: boolean; scope: string; credentialReference: string; credentialLabel: string };
export type ChatMessage = { role: "user" | "assistant"; content: string; model?: string; attachments?: { name: string; tokens: number }[] };
export type ChatRecord = { id: string; title: string; messages: ChatMessage[]; updatedAt: number };
export type OrqisEvent = { seq: number; ts: number; runId: string; type: string; taskId?: string; summary: string };
export type RunRecord = { id: string; objective: string; status: string; startedAt: number; tasks: unknown[]; events: OrqisEvent[]; unresolved: string[]; finalResult?: string };

export class ApiError extends Error {
  constructor(message: string, public code = "API_ERROR") { super(message); }
}

/** @param {string} path @param {RequestInit} [init] */
export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, { credentials: "same-origin", ...init, headers: { "content-type": "application/json", ...(init.headers ?? {}) } });
  } catch { throw new ApiError("Cannot reach Orqis Relay. Check your connection and try again.", "NETWORK"); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError((data as { error?: string }).error ?? "Request failed", (data as { code?: string }).code ?? "HTTP_" + res.status);
  return data as T;
}
/** @param {string} path @param {unknown} body */
const post = <T>(path: string, body: unknown): Promise<T> => api<T>(path, { method: "POST", body: JSON.stringify(body) });

export const getSession = () => api<Session>("/api/auth/session");
export const getModels = async (): Promise<ModelView[]> => {
  const data = await api<ModelView[] | { models: ModelView[] }>("/api/models");
  return Array.isArray(data) ? data : data.models;
};
/** Full registry metadata (capabilities, privacy, dateChecked). */
export const getRegistry = () => api<{ models: ModelView[]; providers: { id: string }[]; dateChecked: string }>("/api/registry");
export const getProviders = () => api<{ providers: ProviderView[]; costDisplay: { infrastructureSpend: string } }>("/api/providers");
export const addProvider = (provider: string, key: string, persist = false) =>
  post<ProviderView>("/api/providers", { provider, apiKey: key, persist });
export const removeProvider = (provider: string) => api<{ ok: boolean }>(`/api/providers/${encodeURIComponent(provider)}`, { method: "DELETE" });
export const getHealth = () => api<{ status: string; zeroCostMode: boolean; compute: Record<string, string>; costDisplay: { infrastructureSpend: string }; preview?: boolean }>("/api/health");

export const listChats = () => api<{ chats: ChatRecord[] }>("/api/chats");
export const saveChat = (title: string, messages: ChatMessage[], id?: string) => post<ChatRecord>("/api/chats", { id, title, messages });
export const deleteChat = (id: string) => api<{ ok: boolean }>(`/api/chats/${encodeURIComponent(id)}`, { method: "DELETE" });

export const listRuns = () => api<{ runs: RunRecord[] }>("/api/runs");
export const getRun = (id: string) => api<RunRecord>(`/api/runs/${encodeURIComponent(id)}`);
export const getEvents = (id: string, afterSeq = 0) => api<{ events: OrqisEvent[] }>(`/api/events/${encodeURIComponent(id)}?afterSeq=${afterSeq}`);
export const startRun = (objective: string, mode: "auto" | "manual" | "hybrid", plan: unknown[]) =>
  post<{ runId: string; status: string; events: OrqisEvent[]; result: string | null }>("/api/runs", { objective, mode, plan });
export const cancelRun = (id: string) => post<{ ok: boolean }>(`/api/runs/${encodeURIComponent(id)}`, { action: "cancel" });
export const login = (password: string) => post<{ userId: string; role: string }>("/api/auth/login", { password });
export const logout = () => post<{ ok: boolean }>("/api/auth/logout", {});

/** Server-sent events stream from the Worker's one egress function. */
export async function streamChat(body: unknown, onDelta: (text: string) => void, signal?: AbortSignal): Promise<void> {
  const res = await fetch("/api/chat/stream", {
    method: "POST", credentials: "same-origin", signal,
    headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  if (!res.ok || !res.body) {
    const data = await res.json().catch(() => ({}));
    throw new ApiError((data as { error?: string }).error ?? "Stream failed", "STREAM");
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const frames = buffer.split("\n\n");
    buffer = frames.pop() ?? "";
    for (const frame of frames) {
      for (const line of frame.split("\n")) {
        if (!line.startsWith("data: ")) continue;
        try {
          const msg = JSON.parse(line.slice(6));
          if (msg.delta) onDelta(String(msg.delta));
          if (msg.error) throw new ApiError(String(msg.error), "STREAM");
          if (msg.done) return;
        } catch (e) { if (e instanceof ApiError) throw e; /* ignore a malformed frame */ }
      }
    }
  }
}
