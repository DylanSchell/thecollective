import type { CSSProperties } from "react";
import { THEME_MODES, type EffectiveTheme, type ThemeMode } from "./theme.js";

/**
 * Theme selector (issue #100). A compact segmented control offering Light /
 * Dark / System. The active segment shows the chosen mode; when System is
 * selected it also shows the effective theme (e.g. "System · dark") so the
 * user sees which theme is actually being applied.
 */
export function ThemeToggle({ mode, effective, onChange }: {
  mode: ThemeMode;
  effective: EffectiveTheme;
  onChange: (m: ThemeMode) => void;
}) {
  const seg: CSSProperties = {
    fontSize: 12,
    padding: "4px 10px",
    border: "1px solid var(--border-strong)",
    background: "var(--bg-elevated)",
    color: "var(--text-secondary)",
    cursor: "pointer",
  };
  const active: CSSProperties = {
    ...seg,
    background: "var(--accent)",
    borderColor: "var(--accent)",
    color: "#fff",
    fontWeight: 600,
  };
  return (
    <span
      title={`Theme: ${mode}${mode === "system" ? ` (effective: ${effective})` : ""}`}
      style={{ display: "inline-flex", alignItems: "center", gap: 0, borderRadius: 6, overflow: "hidden" }}
    >
      {THEME_MODES.map((m) => {
        const isActive = m === mode;
        const label = m === "system"
          ? `System${effective === "dark" ? " · dark" : " · light"}`
          : (m === "light" ? "Light" : "Dark");
        return (
          <button
            key={m}
            onClick={() => onChange(m)}
            style={isActive ? active : seg}
            title={m === "system" ? "Follow the operating system's light/dark preference" : `Force ${m} mode`}
          >
            {label}
          </button>
        );
      })}
    </span>
  );
}
