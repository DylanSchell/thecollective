import { describe, it, expect } from "vitest";
import { can, assertCan, PermissionError, ROLES, ROLE_CAPABILITIES } from "./index.js";

describe("auth RBAC", () => {
  it("ROLES covers every role and each has capabilities", () => {
    const roles = ["manager", "team-lead", "architect", "developer", "marketing", "documentation", "devops", "support"];
    expect([...ROLES].sort()).toEqual([...roles].sort());
    for (const r of roles) {
      expect(ROLE_CAPABILITIES[r as keyof typeof ROLE_CAPABILITIES].length).toBeGreaterThan(0);
    }
  });
  it("can() is true only for granted capabilities", () => {
    expect(can("manager", "ideas.seed")).toBe(true);
    expect(can("developer", "ideas.seed")).toBe(false);
    expect(can("developer", "issues.update")).toBe(true);
    expect(can("architect", "issues.update")).toBe(true);
    expect(can("manager", "issues.update")).toBe(true);
    expect(can("marketing", "issues.update")).toBe(false);
    expect(can("devops", "git.submit")).toBe(true);
    expect(can("devops", "issues.update")).toBe(true);
    expect(can("devops", "ideas.seed")).toBe(false);
    expect(can("support", "issues.create")).toBe(true);
    expect(can("support", "issues.update")).toBe(true);
    expect(can("support", "chat.post")).toBe(true);
    expect(can("support", "git.submit")).toBe(false);
    expect(can("manager", "git.submit")).toBe(true); // merges reviewed, CI-green PRs
    expect(can("manager", "issues.create")).toBe(true); // manager tracks chat requests as issues
    expect(can("manager", "git.read")).toBe(true); // manager lists PRs / reads CI itself
    expect(can("architect", "git.review")).toBe(true); // architect formally approves PRs
    expect(can("manager", "git.review")).toBe(false); // manager merges, does not review (separation)
    expect(can("team-lead", "marketing.build")).toBe(false);
    expect(can("documentation", "docs.write")).toBe(true);
  });
  it("assertCan throws PermissionError for a disallowed capability", () => {
    expect(() => assertCan("developer", "projects.create")).toThrow(PermissionError);
    expect(() => assertCan("developer", "projects.create")).toThrow(/not permitted/);
  });
  it("assertCan allows a granted capability", () => {
    expect(() => assertCan("manager", "ideas.seed")).not.toThrow();
    expect(() => assertCan("architect", "issues.update")).not.toThrow();
    expect(() => assertCan("manager", "issues.update")).not.toThrow();
  });
});
