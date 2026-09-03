import { useEffect, useMemo, useState, type CSSProperties } from "react";
import type { ActivityDto, ProjectDto } from "@collective/contracts";
import { api } from "./api.js";

/**
 * Activity feed / per-project changelog (issue #197).
 *
 * A read-only, append-only projection of the platform's key state transitions
 * (issue created/moved/reviewed/merged, project stage changes, release/deploy
 * events) with timestamp + actor role + target issue/project. Pick a project to
 * see "what shipped / what changed here and who did it", or "All projects" for
 * the global feed.
 */

const ACTION_LABEL: Record<string, { label: string; color: string }> = {
  "issue.created": { label: "Issue created", color: "#2563eb" },
  "issue.moved": { label: "Issue moved", color: "#7c3aed" },
  "issue.spec_written": { label: "Spec written", color: "#0d9488" },
  "issue.watched": { label: "Watch", color: "#059669" },
  "issue.unwatched": { label: "Unwatch", color: "#dc2626" },
  "issue_deleted": { label: "Issue deleted", color: "#dc2626" },
  "issue_restored": { label: "Issue restored", color: "#059669" },
  "project.created": { label: "Project created", color: "#0891b2" },
  "project.stage_changed": { label: "Project stage changed", color: "#0891b2" },
  "project.git_created": { label: "Git repo created", color: "#0891b2" },
  "release.created": { label: "Release created", color: "#d97706" },
  "release.stage_changed": { label: "Release lifecycle changed", color: "#d97706" },
  "session.start": { label: "Session started", color: "#6b7280" },
  "session.end": { label: "Session ended", color: "#6b7280" },
  "update_issue": { label: "System transition", color: "#6b7280" },
};

function actionMeta(action: string): { label: string; color: string } {
  return ACTION_LABEL[action] ?? { label: action, color: "#6b7280" };
}

const box: CSSProperties = { border: "1px solid var(--border)", borderRadius: 8, padding: 14, marginBottom: 12, background: "var(--bg-elevated)" };
const field: CSSProperties = { padding: "6px 10px", borderRadius: 6, border: "1px solid var(--border-strong)", marginRight: 6, background: "var(--bg)" };

function fmtTime(ms: number): string {
  return new Date(ms).toLocaleString();
}

export function Changelog() {
  const [projects, setProjects] = useState<ProjectDto[]>([]);
  const [projectId, setProjectId] = useState<string>(""); // "" = all projects (global feed)
  const [entries, setEntries] = useState<ActivityDto[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.projects().then(setProjects).catch(console.error);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    const load = async () => {
      try {
        if (!projectId) {
          const global = await api.activity(200);
          if (!cancelled) setEntries(global);
        } else {
          const feed = await api.projectActivity(Number(projectId));
          if (!cancelled) setEntries(feed.entries);
        }
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    load();
    return () => { cancelled = true; };
  }, [projectId]);

  const projectName = useMemo(() => {
    if (!projectId) return "All projects";
    return projects.find((p) => p.id === Number(projectId))?.name ?? "Unknown project";
  }, [projectId, projects]);

  return (
    <div style={{ padding: 16, height: "100%", overflowY: "auto", boxSizing: "border-box" }}>
      <div style={box}>
        <h2 style={{ marginTop: 0, fontSize: 17 }}>Activity / Changelog</h2>
        <p style={{ margin: "0 0 10px", fontSize: 13, color: "var(--muted, #6b7280)" }}>
          A read-only, append-only record of key state transitions. Pick a project to see its changelog, or keep
          “All projects” for the global feed.
        </p>
        <select value={projectId} onChange={(e) => setProjectId(e.target.value)} style={field}>
          <option value="">All projects</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>{p.name}</option>
          ))}
        </select>
        <span style={{ fontSize: 13, color: "var(--muted, #6b7280)" }}>{loading ? "Loading…" : `${entries.length} entr${entries.length === 1 ? "y" : "ies"}`}</span>
      </div>

      {error && <div style={{ ...box, color: "#dc2626" }}>Failed to load activity: {error}</div>}

      <div style={{ fontSize: 13, color: "var(--muted, #6b7280)", marginBottom: 8 }}>
        Showing activity for <strong>{projectName}</strong>
      </div>

      {entries.length === 0 && !loading && (
        <div style={box}>No activity recorded yet.</div>
      )}

      {entries.map((e) => {
        const meta = actionMeta(e.action);
        const target = e.issue_id != null
          ? `#${e.issue_id}${e.issue_title ? " " + e.issue_title : ""}`
          : e.project_id != null
            ? e.project_name ?? `project #${e.project_id}`
            : null;
        return (
          <div key={e.id} style={{ ...box, display: "flex", gap: 10, alignItems: "flex-start", padding: 10 }}>
            <span style={{ minWidth: 130, fontSize: 12, fontWeight: 600, color: meta.color }}>{meta.label}</span>
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: 13 }}>{e.summary || e.action}</div>
              {target && <div style={{ fontSize: 12, color: "var(--muted, #6b7280)", marginTop: 2 }}>→ {target}</div>}
            </div>
            <div style={{ fontSize: 12, color: "var(--muted, #6b7280)", textAlign: "right" }}>
              <div>{e.actor_role ?? "operator"}</div>
              <div>{e.actor_email ?? ""}</div>
              <div>{fmtTime(e.created_at)}</div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
