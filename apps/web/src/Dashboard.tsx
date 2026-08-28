import { useEffect, useState, type ReactNode } from "react";
import type { IdeaDto, ProjectDto } from "@collective/contracts";
import { api, type DashboardDto } from "./api.js";
import { ProjectConfig } from "./ProjectConfig.js";

const fmt = (t: number) => new Date(t).toLocaleString();

interface AgentRow { id: number; name: string; email: string | null; role: string; kind: string; }
interface SessionRow { id: number; identity: string; role: string; status: string; started_at: number; ended_at: number | null; has_trace: boolean; }

export function Dashboard() {
  const [d, setD] = useState<DashboardDto | null>(null);
  const [agents, setAgents] = useState<AgentRow[]>([]);
  const [projects, setProjects] = useState<ProjectDto[]>([]);
  const [ideas, setIdeas] = useState<IdeaDto[]>([]);
  const [sessions, setSessions] = useState<SessionRow[]>([]);
  const [configProject, setConfigProject] = useState<ProjectDto | null>(null);
  const [traceSession, setTraceSession] = useState<SessionRow | null>(null);
  const [traceHtml, setTraceHtml] = useState<string | null>(null);
  const [traceLoading, setTraceLoading] = useState(false);
  const [traceError, setTraceError] = useState<string | null>(null);
  useEffect(() => {
    if (!traceSession) { setTraceHtml(null); setTraceError(null); return; }
    const load = () => {
      setTraceLoading(true);
      setTraceError(null);
      api.sessionTrace(traceSession.id)
        .then((t) => { setTraceHtml(t.trace); if (!t.trace) setTraceError("No trace recorded for this session."); })
        .catch((e) => setTraceError("Could not load trace: " + (e?.message ?? e)))
        .finally(() => setTraceLoading(false));
    };
    load();
    // LIVE session traces: the worker re-exports its HTML once a minute, so
    // refresh while the modal is open to follow a running session.
    const id = setInterval(load, 30_000);
    return () => clearInterval(id);
  }, [traceSession]);
  // ?trace=<sessionId> (e.g. from the board's "view live session" link): open
  // that session's trace once its row is loaded.
  const [pendingTraceId, setPendingTraceId] = useState<number | null>(() => {
    const m = window.location.search.match(/[?&]trace=(\d+)/);
    return m ? Number(m[1]) : null;
  });
  useEffect(() => {
    if (pendingTraceId == null || sessions.length === 0) return;
    const row = sessions.find((s) => s.id === pendingTraceId);
    if (row) { setTraceSession(row); setPendingTraceId(null); }
  }, [sessions, pendingTraceId]);
  useEffect(() => {
    const load = () => {
      api.dashboard().then(setD).catch(console.error);
      api.agents().then(setAgents).catch(console.error);
      api.projects().then(setProjects).catch(console.error);
      api.ideas().then(setIdeas).catch(console.error);
      api.sessions(30).then(setSessions).catch(console.error);
    };
    load();
    const id = setInterval(load, 5000);
    return () => clearInterval(id);
  }, []);
  if (!d) return <div style={{ padding: 24 }}>Loading dashboard…</div>;
  const c = d.counts;
  const card = (label: string, value: number) => (
    <div style={{ flex: 1, minWidth: 120, background: "var(--bg-subtle)", border: "1px solid var(--border-soft)", borderRadius: 8, padding: 12 }}>
      <div style={{ fontSize: 26, fontWeight: 700 }}>{value}</div>
      <div style={{ fontSize: 12, color: "var(--text-muted)" }}>{label}</div>
    </div>
  );
  const activeIdentities = new Set(d.activeSessions.map((s) => s.identity));
  const panel = (title: string, children: ReactNode) => (
    <div style={{ flex: 1, minWidth: 280 }}>
      <h3 style={{ marginBottom: 8 }}>{title}</h3>
      {children}
    </div>
  );
  const liveColor = (idle: boolean) => (idle ? "#f59e0b" : "#22c55e");
  const ago = (s: number) => {
    if (s < 60) return s + "s ago";
    if (s < 3600) return Math.round(s / 60) + "m ago";
    return Math.round(s / 3600) + "h ago";
  };
  const summaryOf = (a: string | null) => (a ?? "").replace(/^[a-z_]+:?\s*/i, "").slice(0, 90);
  // Deployed apps run on this same host, on each project's own deploy_port
  // (e.g. the dashboard on :3000, a deployed site on :8084). Build the link
  // from the current origin so it always points at the host being viewed.
  const deployUrl = (p: ProjectDto) =>
    p.deployable && p.deploy_port
      ? `${window.location.protocol}//${window.location.hostname}:${p.deploy_port}/`
      : null;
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
      {d.liveWork.length > 0 && (
        <div style={{ marginBottom: 20, border: "1px solid var(--border)", borderRadius: 10, padding: "12px 16px", background: "var(--bg-sunken)" }}>
          <h3 style={{ marginTop: 0, marginBottom: 10, display: "flex", alignItems: "center", gap: 8 }}>
            <span style={{ display: "inline-block", width: 10, height: 10, borderRadius: 10, background: "#22c55e", animation: "livepulse 1.5s infinite" }} />
            Active work now
          </h3>
          {d.liveWork.map((w) => (
            <div key={w.identity} style={{ display: "flex", alignItems: "center", gap: 10, padding: "8px 0", borderBottom: "1px solid var(--border-soft)" }}>
              <span style={{ display: "inline-block", width: 10, height: 10, borderRadius: 10, background: liveColor(w.idle), flexShrink: 0 }} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 13 }}>
                  <strong>{w.identity.split("@")[0]}</strong> <span style={{ color: "var(--text-muted)" }}>({w.role})</span>
                  {w.idle && <span style={{ marginLeft: 8, fontSize: 11, color: "#b45309", fontWeight: 600 }}>idle {ago(w.secondsSinceActivity)}</span>}
                  {!w.idle && w.lastAction && (
                    <span style={{ marginLeft: 8, fontSize: 11, color: "#16a34a", fontWeight: 600 }}>working · {ago(w.secondsSinceActivity)}</span>
                  )}
                </div>
                <div style={{ fontSize: 12, color: "var(--text-secondary)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                  {w.lastAction ? <><code style={{ color: "#4f46e5" }}>{w.lastAction}</code> {summaryOf(w.lastSummary)}</> : "connected, no tool action yet"}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
      <style>{`@keyframes livepulse { 0%,100% { opacity: 1 } 50% { opacity: .35 } }`}</style>
      <div style={{ display: "flex", gap: 24, flexWrap: "wrap", alignItems: "flex-start" }}>
        {panel("Agents & roles", <>
          <ul style={{ listStyle: "none", padding: 0, marginTop: 0 }}>
            {agents.map((a) => {
              const live = activeIdentities.has(a.email ?? a.name);
              return (
                <li key={a.id} style={{ padding: "6px 0", borderBottom: "1px solid var(--border-soft)", fontSize: 13 }}>
                  <span style={{ display: "inline-block", width: 9, height: 9, borderRadius: 9, background: live ? "#22c55e" : "#d1d5db", marginRight: 8 }} />
                  <strong>{a.name}</strong> <span style={{ color: "var(--text-muted)" }}>({a.role}{a.kind === "human" ? ", human" : ""})</span>
                  {live && <span style={{ marginLeft: 8, fontSize: 11, color: "#16a34a", fontWeight: 600 }}>online</span>}
                </li>
              );
            })}
          </ul>
          <h4 style={{ marginBottom: 4, fontSize: 13 }}>Pending work by role</h4>
          <ul style={{ listStyle: "none", padding: 0, marginTop: 0 }}>
            {d.pendingWork.map((p) => (
              <li key={p.role} style={{ padding: "3px 0", fontSize: 13 }}>{p.role}: <strong>{p.count}</strong></li>
            ))}
          </ul>
        </>)}
        {panel("Projects", <>
          {projects.length === 0 && <p style={{ color: "var(--text-muted)" }}>None yet.</p>}
          <ul style={{ listStyle: "none", padding: 0, marginTop: 0 }}>
            {projects.map((p) => {
              const du = deployUrl(p);
              return (
                <li key={p.id} style={{ padding: "6px 0", borderBottom: "1px solid var(--border-soft)", fontSize: 13 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, justifyContent: "space-between" }}>
                    <div>
                      <strong>{p.name}</strong> <span style={{ color: "var(--text-muted)" }}>[{p.status}]</span>
                      {p.deploy_port != null && <span style={{ color: "var(--text-faint)", fontSize: 11 }}> · :{p.deploy_port}</span>}
                    </div>
                    {p.deployable && (
                      <button
                        onClick={() => setConfigProject(p)}
                        title="Configure env vars + host port for this deployment"
                        style={{ fontSize: 11, color: "#4f46e5", background: "none", border: "1px solid #c7d2fe", borderRadius: 6, padding: "2px 8px", cursor: "pointer", whiteSpace: "nowrap" }}
                      >Configure</button>
                    )}
                  </div>
                  {p.repo_url && <div><a href={p.repo_url} target="_blank" rel="noreferrer" style={{ color: "#4f46e5", fontSize: 12 }}>{p.git_repo} ↗</a></div>}
                  {du && <div><a href={du} target="_blank" rel="noreferrer" style={{ color: "#16a34a", fontSize: 12 }}>Deployed app ↗</a></div>}
                  {p.deployable && Object.keys(p.env_vars ?? {}).length > 0 && (
                    <div style={{ color: "var(--text-faint)", fontSize: 11 }}>{Object.keys(p.env_vars!).join(", ")}</div>
                  )}
                </li>
              );
            })}
          </ul>
          <h4 style={{ marginBottom: 4, fontSize: 13 }}>Ideas</h4>
          <ul style={{ listStyle: "none", padding: 0, marginTop: 0 }}>
            {ideas.map((i) => <li key={i.id} style={{ padding: "3px 0", fontSize: 13 }}>{i.title} <span style={{ color: "var(--text-muted)" }}>[{i.status}]</span></li>)}
          </ul>
        </>)}
        {panel("Recent activity", <>
          {d.recentActivity.length === 0 && <p style={{ color: "var(--text-muted)" }}>No agent activity yet.</p>}
          <ul style={{ listStyle: "none", padding: 0, marginTop: 0 }}>
            {d.recentActivity.map((a) => (
              <li key={a.id} style={{ padding: "6px 0", borderBottom: "1px solid var(--border-soft)", fontSize: 13 }}>
                <strong>{a.actor_email ?? "user #" + a.actor_id}</strong> <span style={{ color: "var(--text-muted)" }}>({a.actor_role})</span>
                <div>{a.summary}</div>
                <div style={{ color: "var(--text-faint)", fontSize: 11 }}>{fmt(a.created_at)}</div>
              </li>
            ))}
          </ul>
        </>)}
        {panel("Recent messages", <>
          {d.recentMessages.map((m) => (
            <div key={m.id} style={{ padding: "6px 0", borderBottom: "1px solid var(--border-soft)", fontSize: 13 }}>
              <strong>{m.author}</strong> in <span style={{ color: "var(--text-secondary)" }}>#{m.channel}</span>
              <div style={{ whiteSpace: "pre-wrap" }}>{m.body.slice(0, 200)}{m.body.length > 200 ? "…" : ""}</div>
              <div style={{ color: "var(--text-faint)", fontSize: 11 }}>{fmt(m.created_at)}</div>
            </div>
          ))}
        </>)}
        {panel("Sessions (audit)", <>
          {sessions.length === 0 && <p style={{ color: "var(--text-muted)" }}>No sessions yet.</p>}
          <ul style={{ listStyle: "none", padding: 0, marginTop: 0 }}>
            {sessions.map((s) => {
              const linkable = s.has_trace;
              return (
                <li key={s.id} style={{ padding: "6px 0", borderBottom: "1px solid var(--border-soft)", fontSize: 12 }}>
                  <span style={{ display: "inline-block", width: 8, height: 8, borderRadius: 8, background: s.status === "active" ? "#22c55e" : "#d1d5db", marginRight: 6 }} />
                  <strong>{s.identity}</strong> ({s.role})
                  <div style={{ color: "var(--text-faint)" }}>{fmt(s.started_at)}{s.ended_at ? " → " + fmt(s.ended_at) : " · active"}</div>
                  {linkable && (
                    <button
                      onClick={() => setTraceSession(s)}
                      style={{ marginTop: 4, fontSize: 11, color: "#4f46e5", background: "none", border: "1px solid #c7d2fe", borderRadius: 6, padding: "2px 8px", cursor: "pointer" }}
                    >View trace</button>
                  )}
                </li>
              );
            })}
          </ul>
        </>)}
      </div>
      {configProject && (
        <ProjectConfig
          project={configProject}
          onClose={() => setConfigProject(null)}
          onSaved={(updated) => {
            setProjects((ps) => ps.map((p) => (p.id === updated.id ? updated : p)));
            setConfigProject(null);
          }}
        />
      )}
      {traceSession && (
        <div onClick={() => setTraceSession(null)} style={{ position: "fixed", inset: 0, background: "rgba(15,23,42,.55)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1000, padding: 24 }}>
          <div onClick={(e) => e.stopPropagation()} style={{ background: "var(--bg-elevated)", borderRadius: 12, maxWidth: 860, width: "100%", maxHeight: "86vh", display: "flex", flexDirection: "column", boxShadow: "0 20px 50px rgba(0,0,0,.3)" }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "14px 18px", borderBottom: "1px solid var(--border-soft)" }}>
              <div>
                <strong style={{ fontSize: 14 }}>Session trace</strong>
                <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>{traceSession.identity} ({traceSession.role}) · id #{traceSession.id}{traceSession.ended_at ? " · completed " + fmt(traceSession.ended_at) : ""}</div>
              </div>
              <button onClick={() => setTraceSession(null)} style={{ background: "var(--bg-muted)", border: "none", borderRadius: 8, padding: "4px 10px", cursor: "pointer", fontSize: 13 }}>✕ Close</button>
            </div>
            <div style={{ padding: "8px 18px 18px", overflowY: "auto" }}>
              {traceLoading && <p style={{ color: "var(--text-muted)", fontSize: 13 }}>Loading trace…</p>}
              {!traceLoading && traceError && !traceHtml && <p style={{ color: "#b45309", fontSize: 13 }}>{traceError}</p>}
              {!traceLoading && traceHtml && (
                <iframe title="Session trace" srcDoc={traceHtml} style={{ width: "100%", height: "62vh", border: "1px solid var(--border)", borderRadius: 8, background: "var(--bg-elevated)" }} />
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}