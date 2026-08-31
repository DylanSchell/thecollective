import { useEffect, useState } from "react";
import type { EnvConfigDto, ProjectDto } from "@collective/contracts";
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

function Badge({ label, color, bg }: { label: string; color: string; bg: string }) {
  return <span style={{ background: bg, color, borderRadius: 999, padding: "0 7px", fontSize: 10, fontWeight: 600, letterSpacing: ".02em" }}>{label}</span>;
}

/** Human label for the env-config source caption (issue #327). */
function sourceLabel(source: string | null): string {
  if (source === "env.example.json") return "env.example.json";
  if (source === "env.example") return ".env.example / .env.sample";
  if (source === "scan") return "source scan";
  return "unknown";
}

export function ProjectConfig({ project, onClose, onSaved }: Props) {
  const [port, setPort] = useState<string>(project.deploy_port != null ? String(project.deploy_port) : "");
  // Rows are key/value pairs; empty keys are dropped on save.
  const [rows, setRows] = useState<{ key: string; value: string }[]>(() =>
    Object.entries(project.env_vars ?? {}).map(([key, value]) => ({ key, value })),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Issue #327 — the expected/required/optional env vars derived from the app repo.
  const [envCfg, setEnvCfg] = useState<EnvConfigDto | null>(null);
  useEffect(() => {
    let alive = true;
    api.envConfig(project.id).then((d) => { if (alive) setEnvCfg(d); }).catch(() => { if (alive) setEnvCfg(null); });
    return () => { alive = false; };
  }, [project.id]);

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

        {envCfg && envCfg.expected.length > 0 && (
          <div style={{ marginBottom: 12 }}>
            <div style={{ fontSize: 12, color: "var(--text-muted)", marginBottom: 4 }}>
              Expected variables · declared in {sourceLabel(envCfg.source)} ·{" "}
              <span style={{ color: "var(--text-faint)" }}>required-but-unset ones are flagged below.</span>
            </div>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
              <thead>
                <tr style={{ textAlign: "left", color: "var(--text-secondary)" }}>
                  <th style={{ padding: "4px 6px" }}>Key</th>
                  <th style={{ padding: "4px 6px" }}>Req</th>
                  <th style={{ padding: "4px 6px" }}>Description</th>
                  <th style={{ padding: "4px 6px" }}>Default</th>
                  <th style={{ padding: "4px 6px" }}>Status</th>
                </tr>
              </thead>
              <tbody>
                {envCfg.expected.map((e) => (
                  <tr key={e.key} style={{ borderTop: "1px solid var(--border-soft)", verticalAlign: "top" }}>
                    <td style={{ padding: "4px 6px", fontWeight: 600 }}>{e.key}</td>
                    <td style={{ padding: "4px 6px" }}>
                      {e.required
                        ? <Badge color="#dc2626" bg="#fee2e2" label="required" />
                        : <Badge color="#4b5563" bg="#e5e7eb" label="optional" />}
                    </td>
                    <td style={{ padding: "4px 6px", color: "var(--text-secondary)" }}>{e.description || "—"}</td>
                    <td style={{ padding: "4px 6px" }}>{e.default || "—"}</td>
                    <td style={{ padding: "4px 6px" }}>
                      {e.missing
                        ? <Badge color="#b45309" bg="#fef3c7" label="missing" />
                        : e.configured
                          ? <span style={{ color: "var(--text-muted)" }}>set</span>
                          : <span style={{ color: "var(--text-faint)" }}>unset</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {envCfg && envCfg.expected.length === 0 && (
          <p style={{ color: "var(--text-faint)", fontSize: 12, margin: "0 0 12px" }}>
            {envCfg.emptyState === "no-repo"
              ? "No expected variables could be derived (no git repo configured)."
              : "No environment variables are declared in this app's repo. To show expected variables here, add an env.example.json or .env.example to its repo root (see the Collective docs)."}
          </p>
        )}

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
