import { describe, expect, it } from "bun:test";
import { buildAgentHealth, deriveStatus, type AgentHealthInput, type AgentStatus } from "./agent-health.js";

const now = 1_000_000_000_000;
const MIN = 60_000;
const agent = (p: Partial<AgentHealthInput> = {}): AgentHealthInput => ({
  id: 1, name: "Devon", email: "devon@thecollective.com", role: "developer",
  endpoint: "localhost:8080", activeLastSeen: null, activeEndpoint: null,
  lastActivityAt: null, lastEndedAt: null, taskIssueId: null, terminated: false,
  ...p,
});

const T = { now, offlineAfterMs: 150_000, idleAfterMs: 5 * MIN, cooldownMs: 5 * MIN };

describe("deriveStatus", () => {
  it("busy when a live session is heartbeating AND recently active", () => {
    const a = agent({ activeLastSeen: now - 10_000, lastActivityAt: now - 20_000 });
    expect(deriveStatus(a, T)).toBe("busy");
  });

  it("idle when a live session heartbeats but has no recent tool activity", () => {
    const a = agent({ activeLastSeen: now - 10_000, lastActivityAt: now - 10 * MIN });
    expect(deriveStatus(a, T)).toBe("idle");
  });

  it("idle when a live session heartbeats but has never acted", () => {
    const a = agent({ activeLastSeen: now - 10_000, lastActivityAt: null });
    expect(deriveStatus(a, T)).toBe("idle");
  });

  it("offline when the heartbeat has lapsed (stale session)", () => {
    const a = agent({ activeLastSeen: now - 200_000, lastActivityAt: now - 20_000 });
    expect(deriveStatus(a, T)).toBe("offline");
  });

  it("offline when there is no session and no recent end", () => {
    expect(deriveStatus(agent({}), T)).toBe("offline");
  });

  it("cooldown when no live session but one ended recently", () => {
    const a = agent({ lastEndedAt: now - 60_000 });
    expect(deriveStatus(a, T)).toBe("cooldown");
  });

  it("offline (not cooldown) when the last session ended long ago", () => {
    const a = agent({ lastEndedAt: now - 30 * MIN });
    expect(deriveStatus(a, T)).toBe("offline");
  });
});

describe("buildAgentHealth", () => {
  it("computes the by-status summary across the roster", () => {
    const agents = [
      agent({ id: 1, name: "Devon", activeLastSeen: now - 5_000, lastActivityAt: now - 5_000 }),   // busy
      agent({ id: 2, name: "Archi", role: "architect", activeLastSeen: now - 5_000, lastActivityAt: null }), // idle
      agent({ id: 3, name: "JuniorBot", role: "junior", lastEndedAt: now - 30_000 }),              // cooldown
      agent({ id: 4, name: "DocBot", role: "documentation" }),                                     // offline
    ];
    const payload = buildAgentHealth(agents, { ...T, maxPerEndpoint: 2 });
    expect(payload.summary).toEqual({ busy: 1, idle: 1, offline: 1, cooldown: 1 });
    expect(payload.agents.map((a) => [a.name, a.status])).toEqual([
      ["Devon", "busy"], ["Archi", "idle"], ["JuniorBot", "cooldown"], ["DocBot", "offline"],
    ]);
    expect(payload.generatedAt).toBe(now);
  });

  it("counts live concurrency per endpoint from the active sessions", () => {
    const shared = "llama:8080";
    const agents = [
      agent({ id: 1, endpoint: shared, activeEndpoint: shared, activeLastSeen: now - 1_000 }),
      agent({ id: 2, endpoint: shared, activeEndpoint: shared, activeLastSeen: now - 1_000 }),
      agent({ id: 3, endpoint: "mac:9090", activeEndpoint: null }),
    ];
    const payload = buildAgentHealth(agents, { ...T, maxPerEndpoint: 2 });
    const entry = payload.agents.find((a) => a.id === 1)!;
    expect(entry.endpointActive).toBe(2);
    const util = payload.endpoints.find((e) => e.key === shared)!;
    expect(util.active).toBe(2);
    expect(util.maxPerEndpoint).toBe(2);
    expect(util.utilization).toBe(1);
    // idle endpoint (no active sessions) still surfaced at 0/cap
    const mac = payload.endpoints.find((e) => e.key === "mac:9090")!;
    expect(mac.active).toBe(0);
    expect(mac.utilization).toBe(0);
  });

  it("degrades gracefully on an empty roster", () => {
    const payload = buildAgentHealth([], { ...T, maxPerEndpoint: 2 });
    expect(payload.agents).toEqual([]);
    expect(payload.endpoints).toEqual([]);
    expect(payload.summary).toEqual({ busy: 0, idle: 0, offline: 0, cooldown: 0 });
  });

  it("caps utilization at 1 even when over the cap", () => {
    const agents = [
      agent({ id: 1, endpoint: "llama:8080", activeEndpoint: "llama:8080", activeLastSeen: now - 1_000 }),
      agent({ id: 2, endpoint: "llama:8080", activeEndpoint: "llama:8080", activeLastSeen: now - 1_000 }),
      agent({ id: 3, endpoint: "llama:8080", activeEndpoint: "llama:8080", activeLastSeen: now - 1_000 }),
    ];
    const payload = buildAgentHealth(agents, { ...T, maxPerEndpoint: 2 });
    const util = payload.endpoints.find((e) => e.key === "llama:8080")!;
    expect(util.active).toBe(3);
    expect(util.utilization).toBe(1);
  });

  it("carries the current task issue id for busy agents", () => {
    const agents = [
      agent({ activeLastSeen: now - 5_000, lastActivityAt: now - 5_000, taskIssueId: 215 }),
    ];
    const payload = buildAgentHealth(agents, { ...T, maxPerEndpoint: 2 });
    expect(payload.agents[0].status).toBe("busy");
    expect(payload.agents[0].taskIssueId).toBe(215);
  });
});
