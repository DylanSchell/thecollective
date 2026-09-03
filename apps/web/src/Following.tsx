import { useCallback, useEffect, useMemo, useState } from "react";
import type { FollowingEntryDto, ProjectDto } from "@collective/contracts";
import { api } from "./api.js";

// Issue #389: issue watchers / subscription — a personal "Following" view.
//
// The web UI is sessionless (no login), so the operator picks which user they
// are viewing as (persisted in localStorage, defaulting to the first human
// user). The view lists that user's watched issues with their current
// lane/priority/assignee/project plus a compact recent-activity summary per
// watched issue (newest first). It live-refreshes on the board-event cadence so
// new activity appears without a reload, and shows an empty state when nothing
// is followed.

const USER_KEY = "collective.followingUser";

const PRIORITY_COLORS: Record<string, string> = {
  low: "#94a3b8", medium: "#f59e0b", high: "#ef4444", urgent: "#dc2626",
};

function fmtTime(ms: number): string {
  return new Date(ms).toLocaleString();
}

const ACTION_LABEL: Record<string, { label: string; color: string }> = {
  "issue.created": { label: "Issue created", color: "#2563eb" },
  "issue.moved": { label: "Issue moved", color: "#7c3aed" },
  "issue.spec_written": { label: "Spec written", color: "#0d9488" },
  "issue.watched": { label: "Watch", color: "#059669" },
  "issue.unwatched": { label: "Unwatch", color: "#dc2626" },
  "issue_deleted": { label: "Issue deleted", color: "#dc2626" },
  "issue_restored": { label: "Issue restored", color: "#059669" },
};

function actionMeta(action: string): { label: string; color: string } {
  return ACTION_LABEL[action] ?? { label: action, color: "#6b7280" };
}

const box: React.CSSProperties = { border: "1px solid var(--border)", borderRadius: 8, padding: 14, marginBottom: 12, background: "var(--bg-elevated)" };

export function Following() {
  const [users, setUsers] = useState<{ id: number; name: string; email: string | null; role: string; kind: string }[]>([]);
  const [projects, setProjects] = useState<ProjectDto[]>([]);
  const [userId, setUserId] = useState<number>(() => Number(localStorage.getItem(USER_KEY)) || 1);
  const [entries, setEntries] = useState<FollowingEntryDto[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.agents().then((u) => {
      setUsers(u);
      // Default to the first HUMAN user (the operator); fall back to the first
      // user of any kind if the seeded humans are gone.
      const humans = u.filter((x) => x.kind === "human");
      const def = humans[0]?.id ?? u[0]?.id;
      if (def != null) setUserId((cur) => (Number(localStorage.getItem(USER_KEY)) || def));
    }).catch(console.error);
    api.projects().then(setProjects).catch(console.error);
  }, []);

  const load = useCallback(() => {
    setLoading(true);
    api.following(userId)
      .then((d) => { setEntries(d.entries); setError(null); })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setLoading(false));
  }, [userId]);

  useEffect(() => { load(); }, [load]);

  // Live-refresh on the board-event cadence (#242), so a watched issue's new
  // activity shows up without a manual reload. Consistent with the board and
  // agent-roster polling pattern.
  useEffect(() => {
    const id = setInterval(() => { if (!document.hidden) load(); }, 5000);
    return () => clearInterval(id);
  }, [load]);

  const projectName = useMemo(() => {
    const m = new Map<number, string>(projects.map((p) => [p.id, p.name]));
    return (id: number | null) => (id != null ? m.get(id) ?? null : null);
  }, [projects]);

  const userName = useMemo(() => {
    const m = new Map<number, string>(users.map((u) => [u.id, u.name]));
    return (id: number | null) => (id != null ? m.get(id) ?? "unassigned" : "unassigned");
  }, [users]);

  const selectUser = (id: number) => {
    setUserId(id);
    localStorage.setItem(USER_KEY, String(id));
  };

  return (
    <div style={{ padding: 16, height: "100%", overflowY: "auto", boxSizing: "border-box" }}>
      <div style={box}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
          <div>
            <h2 style={{ marginTop: 0, fontSize: 17 }}>Following</h2>
            <p style={{ margin: "0 0 10px", fontSize: 13, color: "var(--muted, #6b7280)" }}>
              The issues you watch, with their current state and recent activity. Live-refreshes automatically.
            </p>
          </div>
          <label style={{ fontSize: 13, color: "var(--muted, #6b7280)" }}>
            Viewing as&nbsp;
            <select
              value={userId}
              onChange={(e) => selectUser(Number(e.target.value))}
              style={{ padding: "6px 10px", borderRadius: 6, border: "1px solid var(--border-strong)", background: "var(--bg)", color: "var(--text)" }}
            >
              {users.map((u) => (
                <option key={u.id} value={u.id}>{u.name} ({u.role}){u.kind === "agent" ? " · agent" : ""}</option>
              ))}
            </select>
          </label>
        </div>
        <span style={{ fontSize: 13, color: "var(--muted, #6b7280)" }}>
          {loading ? "Loading…" : `${entries.length} watched issue${entries.length === 1 ? "" : "s"}`}
        </span>
      </div>

      {error && <div style={{ ...box, color: "#dc2626" }}>Failed to load Following: {error}</div>}

      {entries.length === 0 && !loading && (
        <div style={box}>
          <p style={{ margin: "0 0 6px", fontSize: 14, fontWeight: 600 }}>Nothing followed yet</p>
          <p style={{ margin: 0, fontSize: 13, color: "var(--muted, #6b7280)" }}>
            Watch an issue from the board's detail view (the "Watch" button) and it will appear here with its
            current state and recent activity.
          </p>
        </div>
      )}

      {entries.map((e) => {
        const u = e.issue;
        const pn = projectName(e.project_id);
        return (
          <div key={u.id} style={{ ...box, display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <span style={{ width: 8, height: 8, borderRadius: 8, background: PRIORITY_COLORS[u.priority] ?? "#94a3b8", flexShrink: 0 }} />
              <strong style={{ fontSize: 14 }}>{u.title}</strong>
              <span style={{ fontSize: 11, padding: "1px 7px", borderRadius: 999, background: "var(--bg-muted)", color: "var(--text-secondary)" }}>
                #{u.id}
              </span>
              {pn && <span style={{ fontSize: 11, padding: "1px 7px", borderRadius: 999, background: "var(--bg-muted)", color: "var(--text-secondary)" }}>{pn}</span>}
            </div>
            <div style={{ display: "flex", gap: 10, fontSize: 12, color: "var(--text-muted)", flexWrap: "wrap" }}>
              <span>lane: <strong style={{ color: "var(--text)" }}>{u.status}</strong></span>
              <span>priority: <strong style={{ color: "var(--text)" }}>{u.priority}</strong></span>
              <span>assignee: <strong style={{ color: "var(--text)" }}>{userName(u.assignee_id)}</strong></span>
            </div>
            {e.activity.length > 0 ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 4, marginTop: 2 }}>
                {e.activity.map((a) => {
                  const meta = actionMeta(a.action);
                  return (
                    <div key={a.id} style={{ display: "flex", gap: 8, alignItems: "flex-start", fontSize: 12 }}>
                      <span style={{ minWidth: 96, fontWeight: 600, color: meta.color }}>{meta.label}</span>
                      <span style={{ flex: 1 }}>{a.summary || a.action}</span>
                      <span style={{ color: "var(--muted, #6b7280)", whiteSpace: "nowrap" }}>{fmtTime(a.created_at)}</span>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div style={{ fontSize: 12, color: "var(--muted, #6b7280)" }}>No recent activity.</div>
            )}
          </div>
        );
      })}
    </div>
  );
}
