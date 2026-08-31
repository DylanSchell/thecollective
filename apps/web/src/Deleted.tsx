import { useCallback, useEffect, useState, type CSSProperties } from "react";
import type { DeletedIssueDto, ProjectDto } from "@collective/contracts";
import { api } from "./api.js";

// Issue #338 — Deleted view. Lists soft-deleted issues for a project (newest
// first) with their prior lane, priority, deleted-at, and deleted-by, and lets
// the operator restore a chosen one back to its lane (or a chosen lane). The
// restore is additive: it never resurrects the rejected-ideas capture or any
// release/PR association — those were cleared on delete and stay cleared.

const LANES = ["backlog", "todo", "in_progress", "review", "deploy", "done"] as const;

const cell: CSSProperties = { padding: "8px 10px", textAlign: "left", borderBottom: "1px solid var(--border-soft)", fontSize: 13, verticalAlign: "top" };
const th: CSSProperties = { padding: "8px 10px", textAlign: "left", fontSize: 12, color: "var(--text-secondary)", fontWeight: 600, borderBottom: "1px solid var(--border-strong)" };

function laneBadge(lane: string): CSSProperties {
  const colors: Record<string, string> = {
    backlog: "#94a3b8", todo: "#3b82f6", in_progress: "#f59e0b",
    review: "#8b5cf6", deploy: "#0d9488", done: "#16a34a",
  };
  return { background: colors[lane] ?? "#94a3b8", color: "#fff", borderRadius: 4, padding: "2px 8px", fontSize: 11, fontWeight: 600, whiteSpace: "nowrap" };
}

export function Deleted() {
  const [projects, setProjects] = useState<ProjectDto[]>([]);
  const [projectId, setProjectId] = useState<number | "">("");
  const [deleted, setDeleted] = useState<DeletedIssueDto[]>([]);
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [restoringId, setRestoringId] = useState<number | null>(null);

  useEffect(() => { api.projects().then(setProjects).catch(console.error); }, []);

  const load = useCallback(() => {
    setLoading(true);
    const pid = projectId === "" ? undefined : projectId;
    api.deletedIssues(pid)
      .then(setDeleted)
      .catch((e) => setNotice("Failed to load deleted issues: " + ((e as Error).message ?? e)))
      .finally(() => setLoading(false));
  }, [projectId]);

  useEffect(() => { load(); }, [load]);

  const restore = (id: number, lane?: string) => {
    setRestoringId(id);
    setNotice(null);
    api.restoreIssue(id, lane)
      .then(() => { setNotice(`Restored issue #${id}.`); return api.deletedIssues(projectId === "" ? undefined : projectId); })
      .then(setDeleted)
      .catch((e) => setNotice("Restore failed: " + ((e as Error).message ?? e)))
      .finally(() => setRestoringId(null));
  };

  return (
    <div style={{ padding: 16, overflow: "auto", height: "100%", boxSizing: "border-box" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 12, flexWrap: "wrap" }}>
        <h1 style={{ fontSize: 18, margin: 0 }}>Deleted</h1>
        <span style={{ fontSize: 13, color: "var(--text-secondary)" }}>Soft-deleted issues — restore a mis-delete back to its lane.</span>
        <div style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 8 }}>
          <select
            value={projectId}
            onChange={(e) => setProjectId(e.target.value === "" ? "" : Number(e.target.value))}
            style={{ padding: "6px 8px", borderRadius: 6, border: "1px solid var(--border-strong)", background: "var(--bg-elevated)", color: "var(--text)", fontSize: 13 }}
          >
            <option value="">All projects</option>
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <button onClick={load} disabled={loading} style={{ padding: "6px 12px", borderRadius: 6, border: "1px solid var(--border-strong)", background: "var(--bg-elevated)", cursor: "pointer", fontSize: 13 }}>
            {loading ? "Loading…" : "Refresh"}
          </button>
          {/* Optional count badge */}
          {deleted.length > 0 && (
            <span style={{ background: "#dc2626", color: "#fff", borderRadius: 999, padding: "2px 8px", fontSize: 12, fontWeight: 700 }}>{deleted.length} deleted</span>
          )}
        </div>
      </div>

      {notice && <div style={{ marginBottom: 12, padding: "8px 12px", borderRadius: 6, background: "var(--accent-soft)", color: "var(--text)", fontSize: 13 }}>{notice}</div>}

      {deleted.length === 0 && !loading ? (
        <p style={{ color: "var(--text-muted)", fontSize: 13 }}>No soft-deleted issues{projectId !== "" ? " for this project" : ""}.</p>
      ) : (
        <table style={{ width: "100%", borderCollapse: "collapse" }}>
          <thead>
            <tr>
              <th style={th}>Title</th>
              <th style={th}>Prior lane</th>
              <th style={th}>Priority</th>
              <th style={th}>Deleted at</th>
              <th style={th}>Deleted by</th>
              <th style={th}>Restore</th>
            </tr>
          </thead>
          <tbody>
            {deleted.map((d) => (
              <tr key={d.id}>
                <td style={cell}>
                  <strong>{d.title}</strong>
                  <div style={{ fontSize: 11, color: "var(--text-muted)" }}>#{d.id}</div>
                </td>
                <td style={cell}><span style={laneBadge(d.priorLane)}>{d.priorLane}</span></td>
                <td style={cell}>{d.priority}</td>
                <td style={cell}>{d.deletedAt ? new Date(d.deletedAt).toLocaleString() : "—"}</td>
                <td style={cell}>{d.deleted_by ?? "—"}</td>
                <td style={cell}>
                  <button
                    onClick={() => restore(d.id)}
                    disabled={restoringId === d.id}
                    style={{ padding: "4px 10px", borderRadius: 6, border: "none", background: "var(--accent)", color: "#fff", fontWeight: 600, fontSize: 12, cursor: restoringId === d.id ? "default" : "pointer" }}
                  >{restoringId === d.id ? "Restoring…" : "Restore"}</button>
                  <select
                    onChange={(e) => { if (e.target.value) restore(d.id, e.target.value); }}
                    defaultValue=""
                    style={{ marginLeft: 6, padding: "4px 6px", borderRadius: 6, border: "1px solid var(--border-strong)", fontSize: 12 }}
                    title="Restore to a chosen lane"
                  >
                    <option value="">…to lane</option>
                    {LANES.map((l) => <option key={l} value={l}>{l}</option>)}
                  </select>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
