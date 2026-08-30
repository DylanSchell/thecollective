import { describe, it, expect } from "bun:test";
import { applyTemplate, templateIds, listTemplates, type PreFilledIssue } from "./templates.js";

// Typed blank-issue factory so object-literal comparisons keep the enum-typed
// `priority` (a bare literal would widen to `string` and fail the typecheck).
function blank(): PreFilledIssue {
  return { title: "", description: "", priority: "medium", labels: [] };
}

describe("applyTemplate", () => {
  it("returns a blank issue for an unknown id", () => {
    expect(applyTemplate("does-not-exist")).toEqual(blank());
  });

  it("falls back to a blank issue for empty / null / undefined ids", () => {
    expect(applyTemplate("")).toEqual(blank());
    expect(applyTemplate(null)).toEqual(blank());
    expect(applyTemplate(undefined)).toEqual(blank());
  });

  it("pre-fills body, priority, and labels from a template (unfilled title stays as skeleton)", () => {
    const filled = applyTemplate("bug");
    expect(filled.title).toBe("Bug: {{title}}"); // {{title}} not provided -> left as skeleton
    expect(filled.description).toContain("## Steps to Reproduce");
    expect(filled.priority).toBe("high");
    expect(filled.labels).toEqual(["bug"]);
  });

  it("interpolates provided placeholders into title and body", () => {
    const filled = applyTemplate("feature", {
      title: "Dark mode toggle",
      goal: "Let users switch themes",
    });
    expect(filled.title).toBe("Feature: Dark mode toggle");
    expect(filled.description).toContain("Let users switch themes");
    // The unprovided {{notes}} placeholder stays visible as a fill-in hint.
    expect(filled.description).toContain("{{notes}}");
  });

  it("leaves placeholders that were not provided verbatim", () => {
    const filled = applyTemplate("chore", { what: "Bump deps", title: "Bump deps" });
    expect(filled.title).toBe("Chore: Bump deps");
    expect(filled.description).toContain("Bump deps");
    // {{why}} was not supplied -> preserved as a hint.
    expect(filled.description).toContain("{{why}}");
  });

  it("treats an explicitly empty placeholder value as empty (substituted)", () => {
    const filled = applyTemplate("feature", { title: "X", goal: "" });
    // goal provided but empty -> substituted with "", not left as {{goal}}.
    expect(filled.description).not.toContain("{{goal}}");
    expect(filled.description.startsWith("## Goal\n\n")).toBe(true);
  });

  it("returns a fresh labels array that is safe to mutate", () => {
    const a = applyTemplate("bug");
    const b = applyTemplate("bug");
    a.labels.push("mutated");
    expect(b.labels).toEqual(["bug"]); // not shared/mutated
  });

  it("interpolates placeholders with surrounding whitespace inside braces", () => {
    const filled = applyTemplate("spec", { title: "Migrate cache" });
    expect(filled.title).toBe("Migrate cache"); // spec has no Feature:/Bug: prefix
  });
});

describe("template registry helpers", () => {
  it("exposes the four default template ids", () => {
    const ids = templateIds();
    for (const id of ["feature", "bug", "chore", "spec"]) {
      expect(ids).toContain(id);
    }
  });

  it("listTemplates returns templates with a label and priority each", () => {
    const list = listTemplates();
    expect(list.length).toBeGreaterThanOrEqual(4);
    for (const tpl of list) {
      expect(typeof tpl.label).toBe("string");
      expect(tpl.label.length).toBeGreaterThan(0);
      expect(["low", "medium", "high", "urgent"]).toContain(tpl.priority);
    }
  });
});
