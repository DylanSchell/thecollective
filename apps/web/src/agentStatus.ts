import type { AgentHealthStatus } from "./api.js";

/**
 * Status-dot rendering helpers for the agent-roster health view (issue #215).
 * Pure and DOM-free so they can be unit-tested under Node (see agentStatus.test.ts).
 *
 * Each status maps to a live dot color + a human label + an optional pulse
 * animation (busy agents pulse so an operator sees who is working right now).
 */

export const STATUS_LABELS: Record<AgentHealthStatus, string> = {
  busy: "busy",
  idle: "idle",
  offline: "offline",
  cooldown: "cooldown",
};

export const STATUS_COLORS: Record<AgentHealthStatus, string> = {
  busy: "#22c55e", // green — actively working
  idle: "#f59e0b", // amber — connected, waiting
  offline: "#d1d5db", // gray — not running
  cooldown: "#60a5fa", // blue — just finished, resting
};

export const STATUS_ORDER: readonly AgentHealthStatus[] = ["busy", "idle", "cooldown", "offline"] as const;

/** Whether the status dot should pulse (only busy agents animate). */
export function statusPulses(status: AgentHealthStatus): boolean {
  return status === "busy";
}

/** The inline style for a status dot of the given status (size in px). */
export function statusDotStyle(status: AgentHealthStatus, size = 10): Record<string, string | number> {
  return {
    display: "inline-block",
    width: size,
    height: size,
    borderRadius: size,
    background: STATUS_COLORS[status],
    flexShrink: 0,
    ...(statusPulses(status) ? { animation: "livepulse 1.5s infinite" } : {}),
  };
}

/** Human summary line, e.g. "5 busy, 2 idle, 1 offline". */
export function statusSummary(summary: Record<AgentHealthStatus, number>): string {
  const parts = STATUS_ORDER
    .filter((s) => summary[s] > 0)
    .map((s) => `${summary[s]} ${STATUS_LABELS[s]}`);
  return parts.length > 0 ? parts.join(", ") : "0 agents";
}
