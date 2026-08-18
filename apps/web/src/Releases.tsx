import { useEffect, useState, type CSSProperties } from "react";
import type { IssueDto } from "@collective/contracts";
import { api, type ReleaseDetailDto } from "./api.js";

const STATUS_COLOR: Record<string, string> = {
  draft: "#6b7280", ready: "#2563eb", deploying: "#d97706", deployed: "#059669", rolled_back: "#dc2626",
};

const box: CSSProperties = { border: "1px solid #e5e7eb", borderRadius: 8, padding: 14, marginBottom: 12, background: "#fff" };
const btn: CSSProperties = { padding: "5px 12px", borderRadius: 6, border: "1px solid #4f46e5", background: "#eef2ff", color: "#1e293b", cursor: "pointer", fontWeight: 600 };

export function Releases() {
  const [list, setList] = useState<{ release: ReleaseDetailDto["release"]; readiness: ReleaseDetailDto["readiness"] }[]>([]);
  const [selected, setSelected] = useState<ReleaseDetailDto | null>(null);
  const [newName, setNewName] = useState("");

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

  const create = async () => {
    if (!newName.trim()) return;
    await api.createRelease({ name: newName.trim() });
    setNewName("");
    load();
  };

  const deploy = async (id: number) => {
    try {
      await api.triggerDeploy(id);
    } catch (e) { alert(e instanceof Error ? e.message : String(e)); }
    load();
  };

  const open = async (id: number) => setSelected(await api.release(id));
  const statusLabel = (s: string) => (s === "ready" ? "ready ✓" : s);

  return (
    <div style={{ display: "flex", gap: 16, padding: 12 }}>
      <div style={{ flex: 1 }}>
        <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 12 }}>
          <h3 style={{ margin: 0 }}>Releases</h3>
          <input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="v1.1" style={{ padding: "5px 8px", borderRadius: 6, border: "1px solid #ccc" }} />
          <button onClick={create} style={btn}>New release</button>
        </div>
        {list.length === 0 && <p style={{ color: "#6b7280" }}>No releases yet.</p>}
        {list.map(({ release, readiness }) => (
          <div key={release.id} style={box} onClick={() => open(release.id)}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <strong>{release.name}</strong>
              <span style={{ color: STATUS_COLOR[release.status] ?? "#6b7280", fontWeight: 600 }}>{statusLabel(release.status)}</span>
            </div>
            {release.description && <p style={{ margin: "4px 0", color: "#374151" }}>{release.description}</p>}
            <p style={{ margin: "4px 0", fontSize: 13, color: "#6b7280" }}>
              {readiness.done}/{readiness.total} issues done
              {readiness.allDone ? " · all done" : ""}
              {readiness.ciGreen ? " · CI green" : " · CI red"}
            </p>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 4 }}>
              {readiness.issues.slice(0, 6).map((i: IssueDto) => (
                <span key={i.id} style={{ fontSize: 12, background: "#f3f4f6", borderRadius: 4, padding: "2px 6px" }}>#{i.id} {i.title.slice(0, 24)}</span>
              ))}
            </div>
            {readiness.ready && release.status === "ready" && (
              <button style={{ ...btn, marginTop: 8, background: "#dcfce7", borderColor: "#059669" }} onClick={(e) => { e.stopPropagation(); deploy(release.id); }}>
                Deploy now
              </button>
            )}
          </div>
        ))}
      </div>
      {selected && (
        <div style={{ ...box, flex: 1, minWidth: 320, maxHeight: "80vh", overflow: "auto" }}>
          <h3 style={{ margin: "0 0 8px" }}>{selected.release.name}</h3>
          <p style={{ color: STATUS_COLOR[selected.release.status], fontWeight: 600 }}>{statusLabel(selected.release.status)}</p>
          <p style={{ fontSize: 13 }}>{selected.release.description || "No description."}</p>
          <p style={{ fontSize: 13, color: "#374151" }}>
            Readiness: <strong>{selected.readiness.done}/{selected.readiness.total}</strong> done · CI {selected.readiness.ciGreen ? "green" : "red"} ·{" "}
            {selected.readiness.ready ? "READY TO DEPLOY" : "not ready"}
          </p>
          <h4 style={{ margin: "12px 0 6px" }}>Issues ({selected.issues.length})</h4>
          {selected.issues.map((i) => (
            <div key={i.id} style={{ display: "flex", justifyContent: "space-between", padding: "4px 0", borderBottom: "1px solid #f3f4f6" }}>
              <span>#{i.id} {i.title}</span>
              <span style={{ fontSize: 12, color: i.status === "done" ? "#059669" : "#6b7280" }}>{i.status}</span>
            </div>
          ))}
          {selected.readiness.ready && selected.release.status !== "deploying" && selected.release.status !== "deployed" && (
            <button style={{ ...btn, marginTop: 10, background: "#dcfce7", borderColor: "#059669" }} onClick={() => deploy(selected.release.id)}>
              Trigger deploy
            </button>
          )}
        </div>
      )}
    </div>
  );
}
