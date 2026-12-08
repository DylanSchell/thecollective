import { describe, it, expect } from "bun:test";
import { openDb, SCHEMA_SQL } from "@collective/core";
import { createIssue } from "@collective/issues";
import * as projects from "@collective/projects";
import { callTool, TOOLS, maybeMergeApprovedReview } from "./index.js";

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
    // merges are deterministic — no merge tool exists for agents
    expect(names).not.toContain("merge_pr");
    // Issue #389: issue watchers / subscription
    expect(names).toContain("watch_issue");
    expect(names).toContain("unwatch_issue");
  });

  it("watch_issue / unwatch_issue (issue #389) follow/unfollow an issue for the caller", async () => {
    const db = openDb(":memory:");
    for (const sql of SCHEMA_SQL) db.run(sql);
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES ('Devon','devon@thecollective.com','developer','agent',1)");
    const issue = createIssue(db, { title: "Watch via tool" });
    const agentCtx = { db, actorId: 1, actorRole: "developer" as const, actorEmail: "devon@thecollective.com" };
    expect(await callTool("watch_issue", { issueId: issue.id }, agentCtx)).toMatch(/watching issue/);
    // duplicate watch is a no-op (already watching)
    expect(await callTool("watch_issue", { issueId: issue.id }, agentCtx)).toMatch(/already watching/);
    expect(await callTool("unwatch_issue", { issueId: issue.id }, agentCtx)).toMatch(/stopped watching/);
    expect(await callTool("unwatch_issue", { issueId: issue.id }, agentCtx)).toMatch(/not watching/);
  });
  it("list_board never surfaces the done lane to agents (architect duplicate-check pollution)", async () => {
    // Agent-facing list_board must exclude done UNCONDITIONALLY. The done lane is
    // a web-UI render concern; surfacing it to agents flooded the architect's
    // context (~70KB for one project) and stalled it before it wrote the
    // architect-feature suggestions.
    const db = openDb(":memory:");
    for (const sql of SCHEMA_SQL) db.run(sql);
    const proj = projects.createProject(db, { name: "P1", description: "d" });
    const done = createIssue(db, { projectId: proj.id, title: "done item", description: "x", status: "done" });
    const todo = createIssue(db, { projectId: proj.id, title: "todo item", description: "x", status: "todo" });
    const agentCtx = { db, actorId: 1, actorRole: "architect" as const };
    const out = await callTool("list_board", { projectId: proj.id }, agentCtx);
    const parsed = JSON.parse(out);
    const doneCol = parsed.columns.find((c: any) => c.status === "done");
    const todoCol = parsed.columns.find((c: any) => c.status === "todo");
    // Done lane must not be present for the agent, even though a done issue exists.
    expect(doneCol).toBeUndefined();
    expect(todoCol.issues.length).toBe(1);
    // The agent surface no longer accepts include_done, so it can't opt into the
    // done lane and pollute its own context.
    const schema = TOOLS.find((t) => t.name === "list_board")!.inputSchema as any;
    expect(schema.properties.include_done).toBeUndefined();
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
});

describe("deterministic role guards", () => {
  function seed() {
    const db = openDb(":memory:");
    for (const sql of SCHEMA_SQL) db.run(sql);
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES ('Archi','archi@t','architect','agent',0)");
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES ('Devon','devon@t','developer','agent',0)");
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES ('Mgr','mgr@t','manager','agent',0)");
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES ('JuniorBot','junior@t','junior','agent',0)");
    // The manager can NO longer assign (deterministic by spec rank) — these tests
    // act as the architect, who retains issues.assign for genuine reassignments.
    return { db, ctx: { db, actorId: 1, actorRole: "architect" as const } };
  }

  it("assign_issue refuses assigning implementation work to the architect", async () => {
    const { db, ctx } = seed();
    const i = createIssue(db, { title: "Implement X" }); // status todo
    const out = await callTool("assign_issue", { issueId: i.id, assigneeId: 1 }, ctx); // 1 = archi
    expect(out).toMatch(/refused/);
    expect(out).toMatch(/architect/);
    expect(db.get<{ assignee_id: number | null }>("SELECT assignee_id FROM issues WHERE id = ?", i.id)!.assignee_id).toBeNull();
  });

  it("assign_issue refuses assigning implementation work to the manager (assignment is deterministic by spec rank)", async () => {
    const { db, ctx } = seed();
    const mgr = db.get<{ id: number }>("SELECT id FROM users WHERE role='manager'")!.id;
    const i = createIssue(db, { title: "Implement a feature" }); // status todo
    const out = await callTool("assign_issue", { issueId: i.id, assigneeId: mgr }, ctx);
    expect(out).toMatch(/refused/);
    expect(out).toMatch(/manager/);
    expect(db.get<{ assignee_id: number | null }>("SELECT assignee_id FROM issues WHERE id = ?", i.id)!.assignee_id).toBeNull();
  });

  it("assign_issue still allows assigning to a developer", async () => {
    const { db, ctx } = seed();
    const i = createIssue(db, { title: "Implement X" });
    const out = await callTool("assign_issue", { issueId: i.id, assigneeId: 2 }, ctx); // 2 = devon
    expect(out).not.toMatch(/refused/);
    expect(db.get<{ assignee_id: number | null }>("SELECT assignee_id FROM issues WHERE id = ?", i.id)!.assignee_id).toBe(2);
  });

  it("update_issue with specRank=junior deterministically assigns to the junior agent (no manager)", async () => {
    const { db, ctx } = seed();
    const i = createIssue(db, { title: "Implement X" });
    const junior = db.get<{ id: number }>("SELECT id FROM users WHERE role='junior'")!.id;
    await callTool("update_issue", { issueId: i.id, spec: "## Spec\nSmall task", specRank: "junior" }, ctx);
    expect(db.get<{ assignee_id: number | null }>("SELECT assignee_id FROM issues WHERE id = ?", i.id)!.assignee_id).toBe(junior);
  });

  it("update_issue with specRank=senior deterministically assigns to the senior developer", async () => {
    const { db, ctx } = seed();
    const i = createIssue(db, { title: "Implement X" });
    await callTool("update_issue", { issueId: i.id, spec: "## Spec\nComplex task", specRank: "senior" }, ctx);
    expect(db.get<{ assignee_id: number | null }>("SELECT assignee_id FROM issues WHERE id = ?", i.id)!.assignee_id).toBe(2); // devon
  });

  it("a spec rank overrides a pre-existing mismatched assignment (the manager-assigned-before-spec case)", async () => {
    const { db, ctx } = seed();
    const i = createIssue(db, { title: "Implement X" });
    const junior = db.get<{ id: number }>("SELECT id FROM users WHERE role='junior'")!.id;
    // Manager-style pre-spec assignment to devon (allowed while rank-less).
    await callTool("assign_issue", { issueId: i.id, assigneeId: 2 }, ctx);
    expect(db.get<{ assignee_id: number | null }>("SELECT assignee_id FROM issues WHERE id = ?", i.id)!.assignee_id).toBe(2);
    // Archi writes the spec with a junior classification -> the rank routes it to junior.
    await callTool("update_issue", { issueId: i.id, spec: "## Spec", specRank: "junior" }, ctx);
    expect(db.get<{ assignee_id: number | null }>("SELECT assignee_id FROM issues WHERE id = ?", i.id)!.assignee_id).toBe(junior);
  });

  it("assign_issue refuses a manual assignment that contradicts the spec rank", async () => {
    const { db, ctx } = seed();
    const i = createIssue(db, { title: "Implement X" });
    await callTool("update_issue", { issueId: i.id, spec: "## Spec", specRank: "junior" }, ctx); // -> junior
    const out = await callTool("assign_issue", { issueId: i.id, assigneeId: 2 }, ctx); // try devon
    expect(out).toMatch(/refused/);
    expect(out).toMatch(/deterministic/);
  });

  it("update_issue with a spec but no rank does not assign (rank is the deterministic input)", async () => {
    const { db, ctx } = seed();
    const i = createIssue(db, { title: "Implement X" });
    await callTool("update_issue", { issueId: i.id, spec: "## Spec\nNo classification yet" }, ctx);
    expect(db.get<{ assignee_id: number | null }>("SELECT assignee_id FROM issues WHERE id = ?", i.id)!.assignee_id).toBeNull();
  });

  it("create_issue consumes an idea (marks seeded) when ideaId is passed", async () => {
    const { db, ctx } = seed();
    db.run("INSERT INTO ideas (title, description, status, submitted_by, created_at) VALUES ('Game idea','d','open',1,0)");
    const idea = db.get("SELECT id FROM ideas") as { id: number };
    const out = await callTool("create_issue", { title: "Implement game", ideaId: idea.id }, ctx);
    expect(out).not.toMatch(/ERROR/);
    const st = db.get("SELECT status FROM ideas WHERE id = ?", idea.id) as { status: string };
    expect(st.status).toBe("seeded");
  });
});

describe("tool input schemas are well-specified", () => {
  const schema = (name: string) => TOOLS.find((t) => t.name === name)!.inputSchema;

  it("update_issue_status constrains status to an enum", () => {
    const s = schema("update_issue_status") as any;
    expect(s.properties.status.enum).toEqual(["backlog", "todo", "in_progress", "review", "deploy", "done"]);
    expect(s.required).toEqual(["issueId", "status"]);
    expect(s.additionalProperties).toBe(false);
  });

  it("list_issues status is an enum, not a free string", () => {
    const s = schema("list_issues") as any;
    expect(s.properties.status.enum).toBeDefined();
  });

  it("get_issue requires an issueId and takes no other params", () => {
    const s = schema("get_issue") as any;
    expect(s.required).toEqual(["issueId"]);
    expect(s.properties.issueId.type).toBe("number");
    expect(s.properties.issueId.description).toBeTruthy();
    expect(Object.keys(s.properties)).toEqual(["issueId"]);
  });

  it("exposes get_issue on the tool surface", () => {
    const names = TOOLS.map((t) => t.name);
    expect(names).toContain("get_issue");
  });

  it("exposes get_project on the tool surface", () => {
    const names = TOOLS.map((t) => t.name);
    expect(names).toContain("get_project");
  });

  it("get_project requires a projectId", () => {
    const s = schema("get_project") as any;
    expect(s.required).toEqual(["projectId"]);
    expect(s.properties.projectId.type).toBe("number");
    expect(Object.keys(s.properties)).toEqual(["projectId"]);
  });

  it("list_issues status enum includes 'all'", () => {
    const s = schema("list_issues") as any;
    expect(s.properties.status.enum).toContain("all");
  });

  describe("focused issue/project tools (context hygiene)", () => {
    function seed() {
      const db = openDb(":memory:");
      for (const sql of SCHEMA_SQL) db.run(sql);
      db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES ('Archi','archi@t','architect','agent',0)");
      const proj = db.run("INSERT INTO projects (name, git_repo, deployable, created_at, updated_at) VALUES ('Aircade','thecollective/aircade',1,0,0)").lastInsertRowid;
      const open = createIssue(db, { title: "Open work", projectId: proj });
      const done = createIssue(db, { title: "Shipped work", projectId: proj });
      db.run("UPDATE issues SET status='done' WHERE id=?", done.id);
      return { db, proj, open, done };
    }
    const actx = (db: any) => ({ db, actorId: 1, actorRole: "architect" as const });

    it("get_project returns the project record + only its open issues (no done)", async () => {
      const { db, proj, open, done } = seed();
      const out = JSON.parse(await callTool("get_project", { projectId: proj }, actx(db)));
      expect(out.name).toBe("Aircade");
      expect(out.git_repo).toBe("thecollective/aircade");
      expect(out.deployable).toBe(true);
      expect(out.openIssueCount).toBe(1);
      expect(out.openIssues.map((i: any) => i.id)).toEqual([open.id]);
      expect(out.openIssues.map((i: any) => i.id)).not.toContain(done.id);
      // titles are included but descriptions are NOT (compact summary)
      expect(out.openIssues[0].description).toBeUndefined();
    });

    it("get_issue includes the issue's project context", async () => {
      const { db, open } = seed();
      const out = JSON.parse(await callTool("get_issue", { issueId: open.id }, actx(db)));
      expect(out.id).toBe(open.id);
      expect(out.project).toEqual(expect.objectContaining({ name: "Aircade", git_repo: "thecollective/aircade", deployable: true }));
    });

    it("list_issues excludes done by default and includes them with status 'all'", async () => {
      const { db, open, done } = seed();
      const openOnly = JSON.parse(await callTool("list_issues", {}, actx(db)));
      const ids = openOnly.map((i: any) => i.id);
      expect(ids).toContain(open.id);
      expect(ids).not.toContain(done.id);
      const everything = JSON.parse(await callTool("list_issues", { status: "all" }, actx(db)));
      expect(everything.map((i: any) => i.id)).toContain(done.id);
    });

    it("list_board always excludes the done lane for agents (context hygiene)", async () => {
      // The done lane is a web-UI render concern; surfacing it to agents can pull
      // ~70KB into a single call and stall them (architect-feature duplicate-check).
      // The agent path excludes done UNCONDITIONALLY, even if include_done is passed.
      const { db, open, done } = seed();
      const openBoard = JSON.parse(await callTool("list_board", {}, actx(db)));
      const cols = openBoard.columns as { status: string; issues: { id: number }[] }[];
      expect(cols.map((c) => c.status)).not.toContain("done");
      expect(cols.flatMap((c) => c.issues.map((i) => i.id))).toContain(open.id);
      expect(cols.flatMap((c) => c.issues.map((i) => i.id))).not.toContain(done.id);
      // include_done is gone from the agent surface; passing it must be ignored/false.
      const full = JSON.parse(await callTool("list_board", { include_done: true }, actx(db)));
      const fullCols = full.columns as { status: string; issues: { id: number }[] }[];
      expect(fullCols.map((c) => c.status)).not.toContain("done");
      // The schema no longer exposes include_done.
      const schema = TOOLS.find((t) => t.name === "list_board")!.inputSchema as any;
      expect(schema.properties.include_done).toBeUndefined();
    });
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

describe("get_issue singular read (feature #98)", () => {
  function seed() {
    const db = openDb(":memory:");
    for (const sql of SCHEMA_SQL) db.run(sql);
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES ('Devon','devon@t','developer','agent',0)");
    return { db, ctx: { db, actorId: 1, actorRole: "developer" as const } };
  }

  it("returns exactly the one requested issue by id", async () => {
    const { db, ctx } = seed();
    const a = createIssue(db, { title: "Issue A", description: "desc A" });
    const b = createIssue(db, { title: "Issue B", description: "desc B" });
    const out = await callTool("get_issue", { issueId: b.id }, ctx);
    expect(out).toMatch(/Issue B/);
    expect(out).not.toMatch(/Issue A/);
    // returns the full record, not a bare id/ok
    expect(out).toMatch(/desc B/);
    expect(out).toMatch(/"status"/);
  });

  it("errors clearly for an unknown/non-existent issue id", async () => {
    const { db, ctx } = seed();
    const out = await callTool("get_issue", { issueId: 99999 }, ctx);
    expect(out).toMatch(/no such issue/);
    expect(out).not.toMatch(/ERROR: Cannot read/);
  });
});

describe("deterministic deploy lane (issue #47)", () => {
  function seedCtx(role = "manager" as const) {
    const db = openDb(":memory:");
    for (const sql of SCHEMA_SQL) db.run(sql);
    return { db, ctx: { db, actorId: 1, actorRole: role } };
  }

  it("update_issue_status rejects moving an issue into deploy by hand", async () => {
    const { db, ctx } = seedCtx();
    const i = createIssue(db, { title: "X" });
    const out = await callTool("update_issue_status", { issueId: i.id, status: "deploy" }, ctx);
    expect(out).toMatch(/deploy is a deterministic lane/);
  });

  it("update_issue rejects moving an issue into deploy by hand", async () => {
    const { db, ctx } = seedCtx();
    const i = createIssue(db, { title: "Y" });
    const out = await callTool("update_issue", { issueId: i.id, status: "deploy" }, ctx);
    expect(out).toMatch(/deploy is a deterministic lane/);
  });
});

describe("create_project requires deployable (issue: Horse Tinder shipped nothing)", () => {
  function seed() {
    const db = openDb(":memory:");
    for (const sql of SCHEMA_SQL) db.run(sql);
    return { db, ctx: { db, actorId: 1, actorRole: "manager" as const } };
  }

  it("rejects a missing deployable argument with a clear error", async () => {
    const { ctx } = seed();
    const out = await callTool("create_project", { name: "Horse Tinder" }, ctx);
    expect(out).toMatch(/requires 'deployable'/);
  });

  it("auto-assigns the next free port when deployable and no port given", async () => {
    const { db, ctx } = seed();
    const out = await callTool("create_project", { name: "Site A", deployable: true }, ctx);
    expect(out).toMatch(/Site A/);
    const proj = projects.listProjects(db)[0];
    expect(proj.deployable).toBe(true);
    expect(proj.deploy_port).toBe(8081);
  });

  it("honors an explicit deployPort", async () => {
    const { db, ctx } = seed();
    await callTool("create_project", { name: "Horse Tinder", deployable: true, deployPort: 8086 }, ctx);
    const proj = projects.listProjects(db)[0];
    expect(proj.deploy_port).toBe(8086);
  });

  it("non-deployable projects get no port and route merged work to done (not deploy)", async () => {
    const { db, ctx } = seed();
    await callTool("create_project", { name: "CLI tool", deployable: false }, ctx);
    const proj = projects.listProjects(db)[0];
    expect(proj.deployable).toBe(false);
    expect(proj.deploy_port).toBeNull();
  });

  it("update_project can set deployPort on an existing project", async () => {
    const { db, ctx } = seed();
    await callTool("create_project", { name: "Site B", deployable: true }, ctx);
    const proj = projects.listProjects(db)[0];
    const out = await callTool("update_project", { projectId: proj.id, deployPort: 8090 }, ctx);
    expect(out).not.toMatch(/not found/);
    expect(projects.getProject(db, proj.id)!.deploy_port).toBe(8090);
  });
});

describe("deterministic pr_number back-link + merge resolution", () => {
  function seed(overrides: { deployable?: number; prNumber?: number; status?: string } = {}) {
    const db = openDb(":memory:");
    for (const sql of SCHEMA_SQL) db.run(sql);
    db.run("INSERT INTO projects (name, git_repo, deployable, created_at, updated_at) VALUES ('The Collective', 'dylan/thecollective', ?, ?, ?)",
      overrides.deployable ?? 1, Date.now(), Date.now());
    const proj = db.get<{ id: number }>("SELECT id FROM projects ORDER BY id DESC LIMIT 1")!.id;
    const issue = createIssue(db, { title: "Some work", projectId: proj });
    db.run("UPDATE issues SET status=?, pr_number=?, pr_repo=? WHERE id=?",
      overrides.status ?? "in_progress", overrides.prNumber ?? 42, "dylan/thecollective", issue.id);
    return { db, issue };
  }

  const fakeGit = {
    openPr: async () => ({ number: 42, state: "open", merged: false, title: "PR", url: "u", head: "feat/x" }),
    // forgejo semantics: a merged PR reports state "closed" + merged=true
    mergePr: async () => ({ number: 42, state: "closed", merged: true, title: "PR", url: "u" }),
  };
  // open_pr requires git.submit — held by developer/junior (implementation
  // roles). The manager never submits or merges code (git.submit was revoked).
  const devCtx = (db: any) => ({ db, actorId: 1, actorRole: "developer" as const, git: fakeGit as any });

  it("open_pr resolves the repo from the claimed in_progress issue when repo/issueId are omitted", async () => {
    const { db, issue } = seed();
    db.run("UPDATE issues SET status='in_progress', claimed_by='devon@thecollective.com', pr_number=NULL, pr_repo=NULL WHERE id=?", issue.id);
    let called: any = null;
    const ctx = {
      db, actorId: 1, actorRole: "developer" as const,
      actorEmail: "devon@thecollective.com", actorName: "Devon",
      git: { openPr: async (args: any) => { called = args; return { number: 42, state: "open", merged: false, title: "PR", url: "u", head: "feat/x" }; } } as any,
    };
    const out = await callTool("open_pr", { head: "feat/x", title: "PR" }, ctx);
    expect(out).not.toMatch(/could not determine/);
    expect(called.owner).toBe("dylan");
    expect(called.repo).toBe("thecollective");
  });

  it("open_pr errors with explicit guidance when no repo is resolvable", async () => {
    const { db } = seed();
    const out = await callTool("open_pr", { head: "feat/x", title: "PR" }, devCtx(db));
    expect(out).toMatch(/could not determine repo owner\/name/);
    expect(out).toMatch(/issueId=<N>/);
  });

  it("list_git_log resolves the repo from issueId and returns the project's git log", async () => {
    const { db, issue } = seed();
    const commits = [
      { sha: "abc", message: "feat: add CLI tool", author: "Devon", date: 1000, url: "u" },
      { sha: "def", message: "fix: typo", author: "Archi", date: 500, url: "u2" },
    ];
    const git = { listGitLog: async (args: any) => { called = args; return commits; } } as any;
    let called: any = null;
    const ctx = { db, actorId: 1, actorRole: "architect" as const, git };
    const out = await callTool("list_git_log", { issueId: issue.id }, ctx);
    const parsed = JSON.parse(out);
    expect(called.owner).toBe("dylan");
    expect(called.repo).toBe("thecollective");
    expect(parsed).toHaveLength(2);
    expect(parsed[0].message).toBe("feat: add CLI tool");
  });

  it("list_git_log errors with guidance when no repo is resolvable", async () => {
    const { db } = seed();
    // issueId with no project repo, no owner/repo, no projectId
    const out = await callTool("list_git_log", { issueId: 99999 }, { db, actorId: 1, actorRole: "architect" as const, git: {} as any });
    expect(out).toMatch(/could not determine repo owner\/name/);
  });

  it("list_merged_feats returns only feat-scoped commits with subject + description, newest first", async () => {
    const { db, issue } = seed();
    const commits = [
      { sha: "a", message: "feat(core): add live dashboard\n\nRenders agent health live.", author: "D", date: 3000, url: "u" },
      { sha: "b", message: "fix: typo in nav", author: "A", date: 2000, url: "u" },
      { sha: "c", message: "Merge pull request #1 from feat/x", author: "M", date: 1500, url: "u" },
      { sha: "d", message: "docs: update readme", author: "A", date: 1000, url: "u" },
      { sha: "e", message: "feat: add CLI\n\nNew CLI entrypoint.", author: "D", date: 500, url: "u" },
    ];
    const git = { listGitLog: async () => commits } as any;
    const out = await callTool("list_merged_feats", { issueId: issue.id }, { db, actorId: 1, actorRole: "architect" as const, git });
    const parsed = JSON.parse(out);
    // Only feat commits (a and e), newest first; fix/docs/merge excluded.
    expect(parsed.map((c: any) => c.sha)).toEqual(["a", "e"]);
    expect(parsed[0].subject).toBe("add live dashboard");
    expect(parsed[0].description).toBe("Renders agent health live.");
    expect(parsed[1].subject).toBe("add CLI");
    expect(parsed[1].description).toBe("New CLI entrypoint.");
  });

  it("list_merged_feats errors with guidance when no repo is resolvable", async () => {
    const { db } = seed();
    const out = await callTool("list_merged_feats", { issueId: 99999 }, { db, actorId: 1, actorRole: "architect" as const, git: { listGitLog: async () => [] } as any });
    expect(out).toMatch(/could not determine repo owner\/name/);
  });

  it("list_rejected_ideas returns all rejected ideas newest first, and filters by projectId", async () => {
    const { db } = seed();
    const projA = projects.createProject(db, { name: "A", description: "d" });
    const projB = projects.createProject(db, { name: "B", description: "d" });
    const archCtx = { db, actorId: 1, actorRole: "architect" as const };
    projects.recordRejectedIdea(db, { projectId: projA.id, title: "Rejected A", description: "idea A", reason: "not needed" });
    projects.recordRejectedIdea(db, { projectId: projB.id, title: "Rejected B", description: "idea B" });
    // All, newest first (B recorded after A).
    const all = JSON.parse(await callTool("list_rejected_ideas", {}, archCtx));
    expect(all.map((r: any) => r.title)).toEqual(["Rejected B", "Rejected A"]);
    expect(all[1].reason).toBe("not needed");
    // Filter to one project.
    const onlyA = JSON.parse(await callTool("list_rejected_ideas", { projectId: projA.id }, archCtx));
    expect(onlyA.map((r: any) => r.title)).toEqual(["Rejected A"]);
  });

  it("review_pr REQUEST_CHANGES records the reviewed head SHA (rework baseline)", async () => {
    const { db } = seed();
    const issue = createIssue(db, { title: "baseline capture" });
    db.run("UPDATE issues SET status='review', pr_number=45, pr_repo='dylan/thecollective' WHERE id=?", issue.id);
    const git = {
      ...fakeGit,
      getPr: async () => ({ number: 45, state: "open", merged: false, title: "PR", url: "u", head: "feat/x", base: "main", headSha: "abc123def456" }),
      reviewPr: async () => ({ id: 7, state: "changes_requested", user: "archi" }),
    };
    await callTool(
      "review_pr", { prNumber: 45, issueId: issue.id, event: "REQUEST_CHANGES", body: "please fix" },
      { db, actorId: 2, actorRole: "architect" as const, git: git as any },
    );
    const row = db.get<{ reviewed_sha: string | null }>("SELECT reviewed_sha FROM issues WHERE id=?", issue.id)!;
    expect(row.reviewed_sha).toBe("abc123def456");
  });

  it("review_pr APPROVED does NOT record a reviewed_sha baseline", async () => {
    const { db } = seed();
    const issue = createIssue(db, { title: "approve no baseline" });
    db.run("UPDATE issues SET status='review', pr_number=46, pr_repo='dylan/thecollective' WHERE id=?", issue.id);
    const git = {
      ...fakeGit,
      getPr: async () => ({ number: 46, state: "open", merged: false, title: "PR", url: "u", head: "feat/x", base: "main", headSha: "abc123def456" }),
      reviewPr: async () => ({ id: 8, state: "approved", user: "archi" }),
    };
    await callTool(
      "review_pr", { prNumber: 46, issueId: issue.id, event: "APPROVED", body: "looks good" },
      { db, actorId: 2, actorRole: "architect" as const, git: git as any },
    );
    const row = db.get<{ reviewed_sha: string | null }>("SELECT reviewed_sha FROM issues WHERE id=?", issue.id)!;
    expect(row.reviewed_sha).toBeNull();
  });

  it("review_pr REQUEST_CHANGES on junior-written work deterministically re-assigns to the senior developer", async () => {
    const { db } = seed();
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES ('Devon','devon@t','developer','agent',0)");
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES ('JuniorBot','junior@t','junior','agent',0)");
    const junior = db.get<{ id: number }>("SELECT id FROM users WHERE role='junior'")!.id;
    const senior = db.get<{ id: number }>("SELECT id FROM users WHERE role='developer' AND kind='agent'")!.id;
    const issue = createIssue(db, { title: "junior work", assigneeId: junior });
    db.run("UPDATE issues SET status='review', pr_number=43, pr_repo='dylan/thecollective' WHERE id=?", issue.id);
    const git = { ...fakeGit, reviewPr: async () => ({ id: 7, state: "changes_requested", user: "archi" }) };
    const out = JSON.parse(await callTool(
      "review_pr", { prNumber: 43, issueId: issue.id, event: "REQUEST_CHANGES", body: "Needs senior-level design." },
      { db, actorId: 2, actorRole: "architect" as const, git: git as any },
    ));
    expect(out.issue).toContain("reassigned to senior");
    const row = db.get<{ status: string; assignee_id: number | null; description: string }>(
      "SELECT status, assignee_id, description FROM issues WHERE id=?", issue.id,
    )!;
    expect(row.status).toBe("in_progress");
    expect(row.assignee_id).toBe(senior); // junior -> senior, deterministic
    expect(row.description).toContain("reassigned to the senior developer");
  });

  it("review_pr REQUEST_CHANGES on non-junior work keeps the assignee", async () => {
    const { db } = seed();
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES ('Devon','devon@t','developer','agent',0)");
    const senior = db.get<{ id: number }>("SELECT id FROM users WHERE role='developer' AND kind='agent'")!.id;
    const issue = createIssue(db, { title: "senior work", assigneeId: senior });
    db.run("UPDATE issues SET status='review', pr_number=44, pr_repo='dylan/thecollective' WHERE id=?", issue.id);
    const git = { ...fakeGit, reviewPr: async () => ({ id: 7, state: "changes_requested", user: "archi" }) };
    const out = JSON.parse(await callTool(
      "review_pr", { prNumber: 44, issueId: issue.id, event: "REQUEST_CHANGES", body: "Fix the edge case." },
      { db, actorId: 2, actorRole: "architect" as const, git: git as any },
    ));
    expect(out.issue).not.toContain("reassigned to senior");
    expect(db.get<{ assignee_id: number | null }>("SELECT assignee_id FROM issues WHERE id=?", issue.id)!.assignee_id).toBe(senior);
  });

  it("review_pr REQUEST_CHANGES returns the issue to in_progress with the PR back-link + a feedback note", async () => {
    const { db, issue } = seed({ status: "review" });
    const git = { ...fakeGit, reviewPr: async () => ({ id: 7, state: "changes_requested", user: "archi" }) };
    const archiCtx = (d: any) => ({ db: d, actorId: 2, actorRole: "architect" as const, git: git as any });
    const out = JSON.parse(await callTool(
      "review_pr", { prNumber: 42, issueId: issue.id, event: "REQUEST_CHANGES", body: "The movement is inverted." },
      archiCtx(db),
    ));
    expect(out.issue).toContain("returned to in_progress for rework");
    const row = db.get<{ status: string; claimed_by: string | null; pr_number: number | null; description: string }>(
      "SELECT status, claimed_by, pr_number, description FROM issues WHERE id=?", issue.id,
    )!;
    expect(row.status).toBe("in_progress");
    expect(row.claimed_by).toBeNull();
    expect(row.pr_number).toBe(42); // the open PR stays — rework pushes to it
    expect(row.description).toContain("## Review feedback (REQUEST_CHANGES — PR #42)");
    expect(row.description).toContain("The movement is inverted.");
  });

  it("review_pr APPROVED immediately merges an open+approved PR deterministically and routes to done", async () => {
    const { db, issue } = seed({ status: "review", deployable: 1 });
    const git = {
      ...fakeGit,
      reviewPr: async () => ({ id: 7, state: "approved", user: "archi" }),
      getPr: async () => ({ number: 42, state: "open", merged: false, title: "PR", url: "u", head: "feat/x", base: "main" }),
      getPrStatus: async () => ({ state: "success", statuses: [], reviewState: "approved", approvedBy: ["archi"] }),
    };
    const archiCtx = (d: any) => ({ db: d, actorId: 2, actorRole: "architect" as const, git: git as any });
    const out = JSON.parse(await callTool("review_pr", { prNumber: 42, issueId: issue.id, event: "APPROVED" }, archiCtx(db)));
    expect(out.autoMerged).toBe(true);
    expect(out.routedTo).toBe("done"); // deploy lane retired — merged work is done at merge
    expect(db.get<{ status: string }>("SELECT status FROM issues WHERE id=?", issue.id)!.status).toBe("done");
  });

  it("review_pr APPROVED does NOT merge when CI is FAILING (red build) — ci_error recorded for the rework prompt", async () => {
    const { db, issue } = seed({ status: "review" });
    const git = {
      ...fakeGit,
      reviewPr: async () => ({ id: 7, state: "approved", user: "archi" }),
      getPr: async () => ({ number: 42, state: "open", merged: false, title: "PR", url: "u", head: "feat/x", base: "main" }),
      getPrStatus: async () => ({ state: "failure", statuses: [{ context: "CI / build", state: "failure", description: "typecheck failed", targetUrl: "http://ci/1" }], reviewState: "approved", approvedBy: ["archi"] }),
    };
    const archiCtx = (d: any) => ({ db: d, actorId: 2, actorRole: "architect" as const, git: git as any });
    const out = JSON.parse(await callTool("review_pr", { prNumber: 42, issueId: issue.id, event: "APPROVED" }, archiCtx(db)));
    expect(out.autoMerged).toBeUndefined();
    const row = db.get<{ status: string; ci_error: string | null }>("SELECT status, ci_error FROM issues WHERE id=?", issue.id)!;
    expect(row.status).toBe("review"); // the merge sweep flips it to rework
    expect(row.ci_error).toContain("typecheck failed"); // CI log attached to the rework prompt
  });

  it("maybeMergeApprovedReview REFUSES a conflicted PR (mergeable=false) with reason 'conflicts' — no merge attempt, sweep returns it to rework", async () => {
    const { db, issue } = seed({ status: "review" });
    let mergeCalled = false;
    const git = {
      ...fakeGit,
      mergePr: async () => { mergeCalled = true; return { number: 42, state: "merged", merged: true, title: "PR", url: "u" }; },
      getPr: async () => ({ number: 42, state: "open", merged: false, mergeable: false, title: "PR", url: "u", head: "feat/x", base: "main" }),
      getPrStatus: async () => ({ state: "success", statuses: [], reviewState: "approved", approvedBy: ["archi"] }),
    };
    const out = await maybeMergeApprovedReview(db, git as any, { issueId: issue.id });
    expect(out.merged).toBe(false);
    expect(out.reason).toBe("conflicts");
    expect(out.ciError).toMatch(/conflicts with the target branch/);
    expect(mergeCalled).toBe(false); // the pre-check routes to rework BEFORE any merge attempt
  });

  it("maybeMergeApprovedReview PROCEEDS when mergeable is unknown/undefined (behind-but-clean PR is not forced to rebase)", async () => {
    const { db, issue } = seed({ status: "review" });
    const git = {
      ...fakeGit,
      mergePr: async () => ({ number: 42, state: "closed", merged: true, title: "PR", url: "u" }),
      getPr: async () => ({ number: 42, state: "open", merged: false, title: "PR", url: "u", head: "feat/x", base: "main" }),
      getPrStatus: async () => ({ state: "success", statuses: [], reviewState: "approved", approvedBy: ["archi"] }),
    };
    const out = await maybeMergeApprovedReview(db, git as any, { issueId: issue.id });
    expect(out.merged).toBe(true); // a clean PR merges even when behind — conflicts only
  });

  it("maybeMergeApprovedReview CLEARS ci_error once the PR's CI is green again", async () => {
    const { db, issue } = seed({ status: "review" });
    db.run("UPDATE issues SET ci_error='[failure] CI / build: typecheck failed' WHERE id=?", issue.id);
    const git = {
      ...fakeGit,
      getPr: async () => ({ number: 42, state: "open", merged: false, title: "PR", url: "u", head: "feat/x", base: "main" }),
      getPrStatus: async () => ({ state: "success", statuses: [{ context: "CI / build", state: "success" }], reviewState: "approved", approvedBy: ["archi"] }),
    };
    await maybeMergeApprovedReview(db, git as any, { issueId: issue.id });
    expect(db.get<{ ci_error: string | null }>("SELECT ci_error FROM issues WHERE id=?", issue.id)!.ci_error).toBeNull();
  });

  it("open_pr REFUSES on a rework (an open back-linked PR already exists) — the sweep re-enters review", async () => {
    const { db, issue } = seed({ status: "in_progress" }); // seed() sets the pr_number=42 back-link
    const git = { ...fakeGit, getPr: async () => ({ number: 42, state: "open", merged: false, title: "PR", url: "http://p/42", head: "feat/x", base: "main" }) };
    const out = await callTool("open_pr", { head: "feat/rework", title: "PR", issueId: issue.id }, { db, actorId: 1, actorRole: "developer" as const, git: git as any });
    expect(out).toMatch(/Cannot open a new PR for issue #/);
    expect(out).toMatch(/already has open PR #42/);
    expect(out).toMatch(/REWORK/);
    // the back-link is untouched and the issue stays in_progress (truthful) —
    // the git-truth sweep re-enters review when the PR head changes
    const row = db.get<{ status: string; pr_number: number; claimed_by: string | null }>(
      "SELECT status, pr_number, claimed_by FROM issues WHERE id = ?", issue.id,
    )!;
    expect(row.status).toBe("in_progress");
    expect(row.pr_number).toBe(42);
  });

  it("open_pr with a CLOSED/merged back-linked PR allows a fresh PR (new lifecycle)", async () => {
    const { db, issue } = seed({ status: "in_progress" });
    const git = { ...fakeGit, getPr: async () => ({ number: 42, state: "closed", merged: true, title: "PR", url: "u", head: "feat/x", base: "main" }) };
    let opened = false;
    const ctx = { db, actorId: 1, actorRole: "developer" as const, git: { ...git, openPr: async (a: any) => { opened = true; return { number: 43, state: "open", merged: false, title: "PR", url: "u", head: a.head }; } } as any };
    await callTool("open_pr", { head: "feat/v2", title: "PR", issueId: issue.id }, ctx);
    expect(opened).toBe(true);
  });

  it("update_issue_status refuses moving an issue to review WITHOUT a PR back-link (no PR-less ghosts)", async () => {
    const { db } = seed();
    const issue = createIssue(db, { title: "no pr yet" }); // status todo, pr_number NULL
    const devCtx = { db, actorId: 1, actorRole: "developer" as const };
    const out = await callTool("update_issue_status", { issueId: issue.id, status: "review" }, devCtx);
    expect(out).toMatch(/review requires an open PR back-link/);
    expect(db.get<{ status: string }>("SELECT status FROM issues WHERE id=?", issue.id)!.status).toBe("todo");
    // with a back-link recorded it is allowed
    db.run("UPDATE issues SET pr_number=9, pr_repo='dylan/thecollective' WHERE id=?", issue.id);
    const ok = await callTool("update_issue_status", { issueId: issue.id, status: "review" }, devCtx);
    expect(ok).toMatch(/review/);
    expect(db.get<{ status: string }>("SELECT status FROM issues WHERE id=?", issue.id)!.status).toBe("review");
  });

  it("open_pr records pr_number + pr_repo and advances to review", async () => {
    const { db, issue } = seed();
    db.run("UPDATE issues SET status='todo', pr_number=NULL, pr_repo=NULL WHERE id=?", issue.id);
    const out = JSON.parse(await callTool("open_pr", { head: "feat/x", title: "PR", issueId: issue.id }, devCtx(db)));
    expect(out.issueAdvancedToReview).toBe(true);
    const row = db.get<{ status: string; pr_number: number; pr_repo: string }>("SELECT status, pr_number, pr_repo FROM issues WHERE id=?", issue.id)!;
    expect(row.status).toBe("review");
    expect(row.pr_number).toBe(42);
    expect(row.pr_repo).toBe("dylan/thecollective");
  });
});

describe("list_messages (bounded unread-first MCP tool)", () => {
  function setup(readerId = 1) {
    const db = openDb(":memory:");
    for (const sql of SCHEMA_SQL) db.run(sql);
    // list_messages is support-role-only at the API gate (#214). callTool here
    // exercises the bounding logic directly, so model the realistic caller: the
    // SUPPORT agent reads messages posted by another user.
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES ('Support','support@t.com','support','agent',?)", Date.now());
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES ('Devon','devon@t.com','developer','agent',?)", Date.now());
    const ch = db.run("INSERT INTO channels (name, kind, created_at) VALUES ('general','team',?)", Date.now());
    const channelId = Number(ch.lastInsertRowid);
    const ctx = { db, actorId: readerId, actorRole: "support" as const };
    function addMsg(body: string, createdAt: number): void {
      db.run("INSERT INTO messages (channel_id, author_id, body, thread_root_id, mentions, created_at) VALUES (?, 2, ?, NULL, '[]', ?)", channelId, body, createdAt);
    }
    return { db, channelId, ctx, addMsg };
  }

  it("default is unread+24h: recent message returned, older-than-24h excluded", async () => {
    const { channelId, ctx, addMsg } = setup();
    const now = Date.now();
    addMsg("old news", now - 48 * 3600_000);   // outside the 24h window
    addMsg("recent update", now - 1 * 3600_000); // inside the window
    const out = JSON.parse(await callTool("list_messages", { channelId }, ctx));
    expect(out.mode).toBe("unread+24h");
    expect(out.messages.map((m: any) => m.body)).toEqual(["recent update"]);
    expect(out.truncated).toBe(false);
  });

  it("repeated reads are incremental (unread exclusion) after a new message arrives", async () => {
    const { channelId, ctx, addMsg } = setup();
    const now = Date.now();
    addMsg("first", now - 1 * 3600_000);
    const first = JSON.parse(await callTool("list_messages", { channelId }, ctx));
    expect(first.messages.map((m: any) => m.body)).toEqual(["first"]);
    // the first call advanced actorId's read cursor; a later message is now "new"
    addMsg("second", now + 5 * 60_000);
    const second = JSON.parse(await callTool("list_messages", { channelId }, ctx));
    expect(second.messages.map((m: any) => m.body)).toEqual(["second"]);
  });

  it("all:true opts into full history and is still hard size-capped", async () => {
    const { channelId, ctx, addMsg } = setup();
    const now = Date.now();
    // many long recent messages so the full dump exceeds the ~50K char budget
    for (let i = 0; i < 60; i++) addMsg("m" + i + " " + "x".repeat(1200), now - 3600_000 + i * 1000);
    const full = JSON.parse(await callTool("list_messages", { channelId, all: true }, ctx));
    expect(full.mode).toBe("full-history(bounded)");
    expect(full.truncated).toBe(true);
    expect(full.omitted).toBeGreaterThan(0);
    // the bounded messages array re-serializes under the ~50K char ceiling
    expect(JSON.stringify(full.messages, null, 2).length).toBeLessThanOrEqual(50_000);
  });

  it("all:true on a small set returns full history (old included) untruncated", async () => {
    const { channelId, ctx, addMsg } = setup();
    const now = Date.now();
    addMsg("very old", now - 72 * 3600_000); // outside the default window
    addMsg("recent", now - 1 * 3600_000);
    const full = JSON.parse(await callTool("list_messages", { channelId, all: true }, ctx));
    expect(full.messages.map((m: any) => m.body)).toEqual(["very old", "recent"]);
    expect(full.truncated).toBe(false);
  });

  it("stringified 'true' for all is honored (agent HTTP/MCP boundary tolerance)", async () => {
    const { channelId, ctx, addMsg } = setup();
    const now = Date.now();
    addMsg("very old", now - 72 * 3600_000);
    const full = JSON.parse(await callTool("list_messages", { channelId, all: "true" }, ctx));
    expect(full.mode).toBe("full-history(bounded)");
    expect(full.messages.map((m: any) => m.body)).toContain("very old");
  });
});
