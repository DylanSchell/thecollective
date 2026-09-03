/**
 * Agent-roster health payload builder (issue #215).
 *
 * Pure, DOM-free functions so the status derivation and per-endpoint concurrency
 * accounting can be unit-tested in isolation (see agent-health.test.ts). The API
 * route collects the roster + live/persisted session signals and hands them here.
 *
 * Status model — four states derived from the last-heartbeat age + recent tool
 * activity (NOT a timer, so the payload is always a snapshot of "now"):
 *   busy     — a live session with a fresh heartbeat AND recent tool activity
 *              (the agent is actively working).
 *   idle     — a live session with a fresh heartbeat but no recent tool activity
 *              (connected / waiting, heartbeating but not producing tokens).
 *   cooldown — no live session, but one ended recently (within the cooldown
 *              window) — it just finished a run and is resting.
 *   offline  — no live session (and no recently-ended one) — not running.
 */

export type AgentStatus = "busy" | "idle" | "offline" | "cooldown";

export const AGENT_STATUSES: readonly AgentStatus[] = ["busy", "idle", "offline", "cooldown"] as const;

/** Per-agent signals the route assembles from live + persisted session state. */
export interface AgentHealthInput {
  id: number;
  name: string;
  email: string | null;
  role: string;
  /** The agent's resolved endpoint (host:port concurrency key), if resolvable. */
  endpoint: string | null;
  /** Last heartbeat of a live active session (null when no live session). */
  activeLastSeen: number | null;
  /** Endpoint of the live active session (host:port concurrency key), if any. */
  activeEndpoint: string | null;
  /** Persisted last-token activity timestamp (the worker's real token flow). */
  lastActivityAt: number | null;
  /** Most recent ended session's ended_at (cooldown signal). */
  lastEndedAt: number | null;
  /** The in_progress issue currently claimed by this agent (current task). */
  taskIssueId: number | null;
  /** Issue #485: true when this agent was killed (operator kill / force-delete)
   *  within the kill cooldown — a distinct terminal indicator on the roster. */
  terminated: boolean;
}

export interface HealthThresholds {
  /** "now" for the snapshot — injected so tests can pin time. */
  now: number;
  /** A heartbeat older than this means the session is effectively dead -> offline. */
  offlineAfterMs: number;
  /** No tool activity within this means the live agent is idle, not busy. */
  idleAfterMs: number;
  /** A session ended within this window puts the agent in cooldown. */
  cooldownMs: number;
}

export interface EndpointUtilization {
  key: string;
  active: number;
  maxPerEndpoint: number;
  /** 0..1 fraction of the per-endpoint concurrency cap currently in use. */
  utilization: number;
}

export interface AgentHealthEntry extends AgentHealthInput {
  status: AgentStatus;
  /** Live concurrency count on this agent's resolved endpoint. */
  endpointActive: number;
}

export interface AgentHealthPayload {
  agents: AgentHealthEntry[];
  summary: Record<AgentStatus, number>;
  endpoints: EndpointUtilization[];
  maxPerEndpoint: number;
  generatedAt: number;
}

/**
 * Derive a single agent's status from the heartbeat + activity signals. Pure and
 * deterministic on its inputs, so it is directly unit-testable.
 */
export function deriveStatus(a: AgentHealthInput, t: HealthThresholds): AgentStatus {
  // A live session with a fresh heartbeat -> busy (working) or idle (waiting).
  if (a.activeLastSeen != null && t.now - a.activeLastSeen < t.offlineAfterMs) {
    return a.lastActivityAt != null && t.now - a.lastActivityAt < t.idleAfterMs ? "busy" : "idle";
  }
  // No live session (or its heartbeat already lapsed -> effectively offline).
  // A recently-ended session is resting (cooldown); otherwise it is offline.
  if (a.lastEndedAt != null && t.now - a.lastEndedAt < t.cooldownMs) return "cooldown";
  return "offline";
}

/**
 * Build the full health payload for the roster: per-agent status + endpoint
 * concurrency, the by-status summary, and per-endpoint cap utilization.
 */
export function buildAgentHealth(
  agents: AgentHealthInput[],
  t: HealthThresholds & { maxPerEndpoint: number },
): AgentHealthPayload {
  // Live concurrency per endpoint comes from the LIVE sessions' endpoints —
  // the same source the per-endpoint connect gate counts, so "utilization"
  // here mirrors what a next connect would be measured against.
  const endpointActive = new Map<string, number>();
  for (const a of agents) {
    if (a.activeEndpoint) endpointActive.set(a.activeEndpoint, (endpointActive.get(a.activeEndpoint) ?? 0) + 1);
  }

  const entries: AgentHealthEntry[] = agents.map((a) => {
    const status = deriveStatus(a, t);
    const key = a.endpoint ?? a.activeEndpoint ?? null;
    return { ...a, status, endpointActive: key ? (endpointActive.get(key) ?? 0) : 0 };
  });

  const summary: Record<AgentStatus, number> = { busy: 0, idle: 0, offline: 0, cooldown: 0 };
  for (const e of entries) summary[e.status]++;

  // Surface every resolved endpoint so an operator sees cap utilization even on
  // endpoints that are currently idle (e.g. a shared LLM endpoint at 2/2 near cap).
  const keys = new Set<string>();
  for (const a of agents) if (a.endpoint) keys.add(a.endpoint);
  const endpoints: EndpointUtilization[] = [...keys].sort().map((k) => ({
    key: k,
    active: endpointActive.get(k) ?? 0,
    maxPerEndpoint: t.maxPerEndpoint,
    utilization: t.maxPerEndpoint > 0 ? Math.min(1, (endpointActive.get(k) ?? 0) / t.maxPerEndpoint) : 0,
  }));

  return { agents: entries, summary, endpoints, maxPerEndpoint: t.maxPerEndpoint, generatedAt: t.now };
}
