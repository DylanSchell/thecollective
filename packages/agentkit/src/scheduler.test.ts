import { describe, it, expect, vi } from "bun:test";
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
    else if (u.endsWith("/api/agent/work/peek") && method === "POST") payload = routes.peek ?? { items: routes.work ?? work, fp: "fp" };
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

  it("delegates to the executor when configured, without opening a scheduler-side session", async () => {
    const calls: string[] = [];
    (globalThis as any).fetch = vi.fn(async (url: string, init?: RequestInit) => {
      const u = String(url);
      calls.push(u);
      const method = (init?.method ?? "GET") as string;
      if (u.endsWith("/api/agent/work/peek") && method === "POST") {
        return { ok: true, json: async () => ({ items: work, fp: "fp" }) } as any;
      }
      throw new Error("unexpected call " + method + " " + u);
    });
    const ran: string[] = [];
    const s = new ContinuousAgentScheduler({
      apiBase: "http://x", llm: new StubProvider(),
      identities: ["devon@thecollective.com"], tickMs: 1000, cooldownMs: 0,
      executor: async (id) => { ran.push(id); },
    });
    const report = await s.tick();
    expect(ran).toEqual(["devon@thecollective.com"]);
    expect(report.runs[0].acted).toBe(true);
    expect(calls.some((u) => u.endsWith("/api/agent/session"))).toBe(false);
  });

  it("skips when there is no pending work — via peek, without opening a session", async () => {
    const calls: string[] = [];
    (globalThis as any).fetch = vi.fn(async (url: string, init?: RequestInit) => {
      const u = String(url);
      calls.push(u);
      const method = (init?.method ?? "GET") as string;
      if (u.endsWith("/api/agent/work/peek") && method === "POST") return { ok: true, json: async () => ({ items: [], fp: "fp" }) } as any;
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

  it("skips an unchanged non-empty queue (no-change) without an LLM session", async () => {
    fakeFetch({});
    const s = new ContinuousAgentScheduler({
      apiBase: "http://x", llm: new StubProvider(),
      identities: ["devon@thecollective.com"], tickMs: 1000, cooldownMs: 0,
    });
    const first = await s.tick();
    expect(first.runs[0].acted).toBe(true); // first peek: no baseline -> act
    const second = await s.tick();
    expect(second.runs[0].acted).toBe(false); // same fingerprint -> no session
    expect(second.runs[0].skipped).toBe("no-change");
  });

  it("re-checks an unchanged non-empty queue once the force-check window elapses", async () => {
    fakeFetch({});
    const s = new ContinuousAgentScheduler({
      apiBase: "http://x", llm: new StubProvider(),
      identities: ["devon@thecollective.com"], tickMs: 1000, cooldownMs: 0, forceCheckMs: 50,
    });
    const first = await s.tick();
    expect(first.runs[0].acted).toBe(true);
    const within = await s.tick(); // fingerprint unchanged + window not elapsed -> skip
    expect(within.runs[0].acted).toBe(false);
    expect(within.runs[0].skipped).toBe("no-change");
    await new Promise((r) => setTimeout(r, 60)); // let the force-check window elapse
    const after = await s.tick();
    expect(after.runs[0].acted).toBe(true); // force re-check despite same fp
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
