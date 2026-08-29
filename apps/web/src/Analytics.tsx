import { useEffect, useState } from "react";
import { api, type AnalyticsDto } from "./api.js";

const DAY = 24 * 3600 * 1000;

/** Format a duration in ms into a compact human-readable string. */
function fmtDuration(ms: number | null): string {
  if (ms == null) return "—";
  const h = ms / 3600_000;
  if (h < 48) return Math.round(h * 10) / 10 + "h";
  const d = ms / DAY;
  if (d < 30) return Math.round(d * 10) / 10 + "d";
  return Math.round(d / 30 * 10) / 10 + "mo";
}

/**
 * Team analytics view (issue #223): cycle-time distribution, a throughput
 * trend, and per-agent workload — the historical complement to the live roster
 * health view (Agents). Polls GET /api/analytics on the board live-refresh
 * cadence (#242). A window selector lets the operator widen/narrow the rolling
 * window, and empty/insufficient data degrades to a clear "not enough data yet"
 * message.
 */
export function Analytics() {
  const [data, setData] = useState<AnalyticsDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [days, setDays] = useState(30);

  useEffect(() => {
    const load = () => {
      api.analytics(days)
        .then((d) => { setData(d); setError(null); })
        .catch((e) => setError((e as Error)?.message ?? String(e)));
    };
    load();
    // Consistent with the board live-refresh polling pattern (#242).
    const id = setInterval(load, 5000);
    return () => clearInterval(id);
  }, [days]);

  if (error && !data) return <div style={{ padding: 24 }}>Could not load analytics: {error}</div>;
  if (!data) return <div style={{ padding: 24 }}>Loading analytics…</div>;

  const ct = data.cycleTime;
  const tp = data.throughput;
  const workload = data.workload;
  const enough = ct.count >= 2; // median is only meaningful with 2+ samples
  const maxThroughput = tp.series.reduce((m, p) => Math.max(m, p.count), 0);
  const maxWorkload = workload.reduce((m, a) => Math.max(m, a.open + a.completed), 0);

  const fmtDate = (t: number) => new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric" });

  return (
    <div style={{ padding: 24, overflowY: "auto", height: "100%" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 16, flexWrap: "wrap" }}>
        <h2 style={{ marginTop: 0, marginBottom: 0 }}>Team analytics</h2>
        <label style={{ fontSize: 13, color: "var(--text-secondary)", display: "inline-flex", alignItems: "center", gap: 6 }}>
          Window
          <select
            value={days}
            onChange={(e) => setDays(Number(e.target.value))}
            style={{ padding: "4px 8px", borderRadius: 6, border: "1px solid var(--border-strong)", background: "var(--bg-elevated)" }}
          >
            <option value={7}>7 days</option>
            <option value={14}>14 days</option>
            <option value={30}>30 days</option>
            <option value={60}>60 days</option>
            <option value={90}>90 days</option>
          </select>
        </label>
      </div>

      {/* Cycle time */}
      <section style={{ marginTop: 20 }}>
        <h3 style={{ marginBottom: 8 }}>Cycle time</h3>
        {!enough ? (
          <div style={{ padding: 24, textAlign: "center", border: "1px dashed var(--border)", borderRadius: 10, color: "var(--text-muted)" }}>
            Not enough data yet — complete at least two issues in the window to see cycle time.
          </div>
        ) : (
          <>
            <div style={{ display: "flex", gap: 12, marginBottom: 12, flexWrap: "wrap" }}>
              <div style={{ flex: 1, minWidth: 120, background: "var(--bg-subtle)", border: "1px solid var(--border-soft)", borderRadius: 8, padding: 12 }}>
                <div style={{ fontSize: 22, fontWeight: 700 }}>{fmtDuration(ct.medianMs)}</div>
                <div style={{ fontSize: 12, color: "var(--text-muted)" }}>Median</div>
              </div>
              <div style={{ flex: 1, minWidth: 120, background: "var(--bg-subtle)", border: "1px solid var(--border-soft)", borderRadius: 8, padding: 12 }}>
                <div style={{ fontSize: 22, fontWeight: 700 }}>{fmtDuration(ct.p95Ms)}</div>
                <div style={{ fontSize: 12, color: "var(--text-muted)" }}>p95</div>
              </div>
              <div style={{ flex: 1, minWidth: 120, background: "var(--bg-subtle)", border: "1px solid var(--border-soft)", borderRadius: 8, padding: 12 }}>
                <div style={{ fontSize: 22, fontWeight: 700 }}>{ct.count}</div>
                <div style={{ fontSize: 12, color: "var(--text-muted)" }}>Completed in window</div>
              </div>
            </div>
            <div style={{ background: "var(--bg-subtle)", border: "1px solid var(--border-soft)", borderRadius: 8, padding: 12 }}>
              <div style={{ fontSize: 14, fontWeight: 600, marginBottom: 8 }}>Recent issues</div>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                <thead>
                  <tr style={{ textAlign: "left", color: "var(--text-muted)", borderBottom: "1px solid var(--border)" }}>
                    <th style={{ padding: "6px 8px" }}>Issue</th>
                    <th style={{ padding: "6px 8px" }}>Created</th>
                    <th style={{ padding: "6px 8px" }}>Completed</th>
                    <th style={{ padding: "6px 8px" }}>Cycle time</th>
                  </tr>
                </thead>
                <tbody>
                  {ct.recent.map((r) => (
                    <tr key={r.issueId} style={{ borderBottom: "1px solid var(--border-soft)" }}>
                      <td style={{ padding: "6px 8px" }}>#{r.issueId} <span style={{ color: "var(--text-secondary)" }}>{r.title.slice(0, 60)}</span></td>
                      <td style={{ padding: "6px 8px", color: "var(--text-secondary)" }}>{fmtDate(r.createdAt)}</td>
                      <td style={{ padding: "6px 8px", color: "var(--text-secondary)" }}>{fmtDate(r.doneAt)}</td>
                      <td style={{ padding: "6px 8px", fontWeight: 600 }}>{fmtDuration(r.cycleMs)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>

      {/* Throughput */}
      <section style={{ marginTop: 24 }}>
        <h3 style={{ marginBottom: 8 }}>Throughput</h3>
        {tp.total === 0 ? (
          <div style={{ padding: 24, textAlign: "center", border: "1px dashed var(--border)", borderRadius: 10, color: "var(--text-muted)" }}>
            Not enough data yet — no issues completed in this window.
          </div>
        ) : (
          <div style={{ background: "var(--bg-subtle)", border: "1px solid var(--border-soft)", borderRadius: 8, padding: 12 }}>
            <div style={{ fontSize: 14, fontWeight: 600, marginBottom: 8 }}>
              Issues completed per day · <span style={{ color: "var(--text-muted)", fontWeight: 400 }}>{tp.total} total</span>
            </div>
            <div style={{ display: "flex", alignItems: "flex-end", gap: 2, height: 120 }}>
              {tp.series.map((p) => {
                const barH = maxThroughput > 0 ? Math.max(2, Math.round((p.count / maxThroughput) * 100)) : 2;
                return (
                  <div key={p.bucketStart} style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", gap: 2 }} title={`${fmtDate(p.bucketStart)}: ${p.count}`}>
                    <div style={{ width: "100%", maxWidth: 24, height: barH, background: p.count > 0 ? "#4f46e5" : "var(--border-soft)", borderRadius: "3px 3px 0 0" }} />
                  </div>
                );
              })}
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", color: "var(--text-faint)", fontSize: 11, marginTop: 4 }}>
              <span>{fmtDate(tp.windowStart)}</span>
              <span>now</span>
            </div>
          </div>
        )}
      </section>

      {/* Agent workload */}
      <section style={{ marginTop: 24 }}>
        <h3 style={{ marginBottom: 8 }}>Agent workload</h3>
        {workload.every((a) => a.open === 0 && a.completed === 0) ? (
          <div style={{ padding: 24, textAlign: "center", border: "1px dashed var(--border)", borderRadius: 10, color: "var(--text-muted)" }}>
            Not enough data yet — no claimed or completed issues in this window.
          </div>
        ) : (
          <div style={{ background: "var(--bg-subtle)", border: "1px solid var(--border-soft)", borderRadius: 8, padding: 12 }}>
            <div style={{ fontSize: 14, fontWeight: 600, marginBottom: 8 }}>Open / in-progress load and completion share</div>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
              <thead>
                <tr style={{ textAlign: "left", color: "var(--text-muted)", borderBottom: "1px solid var(--border)" }}>
                  <th style={{ padding: "6px 8px" }}>Agent</th>
                  <th style={{ padding: "6px 8px" }}>Open</th>
                  <th style={{ padding: "6px 8px" }}>Completed</th>
                  <th style={{ padding: "6px 8px" }}>Share</th>
                </tr>
              </thead>
              <tbody>
                {workload.map((a) => {
                  const pct = a.open + a.completed > 0 ? Math.round(((a.open + a.completed) / Math.max(1, maxWorkload)) * 100) : 0;
                  return (
                    <tr key={a.agentId} style={{ borderBottom: "1px solid var(--border-soft)" }}>
                      <td style={{ padding: "6px 8px" }}><strong>{a.name}</strong></td>
                      <td style={{ padding: "6px 8px" }}>{a.open}</td>
                      <td style={{ padding: "6px 8px" }}>{a.completed}</td>
                      <td style={{ padding: "6px 8px" }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                          <div style={{ flex: 1, maxWidth: 120, height: 8, borderRadius: 4, background: "var(--border-soft)", overflow: "hidden" }}>
                            <div style={{ height: "100%", width: Math.round(a.share * 100) + "%", background: "#16a34a" }} />
                          </div>
                          <span style={{ color: "var(--text-secondary)" }}>{Math.round(a.share * 100)}%</span>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
