import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { api, type AgentConfigDto, type AgentConfigPatchRow } from "./api.js";

// Role rows editable in Settings. team-lead + devops were removed (2025-08):
// assignment is deterministic by spec_rank, and deploys are automatic via
// Forgejo CI + Flux image automation — neither has an agent. Keep this in sync
// with packages/auth ROLE_CAPABILITIES.
const ROLES = ["manager", "architect", "developer", "junior", "marketing", "documentation", "support", "release"];
const GLOBAL = "*";

// Masked placeholder the API returns when an API key is set (see config maskApiKey).
// The real secret is never sent to the UI — only this marker.
const MASKED = "\u2022\u2022\u2022\u2022"; // "••••"

// api_key payload semantics: masked placeholder -> omit (keep existing stored key);
// empty -> null (clear / "no key"); otherwise -> the typed value (set).
const apiKeyPayload = (v: string): string | null | undefined => (v === MASKED ? undefined : v || null);

const label: CSSProperties = { fontSize: 12, color: "var(--text-secondary)", fontWeight: 600, display: "block", marginBottom: 4 };
const input: CSSProperties = { width: "100%", padding: 7, borderRadius: 6, border: "1px solid var(--border-strong)", boxSizing: "border-box" };
const readonlyRow: CSSProperties = { fontSize: 12, color: "var(--text-secondary)", padding: "3px 0" };
const card: CSSProperties = { background: "var(--bg-elevated)", border: "1px solid var(--border-soft)", borderRadius: 8, padding: 16, marginBottom: 16 };

// Timeout lives in ms on the wire (agent_config.request_timeout_ms); the UI
// edits it in whole minutes. Empty = inherit (row cleared), 0 = no timeout.
const msToMin = (ms: number | null | undefined): string => (ms == null ? "" : String(Math.round(ms / 60_000)));
const minToTimeoutMs = (v: string): number | null => {
  const t = v.trim();
  if (t === "") return null; // inherit
  const mins = Number(t);
  if (!Number.isFinite(mins) || mins < 0) return null;
  return Math.round(mins * 60_000);
};

function Field({ labelText, value, onChange, placeholder, disabled }: {
  labelText: string; value: string; onChange: (v: string) => void; placeholder?: string; disabled?: boolean;
}) {
  return (
    <div>
      <label style={label}>{labelText}</label>
      <input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} disabled={disabled} style={{ ...input, background: disabled ? "var(--bg-muted)" : "var(--bg-elevated)" }} />
    </div>
  );
}

/** Highlight a single link in the fallback chain when it is the winning source. */
function Chain({ parts, win }: { parts: string[]; win: string }) {
  return (
    <div style={{ fontSize: 12 }}>
      {parts.map((p) => (
        <span key={p} style={{
          background: p === win ? "var(--accent-soft)" : "transparent",
          border: p === win ? "1px solid var(--accent)" : "1px solid var(--border)",
          color: p === win ? "var(--accent-text)" : "var(--text-secondary)",
          borderRadius: 999, padding: "1px 8px", marginRight: 6, fontWeight: p === win ? 600 : 400,
        }}>
          {p}{p === win ? " ✓" : ""}
        </span>
      ))}
    </div>
  );
}

type RoleFieldState = { provider: string; model: string; base_url: string; api_key: string; request_timeout_min: string; enabled: boolean };
const EMPTY_ROLE_FIELD: RoleFieldState = { provider: "", model: "", base_url: "", api_key: "", request_timeout_min: "", enabled: true };
const fieldFromRow = (row: { provider: string | null; model: string | null; base_url: string | null; api_key: string | null; request_timeout_ms?: number | null; enabled?: number } | undefined): RoleFieldState => ({
  provider: row?.provider ?? "",
  model: row?.model ?? "",
  base_url: row?.base_url ?? "",
  api_key: row?.api_key ?? "",
  request_timeout_min: msToMin(row?.request_timeout_ms),
  enabled: row ? row.enabled !== 0 : true,
});

export function Settings() {
  const [dto, setDto] = useState<AgentConfigDto | null>(null);
  // Editable state: global default fields + per-role fields.
  const [globalProvider, setGlobalProvider] = useState("");
  const [globalModel, setGlobalModel] = useState("");
  const [globalBase, setGlobalBase] = useState("");
  const [globalApiKey, setGlobalApiKey] = useState("");
  const [globalTimeoutMin, setGlobalTimeoutMin] = useState("");
  const [roleFields, setRoleFields] = useState<Record<string, RoleFieldState>>({});
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [dirty, setDirty] = useState(false);

  const hydrate = (d: AgentConfigDto) => {
    const g = d.rows.find((r) => r.role === GLOBAL);
    setGlobalProvider(g?.provider ?? "");
    setGlobalModel(g?.model ?? "");
    setGlobalBase(g?.base_url ?? "");
    setGlobalApiKey(g?.api_key ?? "");
    setGlobalTimeoutMin(msToMin(g?.request_timeout_ms));
    const rf: Record<string, RoleFieldState> = {};
    for (const role of ROLES) rf[role] = fieldFromRow(d.rows.find((r) => r.role === role));
    setRoleFields(rf);
  };

  useEffect(() => {
    api.configAgents().then((d) => {
      setDto(d);
      hydrate(d);
      setDirty(false);
      setError(null);
    }).catch((e) => setError(String(e.message ?? e)));
  }, []);

  const effectiveByRole = useMemo(() => {
    if (!dto) return new Map<string, AgentConfigDto["effective"][number]>();
    return new Map(dto.effective.map((e) => [e.role, e]));
  }, [dto]);

  if (!dto) {
    return (
      <div style={{ padding: 24 }}>
        <h2 style={{ marginTop: 0 }}>Settings</h2>
        {error ? <p style={{ color: "#dc2626" }}>Failed to load: {error}</p> : <p>Loading settings…</p>}
      </div>
    );
  }

  const setRole = (role: string, patch: Partial<RoleFieldState>) => {
    setRoleFields((rf) => ({ ...rf, [role]: { ...rf[role], ...patch } }));
    setDirty(true);
    setError(null);
    setSaved(false);
  };

  const buildRows = (): AgentConfigPatchRow[] => {
    const rows: AgentConfigPatchRow[] = [
      { role: GLOBAL, provider: globalProvider || null, model: globalModel || null, base_url: globalBase || null, api_key: apiKeyPayload(globalApiKey), request_timeout_ms: minToTimeoutMs(globalTimeoutMin) },
    ];
    for (const role of ROLES) {
      const f = roleFields[role];
      if (!f) continue;
      rows.push({
        role,
        provider: f.provider || null,
        model: f.model || null,
        base_url: f.base_url || null,
        api_key: apiKeyPayload(f.api_key),
        request_timeout_ms: minToTimeoutMs(f.request_timeout_min),
        enabled: f.enabled,
      });
    }
    return rows;
  };

  const save = () => {
    api.updateAgentConfig(buildRows()).then((res) => {
      setSaved(true);
      setDirty(false);
      // refresh the effective chain (and normalize stored values)
      api.configAgents().then((d) => {
        setDto(d);
        hydrate(d);
      }).catch(console.error);
      void res;
    }).catch((e) => setError(String(e.message ?? e)));
  };

  const reset = () => {
    api.updateAgentConfig([], ROLES).then(() => {
      setSaved(true);
      setDirty(false);
      return api.configAgents();
    }).then((d) => {
      setDto(d);
      setRoleFields(Object.fromEntries(ROLES.map((role) => [role, { ...EMPTY_ROLE_FIELD }])));
      setGlobalProvider(d.rows.find((r) => r.role === GLOBAL)?.provider ?? "");
      setGlobalModel(d.rows.find((r) => r.role === GLOBAL)?.model ?? "");
      setGlobalBase(d.rows.find((r) => r.role === GLOBAL)?.base_url ?? "");
      setGlobalApiKey(d.rows.find((r) => r.role === GLOBAL)?.api_key ?? "");
      setGlobalTimeoutMin(msToMin(d.rows.find((r) => r.role === GLOBAL)?.request_timeout_ms));
    }).catch((e) => setError(String(e.message ?? e)));
  };

  const globalEff = effectiveByRole.get("architect"); // any role resolves through the global default
  const env = dto.env;
  const builtin = dto.builtin;

  return (
    <div style={{ padding: 24, overflowY: "auto", height: "100%", maxWidth: 900 }}>
      <h2 style={{ marginTop: 0 }}>Settings — Agent runtime</h2>
      <p style={{ fontSize: 13, color: "var(--text-secondary)", marginTop: -8 }}>
        Configure each role's provider/model/base URL/API key + per-request timeout and the global
        default. Empty fields inherit down the chain: <strong>role → global → env → built-in</strong>. An
        empty API key means <em>no key</em> is sent for that endpoint; an empty timeout (minutes) inherits;
        0 = no request timeout.
      </p>

      {error && <div style={{ background: "var(--danger-bg)", color: "var(--danger-text)", border: "1px solid var(--danger-border)", borderRadius: 8, padding: 10, marginBottom: 12 }}>{error}</div>}
      {saved && <div style={{ background: "var(--success-bg)", color: "var(--success-text)", border: "1px solid var(--success-border)", borderRadius: 8, padding: 10, marginBottom: 12 }}>✓ Saved.</div>}

      {/* Defaults card */}
      <div style={card}>
        <h3 style={{ marginTop: 0 }}>Defaults (global)</h3>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 12 }}>
          <Field labelText="Provider" value={globalProvider} onChange={(v) => { setGlobalProvider(v); setDirty(true); setSaved(false); setError(null); }} placeholder="llama-swap" />
          <Field labelText="Model" value={globalModel} onChange={(v) => { setGlobalModel(v); setDirty(true); setSaved(false); setError(null); }} placeholder="deepseek-v4-flash-0731" />
          <Field labelText="Base URL" value={globalBase} onChange={(v) => { setGlobalBase(v); setDirty(true); setSaved(false); setError(null); }} placeholder="http://host.docker.internal:8080" />
          <Field labelText="API Key (optional)" value={globalApiKey} onChange={(v) => { setGlobalApiKey(v); setDirty(true); setSaved(false); setError(null); }} placeholder="sk-…" />
          <Field labelText="Request timeout (min)" value={globalTimeoutMin} onChange={(v) => { setGlobalTimeoutMin(v); setDirty(true); setSaved(false); setError(null); }} placeholder={`${Math.round((builtin.request_timeout_ms ?? 30 * 60_000) / 60_000)} (builtin)`} />
        </div>
        <div style={{ marginTop: 12 }}>
          <div style={label}>Fallback chain (effective for a role with no override)</div>
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <span style={{ width: 70, fontSize: 12, color: "var(--text-muted)" }}>provider</span>
              <Chain parts={["role", "global", "env", "builtin"]} win={globalEff?.source.provider ?? "builtin"} />
              <span style={readonlyRow}>(global: {globalProvider || "—"} · env: {env.provider || "—"} · builtin: {builtin.provider})</span>
            </div>
            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <span style={{ width: 70, fontSize: 12, color: "var(--text-muted)" }}>model</span>
              <Chain parts={["role", "global", "env", "builtin"]} win={globalEff?.source.model ?? "builtin"} />
              <span style={readonlyRow}>(global: {globalModel || "—"} · env: {env.model || "—"} · builtin: {builtin.model})</span>
            </div>
            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <span style={{ width: 70, fontSize: 12, color: "var(--text-muted)" }}>base url</span>
              <Chain parts={["role", "global", "env", "builtin"]} win={globalEff?.source.base_url ?? "builtin"} />
              <span style={readonlyRow}>(global: {globalBase || "—"} · env: {env.base_url || "—"} · builtin: {builtin.base_url})</span>
            </div>
            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <span style={{ width: 70, fontSize: 12, color: "var(--text-muted)" }}>api key</span>
              <Chain parts={["role", "global", "env", "builtin"]} win={globalEff?.source.api_key ?? "builtin"} />
              <span style={readonlyRow}>(global: {globalApiKey ? "••••••" : "—"} · env: {env.api_key ? "••••••" : "—"} · builtin: —)</span>
            </div>
            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <span style={{ width: 70, fontSize: 12, color: "var(--text-muted)" }}>timeout</span>
              <Chain parts={["role", "global", "env", "builtin"]} win={globalEff?.source.request_timeout_ms ?? "builtin"} />
              <span style={readonlyRow}>
                (global: {globalTimeoutMin ? `${globalTimeoutMin} min` : "—"} · env: {env.request_timeout_ms != null ? `${Math.round(env.request_timeout_ms / 60_000)} min` : "—"} · builtin: {Math.round((builtin.request_timeout_ms ?? 30 * 60_000) / 60_000)} min)
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Roles card */}
      <div style={card}>
        <h3 style={{ marginTop: 0 }}>Roles</h3>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
          <thead>
            <tr style={{ textAlign: "left", color: "var(--text-secondary)" }}>
              <th style={{ padding: "6px 8px" }}>Role</th>
              <th style={{ padding: "6px 8px" }}>Provider</th>
              <th style={{ padding: "6px 8px" }}>Model</th>
              <th style={{ padding: "6px 8px" }}>Base URL</th>
              <th style={{ padding: "6px 8px" }}>API Key</th>
              <th style={{ padding: "6px 8px" }}>Timeout (min)</th>
              <th style={{ padding: "6px 8px" }}>Enabled</th>
              <th style={{ padding: "6px 8px" }}>Effective</th>
            </tr>
          </thead>
          <tbody>
            {ROLES.map((role) => {
              const f = roleFields[role];
              const eff = effectiveByRole.get(role);
              const inherit = !f.provider && !f.model && !f.base_url;
              return (
                <tr key={role} style={{ borderTop: "1px solid var(--border-soft)", verticalAlign: "top" }}>
                  <td style={{ padding: "8px 8px", fontWeight: 600 }}>{role}</td>
                  <td style={{ padding: "4px 8px" }}><input value={f.provider} onChange={(e) => setRole(role, { provider: e.target.value })} style={{ ...input, width: 110 }} placeholder="inherit" /></td>
                  <td style={{ padding: "4px 8px" }}><input value={f.model} onChange={(e) => setRole(role, { model: e.target.value })} style={{ ...input, width: 150 }} placeholder="inherit" /></td>
                  <td style={{ padding: "4px 8px" }}><input value={f.base_url} onChange={(e) => setRole(role, { base_url: e.target.value })} style={{ ...input, width: 150 }} placeholder="inherit" /></td>
                  <td style={{ padding: "4px 8px" }}><input type="password" value={f.api_key} onChange={(e) => setRole(role, { api_key: e.target.value })} style={{ ...input, width: 120 }} placeholder="inherit" /></td>
                  <td style={{ padding: "4px 8px" }}><input value={f.request_timeout_min} onChange={(e) => setRole(role, { request_timeout_min: e.target.value })} style={{ ...input, width: 64 }} placeholder="inherit" inputMode="numeric" /></td>
                  <td style={{ padding: "8px 8px" }}><input type="checkbox" checked={f.enabled} onChange={(e) => setRole(role, { enabled: e.target.checked })} /></td>
                  <td style={{ padding: "8px 8px", fontSize: 12, color: "var(--text-secondary)" }}>
                    {inherit ? <span style={{ color: "var(--text-muted)" }}>inherit</span>
                      : <span>{eff ? `${eff.provider} / ${eff.model}` : "—"}{eff?.request_timeout_ms != null ? ` · ${Math.round(eff.request_timeout_ms / 60_000)}m timeout` : ""}{!eff?.enabled ? " · disabled" : ""}</span>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Actions */}
      <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
        <button onClick={save} disabled={!dirty} style={{ padding: "8px 18px" }}>Save</button>
        <button onClick={reset} style={{ padding: "8px 18px" }}>Reset to defaults</button>
        <span style={{ fontSize: 12, color: "var(--text-muted)" }}>Reset clears all role rows back to "inherit".</span>
      </div>
    </div>
  );
}
