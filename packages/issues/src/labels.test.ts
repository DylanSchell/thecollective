import { describe, expect, it } from "bun:test";
import {
  LABEL_CATALOG,
  UNKNOWN_LABEL_COLOR,
  isValidLabel,
  labelColor,
  labelMeta,
  matchesAllLabels,
  sanitizeLabels,
} from "./labels.js";

describe("label catalog (issue #302)", () => {
  it("defines the full predefined set with a key, name, and hex color each", () => {
    const keys = LABEL_CATALOG.map((l) => l.key);
    expect(keys).toEqual(
      expect.arrayContaining([
        "feature", "bug", "spec", "docs", "chore", "architect-feature", "research",
      ]),
    );
    for (const l of LABEL_CATALOG) {
      expect(typeof l.key).toBe("string");
      expect(l.name.length).toBeGreaterThan(0);
      // Fixed hex color, e.g. "#2563eb".
      expect(l.color).toMatch(/^#[0-9a-fA-F]{6}$/);
    }
  });

  it("assigns a stable, distinct color per label key", () => {
    const colors = new Set(LABEL_CATALOG.map((l) => l.color));
    // No two catalog labels share a color.
    expect(colors.size).toBe(LABEL_CATALOG.length);
    expect(labelMeta("feature")?.color).toBe("#2563eb");
    expect(labelMeta("bug")?.color).toBe("#dc2626");
  });
});

describe("isValidLabel", () => {
  it("is true only for predefined catalog keys", () => {
    expect(isValidLabel("feature")).toBe(true);
    expect(isValidLabel("architect-feature")).toBe(true);
    expect(isValidLabel("ui")).toBe(false);
    expect(isValidLabel("p1")).toBe(false);
    expect(isValidLabel("")).toBe(false);
  });
});

describe("labelMeta / labelColor", () => {
  it("returns meta for known keys and null for unknown ones", () => {
    expect(labelMeta("spec")?.name).toBe("Spec");
    expect(labelMeta("nope")).toBeNull();
  });
  it("returns the fixed color for known keys and a neutral fallback otherwise", () => {
    expect(labelColor("chore")).toBe("#64748b");
    expect(labelColor("stale-key")).toBe(UNKNOWN_LABEL_COLOR);
  });
});

describe("sanitizeLabels (label validation on write)", () => {
  it("keeps catalog keys and drops unknown / non-string entries", () => {
    expect(sanitizeLabels(["bug", "ui", "feature"])).toEqual(["bug", "feature"]);
    expect(sanitizeLabels(["nope", 42 as unknown as string, "chore"] as any)).toEqual(["chore"]);
  });
  it("dedupes while preserving first-seen order", () => {
    expect(sanitizeLabels(["bug", "bug", "spec", "bug"])).toEqual(["bug", "spec"]);
  });
  it("treats null / undefined / non-array input as empty (never throws)", () => {
    expect(sanitizeLabels(null)).toEqual([]);
    expect(sanitizeLabels(undefined)).toEqual([]);
    expect(sanitizeLabels("bug" as any)).toEqual([]);
  });
});

describe("matchesAllLabels (board AND filter semantics, issue #302)", () => {
  it("requires ALL selected labels (AND), none-or-all", () => {
    expect(matchesAllLabels(["bug", "feature"], ["bug"])).toBe(true);
    expect(matchesAllLabels(["bug", "feature"], ["bug", "feature"])).toBe(true);
    // Missing one of the required labels -> excluded.
    expect(matchesAllLabels(["bug"], ["bug", "feature"])).toBe(false);
  });
  it("an empty required set matches every issue", () => {
    expect(matchesAllLabels(["bug"], [])).toBe(true);
    expect(matchesAllLabels([], [])).toBe(true);
  });
  it("handles an issue with no labels", () => {
    expect(matchesAllLabels(null, [])).toBe(true);
    expect(matchesAllLabels([], ["bug"])).toBe(false);
  });
});
