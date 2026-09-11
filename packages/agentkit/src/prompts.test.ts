import { describe, expect, it } from "bun:test";
import { developerSpecHandoff } from "./prompts.js";

describe("developerSpecHandoff (issue #517)", () => {
  it("with a recorded branch emits the handoff override naming the branch + file and forbidding writing the spec", () => {
    const text = developerSpecHandoff("feat/foo-517", "specs/0517-foo.md");
    // Names the existing branch and the committed file.
    expect(text).toContain("feat/foo-517");
    expect(text).toContain("specs/0517-foo.md");
    // Tells the developer to check out the EXISTING branch and open the PR from it.
    expect(text).toContain("git checkout feat/foo-517");
    expect(text).toMatch(/head branch/);
    // Explicitly overrides the spec-first directive.
    expect(text).toMatch(/Do NOT create or commit a `specs\/`/);
    // No leftover legacy directive.
    expect(text).not.toMatch(/SPEC-FIRST/);
  });

  it("works without a file path (branch-only handoff)", () => {
    const text = developerSpecHandoff("feat/bar-9", null);
    expect(text).toContain("feat/bar-9");
    expect(text).toMatch(/Do NOT create or commit a `specs\/`/);
  });

  it("with no branch (null/empty/whitespace) emits the legacy spec-first directive verbatim (no regression)", () => {
    for (const b of [null, undefined, "", "   "]) {
      const text = developerSpecHandoff(b, "specs/0009-x.md");
      expect(text).toMatch(/SPEC-FIRST/);
      expect(text).toMatch(/specs\/NNNN-<slug>\.md/);
      // Must not leak the handoff override.
      expect(text).not.toMatch(/SPEC-HANDOFF/);
      expect(text).not.toMatch(/Do NOT create or commit/);
    }
  });
});
