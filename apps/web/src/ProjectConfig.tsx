import { useState } from "react";
import type { ProjectDto } from "@collective/contracts";
import { api } from "./api.js";

/**
 * Issue #185 — per-project deployment configuration. Lets the operator:
 *   1) add / edit the environment variables passed to the project's container
 *      at docker run (e.g. `docker run ... -e KEY=VALUE ...`)
 *   2) configure the host port the deployed application is served on.
 *
 * Deployable projects only: the config is meaningless for a project that does
 * not ship a container. Rendered as a modal over the Dashboard's project list.
 */
interface Props {
  project: ProjectDto;
  onClose: () => void;
  onSaved: (updated: ProjectDto) => void;
}

export function ProjectConfig({ project, onClose, onSaved }: Props) {
  const [port, setPort] = useState<string>(project.deploy_port != null ? String(project.deploy_port) : "");
  // Rows are key/value pairs; empty keys are dropped on save.
  const [rows, setRows] = useState<{ key: string; value: string }[]>(() =>
    Object.entries(project.env_vars ?? {}).map(([key, value]) => ({ key, value })),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const setRow = (i: number, patch: Partial<{ key: string; value: string }>) =>
    setRows((rs) => rs.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));

  const save = async () => {
    setSaving(true);
    setError(null);
    const envVars: Record<string, string> = {};
    for (const r of rows) if (r.key.trim()) envVars[r.key.trim()] = r.value;
    const parsedPort = port.trim() === "" ? null : Number(port);
    if (parsedPort != null && (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535)) {
      setError("Host port must be a whole number between 1 and 65535.");
      setSaving(false);
      return;
    }
    try {
      const updated = await api.updateProject(project.id, { deployPort: parsedPort, envVars });
      onSaved(updated);
    } catch (e) {
      setError("Could not save configuration: " + ((e as Error)?.message ?? e));
      setSaving(false);
    }
  };

  const input = (w: number) => ({
    width: w, padding: "6px 8px", borderRadius: 6, border: "1px solid var(--border-strong)",
    background: "var(--bg-elevated)", color: "var(--text-primary)", fontSize: 13,
  });

  return (
    <div onClick={onClose} style={{ position: "fixed", inset: 0, background: "rgba(15,23,42,.55)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1000, padding: 24 }}>
      <div onClick={(e) => e.stopPropagation()} style={{ background: "var(--bg-elevated)", borderRadius: 12, maxWidth: 560, width: "100%", maxHeight: "86vh", overflowY: "auto", boxShadow: "0 20px 50px rgba(0,0,0,.3)", padding: 20 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 12 }}>
          <h3 style={{ margin: 0 }}>Configure deployment · {project.name}</h3>
          <button onClick={onClose} style={{ background: "none", border: "none", fontSize: 20, cursor: "pointer", color: "var(--text-muted)" }} aria-label="Close">×</button>
        </div>

        <label style={{ fontSize: 12, color: "var(--text-muted)", display: "block", marginBottom: 4 }}>Host port (served at http://&lt;host&gt;:&lt;port&gt;/)</label>
        <input
          type="number" min={1} max={65535} value={port} placeholder="auto"
          onChange={(e) => setPort(e.target.value)} style={{ ...input(160), marginBottom: 16 }}
        />

        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
          <label style={{ fontSize: 12, color: "var(--text-muted)" }}>Environment variables (passed to <code>docker run -e</code>)</label>
          <button onClick={() => setRows((rs) => [...rs, { key: "", value: "" }])} style={{ fontSize: 12, color: "#4f46e5", background: "none", border: "1px solid #c7d2fe", borderRadius: 6, padding: "2px 8px", cursor: "pointer" }}>+ Add variable</button>
        </div>
        {rows.length === 0 ? (
          <p style={{ color: "var(--text-faint)", fontSize: 13, margin: "4px 0 12px" }}>No environment variables set. Add one to inject it into the container.</p>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 6, marginBottom: 8 }}>
            {rows.map((r, i) => (
              <div key={i} style={{ display: "flex", gap: 6, alignItems: "center" }}>
                <input placeholder="KEY" value={r.key} onChange={(e) => setRow(i, { key: e.target.value })} style={input(160)} />
                <input placeholder="value" value={r.value} onChange={(e) => setRow(i, { value: e.target.value })} style={{ ...input(220), flex: 1 }} />
                <button onClick={() => setRows((rs) => rs.filter((_, idx) => idx !== i))} title="Remove" style={{ background: "none", border: "1px solid var(--border-strong)", borderRadius: 6, cursor: "pointer", color: "#dc2626", width: 26, height: 26 }}>×</button>
              </div>
            ))}
          </div>
        )}

        {error && <div style={{ color: "#dc2626", fontSize: 13, marginBottom: 8 }}>{error}</div>}

        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 16 }}>
          <button onClick={onClose} disabled={saving} style={{ padding: "6px 14px", borderRadius: 6, border: "1px solid var(--border-strong)", background: "var(--bg-subtle)", cursor: "pointer" }}>Cancel</button>
          <button onClick={save} disabled={saving} style={{ padding: "6px 14px", borderRadius: 6, border: "1px solid #4f46e5", background: "#4f46e5", color: "#fff", cursor: "pointer", opacity: saving ? 0.6 : 1 }}>
            {saving ? "Saving…" : "Save configuration"}
          </button>
        </div>
      </div>
    </div>
  );
}
