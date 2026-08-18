import { describe, it, expect, vi } from "vitest";
import { ContinuousAgentScheduler } from "./scheduler.js";
import { StubProvider } from "./llm.js";
import type { Session, WorkItem, InboxItem } from "./api-client.js";

const session: Session = {
  token: "tok", identity: "devon@thecollective.com", userId: 3, name: "Devon",
  role: "developer", kind: "agent", systemPrompt: "sys",
  capabilities: ["git.read", "git.submit"], tools: [],
};
const work: WorkItem[] = [{ kind: "issue", id: 1, title: "Do the thing", hint: "Implement it" }];
const inbox: InboxItem[] = [];

function fakeFetch(routes: Record<string, any>): void {
  (globalThis as any).fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const u = String(url);
    const method = (init?.method ?? "GET") as string;
    const body = JSON.parse((init?.body as string) ?? "{}");
    let payload: any = null;
    if (u.endsWith("/api/agent/session") && method === "POST") payload = session;
    else if (u.endsWith("/api/agent/inbox")) payload = inbox;
    else if (u.endsWith("/api/agent/work")) payload = routes.work ?? work;
    else if (u.endsWith("/api/agent/work/peek") && method === "POST") payload = routes.peek ?? routes.work ?? work;
    else if (u.endsWith("/api/agent/tool")) payload = { result: routes.toolResult ?? "ok" };
    else if (u.endsWith("/api/agent/session/end")) payload = { ok: true };
    if (payload === null) throw new Error("unmocked " + method + " " + u);
    return { ok: true, json: async () => payload, text: async () => JSON.stringify(payload) } as any;
  });
}

describe("ContinuousAgentScheduler", () => {
  it("acts when an agent has pending work", async () => {
    fakeFetch({});
    const s = new ContinuousAgentScheduler({
      apiBase: "http://x", llm: new StubProvider(),
      identities: ["devon@thecollective.com"], tickMs: 1000, cooldownMs: 0,
    });
    const report = await s.tick();
    expect(report.runs).toHaveLength(1);
    expect(report.runs[0].acted).toBe(true);
    expect(report.runs[0].output).toContain("issue#1");
  });

  it("skips when there is no pending work — via peek, without opening a session", async () => {
    const calls: string[] = [];
    (globalThis as any).fetch = vi.fn(async (url: string, init?: RequestInit) => {
      const u = String(url);
      calls.push(u);
      const method = (init?.method ?? "GET") as string;
      if (u.endsWith("/api/agent/work/peek") && method === "POST") return { ok: true, json: async () => [] } as any;
      if (u.endsWith("/api/agent/session") && method === "POST") return { ok: true, json: async () => session } as any;
      throw new Error("unexpected call " + method + " " + u);
    });
    const s = new ContinuousAgentScheduler({
      apiBase: "http://x", llm: new StubProvider(),
      identities: ["devon@thecollective.com"], tickMs: 1000, cooldownMs: 0,
    });
    const report = await s.tick();
    expect(report.runs[0].acted).toBe(false);
    expect(report.runs[0].skipped).toBe("no-work");
    // deterministic gate: only the peek was called, NO session was opened
    expect(calls.every((u) => u.endsWith("/api/agent/work/peek"))).toBe(true);
  });

  it("respects cooldown after a successful run", async () => {
    fakeFetch({});
    const s = new ContinuousAgentScheduler({
      apiBase: "http://x", llm: new StubProvider(),
      identities: ["devon@thecollective.com"], tickMs: 1000, cooldownMs: 3600_000,
    });
    await s.tick();
    const report = await s.tick();
    expect(report.runs[0].acted).toBe(false);
    expect(report.runs[0].skipped).toBe("cooldown");
  });

  it("reports errors per agent without failing the tick", async () => {
    (globalThis as any).fetch = vi.fn(async (url: string) => {
      if (String(url).endsWith("/api/agent/work/peek")) throw new Error("connect timeout");
      throw new Error("unexpected");
    });
    const s = new ContinuousAgentScheduler({
      apiBase: "http://x", llm: new StubProvider(),
      identities: ["devon@thecollective.com"], tickMs: 1000, cooldownMs: 0,
    });
    const report = await s.tick();
    expect(report.runs[0].skipped).toBe("error");
    expect(report.runs[0].error).toContain("connect timeout");
  });
});
