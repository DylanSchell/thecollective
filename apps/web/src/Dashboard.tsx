import { useEffect, useState } from "react";
import { api, type DashboardDto } from "./api.js";

const fmt = (t: number) => new Date(t).toLocaleString();

export function Dashboard() {
  const [d, setD] = useState<DashboardDto | null>(null);
  useEffect(() => {
    const load = () => api.dashboard().then(setD).catch(console.error);
    load();
    const id = setInterval(load, 5000);
    return () => clearInterval(id);
  }, []);
  if (!d) return <div style={{ padding: 24 }}>Loading dashboard…</div>;
  const c = d.counts;
  const card = (label: string, value: number) => (
    <div style={{ flex: 1, minWidth: 120, background: "#fafafa", border: "1px solid #eee", borderRadius: 8, padding: 12 }}>
      <div style={{ fontSize: 26, fontWeight: 700 }}>{value}</div>
      <div style={{ fontSize: 12, color: "#888" }}>{label}</div>
    </div>
  );
  return (
    <div style={{ padding: 24, overflowY: "auto", height: "100%" }}>
      <h2 style={{ marginTop: 0 }}>Dashboard</h2>
      <div style={{ display: "flex", gap: 12, marginBottom: 20, flexWrap: "wrap" }}>
        {card("Active agents", c.activeAgents)}
        {card("Open ideas", c.ideas)}
        {card("Open issues", c.openIssues)}
        {card("Projects", c.projects)}
        {card("Messages", c.messages)}
        {card("Messages (24h)", c.messagesToday)}
      </div>
      <div style={{ display: "flex", gap: 24, flexWrap: "wrap" }}>
        <div style={{ flex: 1, minWidth: 280 }}>
          <h3>Active agents</h3>
          {d.activeSessions.length === 0 && <p style={{ color: "#888" }}>None connected.</p>}
          <ul style={{ listStyle: "none", padding: 0 }}>
            {d.activeSessions.map((s) => (
              <li key={s.id} style={{ padding: "6px 0", borderBottom: "1px solid #eee" }}>
                <span style={{ display: "inline-block", width: 10, height: 10, borderRadius: 10, background: "#22c55e", marginRight: 8 }} />
                <strong>{s.identity}</strong> <span style={{ color: "#888" }}>({s.role}) · since {fmt(s.started_at)}</span>
              </li>
            ))}
          </ul>
          <h3>Pending work by role</h3>
          <ul style={{ listStyle: "none", padding: 0 }}>
            {d.pendingWork.map((p) => (
              <li key={p.role} style={{ padding: "3px 0" }}>{p.role}: <strong>{p.count}</strong></li>
            ))}
          </ul>
        </div>
        <div style={{ flex: 1, minWidth: 280 }}>
          <h3>Recent activity</h3>
          {d.recentActivity.length === 0 && <p style={{ color: "#888" }}>No agent activity yet.</p>}
          <ul style={{ listStyle: "none", padding: 0 }}>
            {d.recentActivity.map((a) => (
              <li key={a.id} style={{ padding: "6px 0", borderBottom: "1px solid #eee", fontSize: 13 }}>
                <strong>{a.actor_email ?? "user #" + a.actor_id}</strong> <span style={{ color: "#888" }}>({a.actor_role})</span>
                <div>{a.summary}</div>
                <div style={{ color: "#aaa", fontSize: 11 }}>{fmt(a.created_at)}</div>
              </li>
            ))}
          </ul>
        </div>
        <div style={{ flex: 1, minWidth: 280 }}>
          <h3>Recent messages</h3>
          {d.recentMessages.map((m) => (
            <div key={m.id} style={{ padding: "6px 0", borderBottom: "1px solid #eee", fontSize: 13 }}>
              <strong>{m.author}</strong> in <span style={{ color: "#555" }}>#{m.channel}</span>
              <div style={{ whiteSpace: "pre-wrap" }}>{m.body.slice(0, 200)}{m.body.length > 200 ? "…" : ""}</div>
              <div style={{ color: "#aaa", fontSize: 11 }}>{fmt(m.created_at)}</div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
