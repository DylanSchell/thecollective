import { describe, it, expect } from "vitest";
import { callTool, TOOLS } from "./index.js";

const ctx = { db: {} as any, actorId: 1, actorRole: "developer" as const };

describe("callTool dispatch + role checks", () => {
  it("returns an error for an unknown tool", async () => {
    const out = await callTool("no_such_tool", {}, ctx);
    expect(out).toMatch(/unknown tool/);
  });
  it("denies create_project to a developer (projects.create)", async () => {
    const out = await callTool("create_project", { name: "x" }, ctx);
    expect(out).toMatch(/not permitted to "projects.create"/);
  });
  it("denies create_idea to a developer (ideas.seed)", async () => {
    const out = await callTool("create_idea", { title: "x" }, ctx);
    expect(out).toMatch(/not permitted to "ideas.seed"/);
  });
  it("denies assign_issue to a developer (issues.assign)", async () => {
    const out = await callTool("assign_issue", { issueId: 1, assigneeId: 2 }, ctx);
    expect(out).toMatch(/not permitted to "issues.assign"/);
  });
  it("exposes the full tool surface", () => {
    const names = TOOLS.map((t) => t.name).sort();
    expect(names).toContain("post_message");
    expect(names).toContain("list_board");
    expect(names).toContain("update_issue_status");
    expect(names).toContain("assign_issue");
  });
});
