export interface Session {
  token: string; identity: string; userId: number; name: string;
  role: string; kind: string; systemPrompt: string;
  capabilities: string[];
  tools: { name: string; description: string; inputSchema: Record<string, unknown> }[];
}
export interface WorkItem { kind: string; id: number; title: string; hint: string; }
export interface InboxItem { id: number; channel_id: number; channel: string; author: string; body: string; created_at: number; }
/** Peek response: the queue plus a change fingerprint (skip the agent when it is unchanged). */
export interface PeekResult {
  items: WorkItem[];
  fp: string;
  /** True when this identity's resolved endpoint is at its concurrency cap — skip (would 409 at connect). */
  endpointBusy?: boolean;
  /** True when the persona already has a live session — skip (identity gate). */
  identityBusy?: boolean;
}

/** HTTP client for The Collective's agent interface (sessions, inbox, work, tools). */
export class ApiClient {
  constructor(private base: string) {}

  async connect(identity: string): Promise<Session> {
    const res = await fetch(this.base.replace(/\/$/, "") + "/api/agent/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ identity }),
    });
    if (!res.ok) {
      const body = await res.text();
      throw new Error("connect failed " + res.status + ": " + body);
    }
    return res.json() as Promise<Session>;
  }

  private async authed<T>(token: string, path: string, init?: RequestInit): Promise<T> {
    const res = await fetch(this.base.replace(/\/$/, "") + path, {
      ...init,
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + token, ...(init?.headers ?? {}) },
    });
    if (!res.ok) throw new Error("request failed " + res.status + " on " + path);
    return res.json() as Promise<T>;
  }

  inbox(token: string): Promise<InboxItem[]> { return this.authed<InboxItem[]>(token, "/api/agent/inbox"); }
  work(token: string): Promise<WorkItem[]> { return this.authed<WorkItem[]>(token, "/api/agent/work"); }
  /** Keep the session's persisted last_seen fresh during long LLM turns, so
   *  supersede-or-wait never mistakes a healthy-but-slow turn for a dead one. */
  heartbeat(token: string): Promise<{ ok: boolean }> { return this.authed<{ ok: boolean }>(token, "/api/agent/heartbeat", { method: "POST" }); }
  /** Deterministic pre-check: pending work for an identity WITHOUT opening a session. */
  async peekWork(identity: string): Promise<PeekResult> {
    const res = await fetch(this.base.replace(/\/$/, "") + "/api/agent/work/peek", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ identity }),
    });
    if (!res.ok) throw new Error("work peek failed " + res.status + " for " + identity);
    return res.json() as Promise<PeekResult>;
  }
  executeTool(token: string, name: string, args: Record<string, unknown>): Promise<{ result: string }> {
    return this.authed<{ result: string }>(token, "/api/agent/tool", { method: "POST", body: JSON.stringify({ name, args }) });
  }
  end(token: string): Promise<{ ok: boolean }> {
    return this.authed<{ ok: boolean }>(token, "/api/agent/session/end", { method: "POST", body: "{}" });
  }
}
