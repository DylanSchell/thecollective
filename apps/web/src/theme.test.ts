import { describe, expect, it } from "bun:test";
import {
  DEFAULT_THEME, THEME_STORAGE_KEY, isThemeMode, loadTheme, resolveTheme, saveTheme,
} from "./theme.js";

/** Minimal Storage stub for tests. */
function makeStorage(init: Record<string, string> = {}) {
  const map = new Map<string, string>(Object.entries(init));
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v); },
  };
}

describe("theme persistence", () => {
  it("defaults to system when nothing is saved", () => {
    expect(loadTheme(makeStorage())).toBe("system");
    expect(DEFAULT_THEME).toBe("system");
  });

  it("reads a saved mode", () => {
    expect(loadTheme(makeStorage({ [THEME_STORAGE_KEY]: "dark" }))).toBe("dark");
    expect(loadTheme(makeStorage({ [THEME_STORAGE_KEY]: "light" }))).toBe("light");
  });

  it("ignores invalid saved values and falls back to the default", () => {
    expect(loadTheme(makeStorage({ [THEME_STORAGE_KEY]: "neon" }))).toBe("system");
  });

  it("saves the mode to storage", () => {
    const storage = makeStorage();
    saveTheme(storage, "dark");
    expect(storage.getItem(THEME_STORAGE_KEY)).toBe("dark");
  });
});

describe("theme resolution", () => {
  it("resolves explicit modes directly and never follows the OS", () => {
    expect(resolveTheme("light", true)).toBe("light");  // OS dark, mode light
    expect(resolveTheme("dark", false)).toBe("dark");   // OS light, mode dark
  });

  it("resolves system to the OS preference (dark)", () => {
    expect(resolveTheme("system", true)).toBe("dark");
  });

  it("resolves system to the OS preference (light)", () => {
    expect(resolveTheme("system", false)).toBe("light");
  });
});

describe("mode guard", () => {
  it("accepts only the three modes", () => {
    expect(isThemeMode("light")).toBe(true);
    expect(isThemeMode("dark")).toBe(true);
    expect(isThemeMode("system")).toBe(true);
    expect(isThemeMode("neon")).toBe(false);
    expect(isThemeMode(null)).toBe(false);
  });
});
