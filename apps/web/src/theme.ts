/**
 * Theme system for the Collective web UI (issue #100).
 *
 * Three modes: `light`, `dark`, and `system`. `system` resolves to the OS /
 * browser preference via `prefers-color-scheme` and follows it live. The mode
 * choice persists in localStorage; the effective theme is applied as a
 * `data-theme` attribute on <html> plus a `color-scheme` style so native UI
 * (scrollbars, inputs) render consistently.
 *
 * The pure helpers here are intentionally DOM-free so they can be unit-tested
 * under Node (see theme.test.ts).
 */

export type ThemeMode = "light" | "dark" | "system";
export type EffectiveTheme = "light" | "dark";

export const THEME_MODES: readonly ThemeMode[] = ["light", "dark", "system"] as const;
export const DEFAULT_THEME: ThemeMode = "system";
export const THEME_STORAGE_KEY = "collective.theme";

/** Narrow a raw stored value to a valid ThemeMode. */
export function isThemeMode(v: unknown): v is ThemeMode {
  return v === "light" || v === "dark" || v === "system";
}

/**
 * Resolve a mode to the effective light/dark theme. `system` follows the OS
 * preference (`systemDark` from `prefers-color-scheme`); explicit modes apply
 * directly and never follow the OS.
 */
export function resolveTheme(mode: ThemeMode, systemDark: boolean): EffectiveTheme {
  if (mode === "system") return systemDark ? "dark" : "light";
  return mode;
}

/** Read the saved mode from storage, falling back to the default. */
export function loadTheme(storage: Pick<Storage, "getItem">): ThemeMode {
  try {
    const v = storage.getItem(THEME_STORAGE_KEY);
    return isThemeMode(v) ? v : DEFAULT_THEME;
  } catch {
    return DEFAULT_THEME;
  }
}

/** Persist the mode to storage (best-effort; storage can be unavailable). */
export function saveTheme(storage: Pick<Storage, "setItem">, mode: ThemeMode): void {
  try {
    storage.setItem(THEME_STORAGE_KEY, mode);
  } catch {
    /* ignore quota / privacy-mode errors */
  }
}

/** Apply the effective theme to the document root, avoiding a flash of the wrong theme. */
export function applyThemeToDocument(effective: EffectiveTheme): void {
  const root = document.documentElement;
  root.setAttribute("data-theme", effective);
  root.style.colorScheme = effective;
}
