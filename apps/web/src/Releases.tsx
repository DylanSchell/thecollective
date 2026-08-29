import { useEffect, useMemo, useState, type CSSProperties } from "react";
import type { IssueDto, ProjectDto } from "@collective/contracts";
import { api, type ReleaseDetailDto } from "./api.js";
import type { ReleaseChangelogDto } from "@collective/contracts";

const STATUS_COLOR: Record<string, string> = {
  draft: "#6b7280", ready: "#2563eb", deploying: "#d97706", deployed: "#059669", rolled_back: "#dc2626",
};

const box: CSSProperties = { border: "1px solid var(--border)", borderRadius: 8, padding: 14, marginBottom: 12, background: "var(--bg-elevated)" };
const btn: CSSProperties = { padding: "5px 12px", borderRadius: 6, border: "1px solid #4f46e5", background: "var(--accent-soft)", color: "var(--accent-text)", cursor: "pointer", fontWeight: 600 };
const field: CSSProperties = { padding: "5px 8px", borderRadius: 6, border: "1px solid var(--border-strong)", marginRight: 6 };

export function Releases() {
  const [list, setList] = useState<{ release: ReleaseDetailDto["release"]; readiness: ReleaseDetailDto["readiness"] }[]>([]);
  const [selected, setSelected] = useState<ReleaseDetailDto | null>(null);
  const [changelog, setChangelog] = useState<ReleaseChangelogDto | null>(null);
  const [newName, setNewName] = useState("");
  const [newProjectId, setNewProjectId] = useState<string>("");
  const [projects, setProjects] = useState<ProjectDto[]>([]);
  const [issues, setIssues] = useState<IssueDto[]>([]);
  const [addIssueId, setAddIssueId] = useState<string>("");
  const [filterProjectId, setFilterProjectId] = useState<string>(""); // "" = all projects

  const load = async () => {
    try {
      const releases = await api.releases();
      const details = await Promise.all(releases.map(async (r) => api.release(r.id)));
      setList(details.map((d) => ({ release: d.release, readiness: d.readiness })));
      if (selected) {
        const fresh = details.find((d) => d.release.id === selected.release.id);
        setSelected(fresh ?? null);
      }
    } catch (e) { console.error(e); }
  };
  useEffect(() => { load(); }, []);
  useEffect(() => {
    api.projects().then(setProjects).catch(console.error);
    api.issues({}).then(setIssues).catch(console.error);
  }, []);

  const projectById = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);
  const unassignedIssues = useMemo(() => issues.filter((i) => i.status !== "done" && i.release_id == null), [issues]);

  const filteredList = useMemo(() => {
    if (!filterProjectId) return list;
    return list.filter(({ release }) => String(release.project_id) === filterProjectId);
  }, [list, filterProjectId]);

  const filterProjectName = useMemo(() => {
    if (!filterProjectId) return "All projects";
    const proj = projectById.get(Number(filterProjectId));
    return proj ? proj.name : "Unknown";
  }, [filterProjectId, projectById]);

  const create = async () => {
    if (!newName.trim()) return;
    await api.createRelease({ name: newName.trim(), projectId: newProjectId ? Number(newProjectId) : undefined });
    setNewName(""); setNewProjectId("");
    load();
  };

  const deploy = async (id: number) => {
    try { await api.triggerDeploy(id); } catch (e) { alert(e instanceof Error ? e.message : String(e)); }
    load();
  };

  const assignIssue = async (issueId: number) => {
    if (!selected) return;
    try {
      await api.assignIssueToRelease(issueId, selected.release.id);
      setAddIssueId("");
      setSelected(await api.release(selected.release.id));
      load();
    } catch (e) { alert(e instanceof Error ? e.message : String(e)); }
  };

  const open = async (id: number) => {
    setSelected(await api.release(id));
    api.changelog(id).then(setChangelog).catch((e) => { console.error(e); setChangelog(null); });
  };
  const statusLabel = (s: string) => (s === "ready" ? "ready ✓" : s);

  return (
    <div style={{ display: "flex", gap: 16, padding: 12, height: "100%", overflowY: "auto", boxSizing: "border-box" }}>
      <div style={{ flex: 1 }}>
        <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 12, flexWrap: "wrap" }}>
          <h3 style={{ margin: 0 }}>Releases</h3>
          <select value={filterProjectId} onChange={(e) => setFilterProjectId(e.target.value)} style={field}>
            <option value="">All projects</option>
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <span style={{ fontSize: 12, color: "var(--text-muted)" }}>Showing {filteredList.length} of {list.length} releases</span>
          <input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="v1.1" style={field} />
          <select value={newProjectId} onChange={(e) => setNewProjectId(e.target.value)} style={field}>
            <option value="">project…</option>
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <button onClick={create} style={btn}>New release</button>
        </div>
        {filteredList.length === 0 && <p style={{ color: "var(--text-muted)" }}>{list.length === 0 ? "No releases yet." : `No releases for ${filterProjectName}.`}</p>}
        {filteredList.map(({ release, readiness }) => {
          const proj = release.project_id != null ? projectById.get(release.project_id) : undefined;
          return (
          <div key={release.id} style={box} onClick={() => open(release.id)}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <strong>{release.name} {proj ? <span style={{ fontSize: 12, color: "var(--text-muted)" }}>({proj.name})</span> : null}</strong>
              <span style={{ color: STATUS_COLOR[release.status] ?? "#6b7280", fontWeight: 600 }}>{statusLabel(release.status)}</span>
            </div>
            {release.description && <p style={{ margin: "4px 0", color: "var(--text-secondary)" }}>{release.description}</p>}
            <p style={{ margin: "4px 0", fontSize: 13, color: "var(--text-muted)" }}>
              {readiness.done}/{readiness.total} issues done
              {readiness.allDone ? " · all done" : ""}
              {readiness.ciGreen ? " · CI green" : " · CI red"}
            </p>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 4 }}>
              {readiness.issues.slice(0, 6).map((i: IssueDto) => (
                <span key={i.id} style={{ fontSize: 12, background: "var(--bg-muted)", borderRadius: 4, padding: "2px 6px" }}>#{i.id} {i.title.slice(0, 24)}</span>
              ))}
            </div>
            {readiness.ready && release.status === "ready" && (
              <button style={{ ...btn, marginTop: 8, background: "var(--success-bg)", borderColor: "#059669" }} onClick={(e) => { e.stopPropagation(); deploy(release.id); }}>
                Deploy now
              </button>
            )}
          </div>
          );
        })}
      </div>
      {selected && (
        <div style={{ ...box, flex: 1, minWidth: 340, maxHeight: "80vh", overflow: "auto" }}>
          <h3 style={{ margin: "0 0 8px" }}>{selected.release.name}</h3>
          <p style={{ color: STATUS_COLOR[selected.release.status], fontWeight: 600 }}>{statusLabel(selected.release.status)}</p>
          <p style={{ fontSize: 13 }}>{selected.release.description || "No description."}</p>
          <p style={{ fontSize: 13, color: "var(--text-secondary)" }}>
            Readiness: <strong>{selected.readiness.done}/{selected.readiness.total}</strong> done · CI {selected.readiness.ciGreen ? "green" : "red"} ·{" "}
            {selected.readiness.ready ? "READY TO DEPLOY" : "not ready"}
          </p>
          <h4 style={{ margin: "12px 0 6px" }}>Issues ({selected.issues.length})</h4>
          <div style={{ display: "flex", gap: 6, marginBottom: 8 }}>
            <select value={addIssueId} onChange={(e) => setAddIssueId(e.target.value)} style={{ ...field, flex: 1 }}>
              <option value="">add issue…</option>
              {unassignedIssues.map((i) => <option key={i.id} value={i.id}>#{i.id} {i.title.slice(0, 40)}</option>)}
            </select>
            <button onClick={() => addIssueId && assignIssue(Number(addIssueId))} style={btn} disabled={!addIssueId}>Add</button>
          </div>
          {selected.issues.map((i) => (
            <div key={i.id} style={{ display: "flex", justifyContent: "space-between", padding: "4px 0", borderBottom: "1px solid var(--border-soft)" }}>
              <span>#{i.id} {i.title}</span>
              <span style={{ fontSize: 12, color: i.status === "done" ? "#059669" : "#6b7280" }}>{i.status}</span>
            </div>
          ))}
          {selected.readiness.ready && selected.release.status !== "deploying" && selected.release.status !== "deployed" && (
            <button style={{ ...btn, marginTop: 10, background: "var(--success-bg)", borderColor: "#059669" }} onClick={() => deploy(selected.release.id)}>
              Trigger deploy
            </button>
          )}
          <div style={{ marginTop: 16 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 6 }}>
              <h4 style={{ margin: 0 }}>Changelog ({changelog?.entries.length ?? 0} merged)</h4>
              <button style={{ ...btn, fontSize: 12 }} onClick={() => api.downloadChangelog(selected.release.id)}>Download CHANGELOG.md</button>
            </div>
            {changelog && (
              <pre style={{ background: "var(--bg-muted)", border: "1px solid var(--border)", borderRadius: 6, padding: 10, fontSize: 12, whiteSpace: "pre-wrap", maxHeight: 260, overflow: "auto" }}>
                {changelog.markdown}
              </pre>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
