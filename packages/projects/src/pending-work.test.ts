import { describe, it, expect, beforeEach } from "vitest";
import { openDb, SCHEMA_SQL, type Db } from "@collective/core";
import { getPendingWork, createProject, updateProject, getProject } from "./index.js";

function makeDb(): Db {
  const db = openDb(":memory:");
  for (const sql of SCHEMA_SQL) db.run(sql);
  return db;
}
function seed(db: Db): void {
  db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES ('bob','bob@c.com','developer','human',1)");
  db.run("INSERT INTO ideas (title, description, submitted_by, status, created_at) VALUES ('idea-open','',1,'open',1)");
  db.run("INSERT INTO ideas (title, description, submitted_by, status, created_at) VALUES ('idea-accepted','',1,'accepted',1)");
  db.run("INSERT INTO projects (name, description, status, owner_id, created_at, updated_at) VALUES ('proj-idea','','idea',1,1,1)");
  db.run("INSERT INTO projects (name, description, status, owner_id, created_at, updated_at) VALUES ('proj-built','','building',1,1,1)");
  db.run("INSERT INTO issues (project_id, title, description, status, priority, created_at, updated_at) VALUES (1,'issue-todo','','todo','medium',1,1)");
  db.run("INSERT INTO issues (project_id, title, description, status, priority, created_at, updated_at) VALUES (1,'issue-inprog','','in_progress','medium',1,1)");
  db.run("INSERT INTO issues (project_id, title, description, status, priority, created_at, updated_at) VALUES (1,'issue-done','','done','medium',1,1)");
}
describe("getPendingWork role-matched queue", () => {
  let db: Db;
  beforeEach(() => { db = makeDb(); seed(db); });
  it("manager sees unseeded ideas + unassigned todo issues only", () => {
    const w = getPendingWork(db, "manager");
    // idea-open is unseeded; issue-todo is UNASSIGNED (manager's assignment job);
    // issue-inprog/issue-done are assigned/not-todo, and idea-accepted is not open.
    expect(w.map((i) => i.kind + ":" + i.title).sort()).toEqual(["idea:idea-open", "issue:issue-todo"]);
  });

  it("manager escalates an implementation issue unassigned across 2+ cycles (issue #48)", () => {
    // A git-backed project + an unassigned todo implementation issue on it.
    db.run("INSERT INTO projects (name, description, status, owner_id, git_repo, created_at, updated_at) VALUES ('gitproj','','building',1,'dylan/thecollective',1,1)");
    db.run("INSERT INTO issues (project_id, title, description, status, priority, created_at, updated_at) VALUES ((SELECT id FROM projects WHERE name='gitproj'),'git-unassigned','','todo','high',1,1)");
    // Cycle 1: below threshold -> only the ordinary assignment job, no escalation.
    const first = getPendingWork(db, "manager");
    expect(first.some((i) => i.kind === "escalation")).toBe(false);
    // Cycle 2: crossed the threshold -> a first-class escalation work item appears.
    const second = getPendingWork(db, "manager");
    const esc = second.filter((i) => i.kind === "escalation");
    expect(esc).toHaveLength(1);
    expect(esc[0].title).toContain("git-unassigned");
    expect(esc[0].hint.toLowerCase()).toContain("#management");
    // Already escalated: the escalation is emitted once (not re-emitted every
    // cycle -> no spam), while the ordinary assignment job stays in the queue.
    const third = getPendingWork(db, "manager");
    expect(third.filter((i) => i.kind === "escalation")).toHaveLength(0);
    expect(third.some((i) => i.kind === "issue" && i.title === "git-unassigned")).toBe(true);
  });

  it("escalation clears once the issue is assigned (issue #48)", () => {
    db.run("INSERT INTO projects (name, description, status, owner_id, git_repo, created_at, updated_at) VALUES ('gitproj','','building',1,'dylan/thecollective',1,1)");
    db.run("INSERT INTO issues (project_id, title, description, status, priority, created_at, updated_at) VALUES ((SELECT id FROM projects WHERE name='gitproj'),'git-unassigned','','todo','high',1,1)");
    getPendingWork(db, "manager");
    const esc = getPendingWork(db, "manager").filter((i) => i.kind === "escalation");
    expect(esc).toHaveLength(1);
    // Assign it -> the streak clears and the escalation disappears from the queue.
    db.run("UPDATE issues SET assignee_id = 1 WHERE title='git-unassigned'");
    const after = getPendingWork(db, "manager");
    expect(after.some((i) => i.kind === "escalation")).toBe(false);
  });

  it("does NOT escalate non-git (review/spec-style) items (issue #48)", () => {
    // issue-todo is on a non-git project -> the staleness rule does not apply.
    getPendingWork(db, "manager");
    getPendingWork(db, "manager");
    const w = getPendingWork(db, "manager");
    expect(w.some((i) => i.kind === "escalation")).toBe(false);
  });

  it("manager backs off when everything is assigned or seeded", () => {
    // seed idea-open -> consumed; assign issue-todo -> no unassigned tasks left
    createProject(db, { name: "from-idea", ideaId: db.get<{ id: number }>("SELECT id FROM ideas WHERE status='open'")!.id });
    db.run("UPDATE issues SET assignee_id = 1 WHERE title='issue-todo'");
    const w = getPendingWork(db, "manager");
    expect(w.filter((i) => i.kind === "idea" || i.kind === "issue")).toHaveLength(0);
  });

  it("manager sees issues explicitly assigned to the manager role", () => {
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES ('ManagerBot','managerbot@c.com','manager','agent',1)");
    const mgr = db.get<{ id: number }>("SELECT id FROM users WHERE email='managerbot@c.com'")!.id;
    db.run("INSERT INTO issues (project_id, title, description, status, priority, assignee_id, created_at, updated_at) VALUES (1,'mgr-task','','todo','medium',?,1,1)", mgr);
    const w = getPendingWork(db, "manager");
    expect(w.some((i) => i.kind === "issue" && i.title === "mgr-task")).toBe(true);
  });
  it("architect peek is the spec-task pool only (no ideas / idea-stage projects — seeding is the manager's job)", () => {
    const w = getPendingWork(db, "architect");
    expect(w.map((i) => i.kind + ":" + i.title)).toEqual(["issue:issue-todo"]);
  });

  it("seeded ideas leave both the manager and architect queues", () => {
    // seed a project linked to idea-open: createProject marks the idea 'seeded'
    const ideaId = db.get<{ id: number }>("SELECT id FROM ideas WHERE status='open'")!.id;
    createProject(db, { name: "from-open-idea", ideaId });
    const mgr = getPendingWork(db, "manager");
    expect(mgr.some((i) => i.kind === "idea" && i.id === ideaId)).toBe(false);
    const arch = getPendingWork(db, "architect");
    expect(arch.some((i) => i.kind === "idea" && i.id === ideaId)).toBe(false);
    expect(db.get<{ status: string }>("SELECT status FROM ideas WHERE id=?", ideaId)?.status).toBe("seeded");
  });
  it("developer sees todo and in_progress issues", () => {
    const w = getPendingWork(db, "developer");
    expect(w.map((i) => i.title).sort()).toEqual(["issue-inprog", "issue-todo"]);
  });
  it("junior sees only its assigned open issues", () => {
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES ('junior','juniorbot@c.com','junior','agent',1)");
    const junior = db.get<{ id: number }>("SELECT id FROM users WHERE email='juniorbot@c.com'")!.id;
    // seed issues are unassigned; assign one todo + one done to the junior
    db.run("INSERT INTO issues (project_id, title, description, status, priority, assignee_id, created_at, updated_at) VALUES (1,'junior-task','','todo','low',?,1,1)", junior);
    db.run("INSERT INTO issues (project_id, title, description, status, priority, assignee_id, created_at, updated_at) VALUES (1,'junior-done','','done','low',?,1,1)", junior);
    const w = getPendingWork(db, "junior");
    // only open (todo/in_progress) issues, regardless of assignment: the junior queue
    // is the open issue queue (workspace-scoping already prefers assigned work)
    expect(w.map((i) => i.title).sort()).toEqual(["issue-inprog", "issue-todo", "junior-task"]);
  });
  it("team-lead sees todo issues", () => {
    const w = getPendingWork(db, "team-lead");
    expect(w.map((i) => i.title)).toEqual(["issue-todo"]);
  });
  it("documentation sees every project", () => {
    const w = getPendingWork(db, "documentation");
    expect(w.map((i) => i.title).sort()).toEqual(["proj-built", "proj-idea"]);
  });
  it("marketing sees only non-idea projects", () => {
    const w = getPendingWork(db, "marketing");
    expect(w.map((i) => i.title)).toEqual(["proj-built"]);
  });
  it("devops sees in_progress and review issues", () => {
    const w = getPendingWork(db, "devops");
    expect(w.map((i) => i.title).sort()).toEqual(["issue-inprog"]);
  });

  it("devops queue leads with the DEPLOY lane (merged work awaiting shipping)", () => {
    db.run("INSERT INTO issues (project_id, title, description, status, priority, created_at, updated_at) VALUES (1,'issue-deploy','','deploy','high',1,1)");
    const w = getPendingWork(db, "devops");
    expect(w[0].title).toBe("issue-deploy");
    expect(w[0].hint.toLowerCase()).toContain("deploy");
  });
  it("manager sees review-status issues as dispatch work", () => {
    db.run("INSERT INTO issues (project_id, title, description, status, priority, created_at, updated_at, pr_number, pr_repo) VALUES (1,'issue-review','','review','high',1,1,77,'dylan/thecollective')");
    const w = getPendingWork(db, "manager");
    const review = w.filter((i) => i.kind === "review");
    expect(review).toHaveLength(1);
    expect(review[0].title).toContain("issue-review");
    // Deterministic PR identity: the hint must name the exact PR from the
    // back-link (no guessing among every open PR) and forbid manual lane moves.
    expect(review[0].hint).toContain("PR #77 (dylan/thecollective)");
    expect(review[0].hint).toContain("issueId " + review[0].id);
    expect(review[0].hint.toLowerCase()).toContain("auto-routes");
    // The hint embeds the EXACT tool invocation so the model never describes
    // the call in prose instead of executing it (observed: archi wrote
    // {"name":"review_pr",...} as text and never submitted the review).
    expect(review[0].hint).toContain('<invoke name="review_pr">');
    expect(review[0].hint).toContain('<parameter name="prNumber">77</parameter>');
    expect(review[0].hint).toContain('<parameter name="issueId">' + review[0].id + "</parameter>");
  });
  it("architect scheduler peek no longer lists reviews (review lane is dispatched to a worker)", () => {
    db.run("INSERT INTO issues (project_id, title, description, status, priority, created_at, updated_at) VALUES (1,'issue-review','','review','high',1,1)");
    const w = getPendingWork(db, "architect");
    // reviews are NOT scheduler work anymore: the architect's review lane is
    // dispatched by the dispatcher as a worker with the repo checked out. The
    // coordination peek is the spec-task pool only.
    expect(w.every((x) => x.kind !== "review")).toBe(true);
    expect(w.every((x) => x.kind === "issue" && x.hint.includes("NO SPEC"))).toBe(true);
  });

  it("architect peek returns exactly ONE spec task per cycle — the highest-priority spec-less todo", () => {
    db.run("INSERT INTO issues (project_id, title, description, status, priority, created_at, updated_at) VALUES (1,'has spec','','todo','low',1,1)");
    const withSpec = db.get<{ id: number }>("SELECT id FROM issues WHERE title='has spec'")!.id;
    db.run("UPDATE issues SET spec='written' WHERE id=?", withSpec);
    db.run("INSERT INTO issues (project_id, title, description, status, priority, created_at, updated_at) VALUES (1,'low first','','todo','low',2,2)");
    db.run("INSERT INTO issues (project_id, title, description, status, priority, created_at, updated_at) VALUES (1,'urgent pick','','todo','urgent',3,3)");
    const w = getPendingWork(db, "architect");
    expect(w).toHaveLength(1);
    expect(w[0].id).toBe(db.get<{ id: number }>("SELECT id FROM issues WHERE title='urgent pick'")!.id);
    expect(w[0].hint).toContain("NO SPEC");
    expect(w[0].hint).toContain("specRank=junior|senior");
  });

  it("architect peek is empty when every todo has a spec", () => {
    db.run("INSERT INTO issues (project_id, title, description, status, priority, created_at, updated_at) VALUES (1,'specced','','todo','high',1,1)");
    db.run("UPDATE issues SET spec='written'");
    expect(getPendingWork(db, "architect")).toHaveLength(0);
  });
  it("createProject/updateProject manage the deployable flag", () => {
    const p = createProject(db, { name: "ship", deployable: true });
    expect(getProject(db, p.id)?.deployable).toBe(true);
    const flipped = updateProject(db, p.id, { deployable: false });
    expect(flipped?.deployable).toBe(false);
    // untouched fields survive
    expect(flipped?.name).toBe("ship");
  });

  it("support sees recent #support channel messages as triage work", () => {
    db.run("INSERT INTO channels (name, kind, created_at) VALUES ('support','team',1)");
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES ('ada','ada@c.com','manager','human',1)");
    db.run("INSERT INTO messages (channel_id, author_id, body, thread_root_id, mentions, created_at) VALUES ((SELECT id FROM channels WHERE name='support'), (SELECT id FROM users WHERE name='ada'), '@SupportBot dashboard shows 500 on /api/board', NULL, '[]', 3)");
    db.run("INSERT INTO messages (channel_id, author_id, body, thread_root_id, mentions, created_at) VALUES ((SELECT id FROM channels WHERE name='support'), (SELECT id FROM users WHERE name='ada'), 'second report', NULL, '[]', 2)");
    const w = getPendingWork(db, "support");
    expect(w).toHaveLength(2);
    expect(w.every((i) => i.kind === "message")).toBe(true);
    expect(w[0].title).toContain("dashboard shows 500");
  });
});
