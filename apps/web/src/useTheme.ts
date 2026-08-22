import { useCallback, useEffect, useMemo, useState } from "react";
import {
  applyThemeToDocument, loadTheme, resolveTheme, saveTheme,
  type EffectiveTheme, type ThemeMode,
} from "./theme.js";

/**
 * Theme hook for the Collective web UI (issue #100).
 *
 * Holds the user's mode choice (light | dark | system), persists it to
 * localStorage, and applies the effective light/dark theme to the document
 * root. When the mode is `system` it follows the OS preference live via
 * `prefers-color-scheme`; explicit modes never follow the OS.
 */
export function useTheme() {
  const [mode, setMode] = useState<ThemeMode>(() => loadTheme(window.localStorage));
  // OS dark preference, tracked only so `system` can resolve live.
  const [systemDark, setSystemDark] = useState<boolean>(() =>
    window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches,
  );

  // Track the OS preference; drives the live switch when mode === "system".
  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener?.("change", onChange);
    return () => mq.removeEventListener?.("change", onChange);
  }, []);

  const effective: EffectiveTheme = useMemo(() => resolveTheme(mode, systemDark), [mode, systemDark]);

  // Apply the effective theme to <html> whenever it (or the OS pref) changes.
  useEffect(() => {
    applyThemeToDocument(effective);
  }, [effective]);

  const setModeAndSave = useCallback((next: ThemeMode) => {
    setMode(next);
    saveTheme(window.localStorage, next);
  }, []);

  return { mode, setMode: setModeAndSave, effective };
}
