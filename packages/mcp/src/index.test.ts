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
    expect(names).toContain("merge_pr");
  });
  it("denies create_repo to a developer (projects.create gate)", async () => {
    const out = await callTool("create_repo", { projectId: 1 }, ctx);
    expect(out).toMatch(/not permitted to "projects.create"/);
  });
  it("create_repo requires a configured git host", async () => {
    const mgr = { ...ctx, actorRole: "manager" as const };
    const out = await callTool("create_repo", { projectId: 1 }, mgr);
    expect(out).toMatch(/git host not configured/);
  });
  it("denies merge_pr to a role without git.submit (e.g. support)", async () => {
    const out = await callTool("merge_pr", { prNumber: 1 }, { ...ctx, actorRole: "support" as const });
    expect(out).toMatch(/not permitted to "git.submit"/);
  });
  it("merge_pr requires a configured git host", async () => {
    const mgr = { ...ctx, actorRole: "manager" as const };
    const out = await callTool("merge_pr", { prNumber: 1 }, mgr);
    expect(out).toMatch(/git host not configured/);
  });
});

describe("tool input schemas are well-specified", () => {
  const schema = (name: string) => TOOLS.find((t) => t.name === name)!.inputSchema;

  it("update_issue_status constrains status to an enum", () => {
    const s = schema("update_issue_status") as any;
    expect(s.properties.status.enum).toEqual(["todo", "in_progress", "review", "deploy", "done"]);
    expect(s.required).toEqual(["issueId", "status"]);
    expect(s.additionalProperties).toBe(false);
  });

  it("list_issues status is an enum, not a free string", () => {
    const s = schema("list_issues") as any;
    expect(s.properties.status.enum).toBeDefined();
  });

  it("create_issue documents priority as an enum", () => {
    const s = schema("create_issue") as any;
    expect(s.properties.priority.enum).toEqual(["low", "medium", "high", "urgent"]);
    expect(s.properties.priority.type).toBe("string");
  });

  it("every parameter property has a description", () => {
    for (const t of TOOLS) {
      const s = t.inputSchema as any;
      for (const [k, v] of Object.entries(s.properties ?? {})) {
        expect((v as any).description, `${t.name}.${k} lacks a description`).toBeTruthy();
      }
    }
  });

  it("every tool sets additionalProperties: false", () => {
    for (const t of TOOLS) {
      expect((t.inputSchema as any).additionalProperties, `${t.name} missing additionalProperties:false`).toBe(false);
    }
  });
});
