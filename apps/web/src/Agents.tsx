import { useEffect, useState } from "react";
import { api, type AgentHealthDto } from "./api.js";
import { STATUS_LABELS, statusDotStyle, statusSummary } from "./agentStatus.js";

// Issue #485: an agent is killable while it has a live (busy/idle) session —
// the operator can end it and stop the worker from being respawned mid-task.
const KILLABLE: ReadonlySet<string> = new Set(["busy", "idle"]);

/**
 * Live agent-roster health view (issue #215).
 *
 * Surfaces each roster agent's live status (busy / idle / offline / cooldown)
 * with a colored status dot, plus a summary header (counts by status and the
 * per-endpoint concurrency cap utilization). It polls GET /api/agents/health on
 * the board live-refresh cadence (#242) so the view stays current without a
 * manual reload. An empty roster degrades gracefully to an empty state.
 */
export function Agents() {
  const [health, setHealth] = useState<AgentHealthDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [killing, setKilling] = useState<string | null>(null);
  const [killMsg, setKillMsg] = useState<string | null>(null);

  useEffect(() => {
    const load = () => {
      api.agentsHealth()
        .then((h) => { setHealth(h); setError(null); })
        .catch((e) => setError((e as Error)?.message ?? String(e)));
    };
    load();
    // Consistent with the board live-refresh polling pattern (#242).
    const id = setInterval(load, 5000);
    return () => clearInterval(id);
  }, []);

  // Issue #485: kill a running agent. Confirms, then calls the kill endpoint
  // (ends the session + records a kill tombstone so it is not respawned). The
  // roster re-polls on the live-refresh cadence, so the row flips to offline/
  // cooldown on the next tick.
  const killAgent = (a: AgentHealthDto["agents"][number]) => {
    if (!window.confirm(`Kill agent "${a.name}" (${a.email ?? a.role})? This ends its session and stops it from being respawned mid-task.`)) return;
    const reason = window.prompt(`Optional reason for killing "${a.name}" (leave blank to skip):`);
    if (reason === null) return;
    setKilling(a.name);
    setKillMsg(null);
    api.killAgent(a.id, reason.trim() || undefined)
      .then(() => setKillMsg(`Killed ${a.name} — session ended, not respawned until the kill cooldown elapses.`))
      .catch((e) => setKillMsg(`Failed to kill ${a.name}: ${((e as Error).message ?? e)}`))
      .finally(() => setKilling(null));
  };

  const ago = (t: number | null) => {
    if (t == null) return "—";
    const s = Math.max(0, Math.round((Date.now() - t) / 1000));
    if (s < 60) return s + "s ago";
    if (s < 3600) return Math.round(s / 60) + "m ago";
    return Math.round(s / 3600) + "h ago";
  };

  if (error && !health) return <div style={{ padding: 24 }}>Could not load agent health: {error}</div>;
  if (!health) return <div style={{ padding: 24 }}>Loading agent health…</div>;

  const empty = health.agents.length === 0;
  const cap = (active: number, max: number) =>
    `${active}/${max}${max > 0 ? ` (${Math.round((active / max) * 100)}%)` : ""}`;

  return (
    <div style={{ padding: 24, overflowY: "auto", height: "100%" }}>
      <h2 style={{ marginTop: 0 }}>Agents — live roster health</h2>

      {/* Summary header */}
      <div style={{ display: "flex", gap: 12, marginBottom: 16, flexWrap: "wrap" }}>
        <div style={{ flex: 1, minWidth: 200, background: "var(--bg-subtle)", border: "1px solid var(--border-soft)", borderRadius: 8, padding: 12 }}>
          <div style={{ fontSize: 14, fontWeight: 600, marginBottom: 6 }}>Status summary</div>
          <div style={{ fontSize: 15 }}>{statusSummary(health.summary)}</div>
        </div>
        <div style={{ flex: 1.4, minWidth: 260, background: "var(--bg-subtle)", border: "1px solid var(--border-soft)", borderRadius: 8, padding: 12 }}>
          <div style={{ fontSize: 14, fontWeight: 600, marginBottom: 6 }}>Endpoint concurrency (cap {health.maxPerEndpoint} each)</div>
          {health.endpoints.length === 0 ? (
            <div style={{ color: "var(--text-muted)", fontSize: 13 }}>No endpoints configured.</div>
          ) : (
            <ul style={{ listStyle: "none", padding: 0, margin: 0 }}>
              {health.endpoints.map((e) => {
                const pct = Math.round(e.utilization * 100);
                return (
                  <li key={e.key} style={{ padding: "3px 0", fontSize: 13 }}>
                    <span style={{ fontFamily: "monospace" }}>{e.key}</span>{" "}
                    <strong>{cap(e.active, e.maxPerEndpoint)}</strong>
                    <div style={{ height: 6, borderRadius: 3, background: "var(--border-soft)", marginTop: 3, overflow: "hidden" }}>
                      <div style={{ height: "100%", width: pct + "%", background: pct >= 100 ? "#dc2626" : pct >= 75 ? "#f59e0b" : "#22c55e" }} />
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>

      {/* Empty roster */}
      {empty && (
        <div style={{ padding: 32, textAlign: "center", border: "1px dashed var(--border)", borderRadius: 10, color: "var(--text-muted)" }}>
          No agents in the roster yet.
        </div>
      )}

      {/* Roster list */}
      {!empty && (
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
          <thead>
            <tr style={{ textAlign: "left", color: "var(--text-muted)", borderBottom: "1px solid var(--border)" }}>
              <th style={{ padding: "6px 8px" }}>Agent</th>
              <th style={{ padding: "6px 8px" }}>Role</th>
              <th style={{ padding: "6px 8px" }}>Status</th>
              <th style={{ padding: "6px 8px" }}>Last heartbeat</th>
              <th style={{ padding: "6px 8px" }}>Current task</th>
              <th style={{ padding: "6px 8px" }}>Endpoint</th>
              <th style={{ padding: "6px 8px" }}>Action</th>
            </tr>
          </thead>
          <tbody>
            {health.agents.map((a) => (
              <tr key={a.id} style={{ borderBottom: "1px solid var(--border-soft)" }}>
                <td style={{ padding: "8px" }}><strong>{a.name}</strong></td>
                <td style={{ padding: "8px", color: "var(--text-secondary)" }}>{a.role}</td>
                <td style={{ padding: "8px" }}>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    {a.terminated ? (
                      <span style={{ width: 10, height: 10, borderRadius: 10, background: "#dc2626", flexShrink: 0 }} />
                    ) : (
                      <span style={statusDotStyle(a.status)} />
                    )}
                    <span style={{ fontWeight: 600 }}>{a.terminated ? "terminated" : STATUS_LABELS[a.status]}</span>
                  </span>
                </td>
                <td style={{ padding: "8px", color: "var(--text-secondary)" }}>{ago(a.activeLastSeen)}</td>
                <td style={{ padding: "8px", color: "var(--text-secondary)" }}>
                  {a.taskIssueId != null ? <a href={`/board`} style={{ color: "#4f46e5" }}>#{a.taskIssueId}</a> : "—"}
                </td>
                <td style={{ padding: "8px" }}>
                  {a.endpoint ? (
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                      <span style={{ fontFamily: "monospace" }}>{a.endpoint}</span>
                      <span style={{ color: "var(--text-faint)", fontSize: 11 }}>{a.endpointActive} active</span>
                    </span>
                  ) : (
                    <span style={{ color: "var(--text-faint)" }}>—</span>
                  )}
                </td>
                <td style={{ padding: "8px" }}>
                  {KILLABLE.has(a.status) ? (
                    <button
                      onClick={(e) => { e.stopPropagation(); killAgent(a); }}
                      disabled={killing === a.name}
                      title={`End ${a.name}'s session and stop it from being respawned`}
                      style={{ fontSize: 12, padding: "3px 10px", borderRadius: 6, border: "1px solid var(--danger-border)", background: "transparent", color: "var(--danger-text)", cursor: killing === a.name ? "wait" : "pointer" }}
                    >
                      {killing === a.name ? "Killing…" : "Kill"}
                    </button>
                  ) : (
                    <span style={{ color: "var(--text-faint)", fontSize: 12 }}>—</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {killMsg && <div style={{ marginTop: 12, fontSize: 13, padding: "8px 12px", borderRadius: 8, border: "1px solid var(--border)", background: "var(--bg-subtle)" }}>{killMsg}</div>}
    </div>
  );
}
