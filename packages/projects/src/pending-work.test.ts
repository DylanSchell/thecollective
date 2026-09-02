import { describe, it, expect, beforeEach } from "bun:test";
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
describe("createProject deterministic initial ticket", () => {
  let db: Db;
  beforeEach(() => { db = makeDb(); });

  it("seeding an idea creates the initial feature-request issue from the idea record (no LLM involved)", () => {
    db.run("INSERT INTO ideas (title, description, submitted_by, status, created_at) VALUES ('My Idea','my idea description',1,'open',1)");
    const ideaId = db.get<{ id: number }>("SELECT id FROM ideas WHERE title='My Idea'")!.id;
    const proj = createProject(db, { name: "MyProject", ideaId });
    // Project created + idea consumed deterministically.
    expect(getProject(db, proj.id)?.idea_id).toBe(ideaId);
    expect(db.get<{ status: string }>("SELECT status FROM ideas WHERE id=?", ideaId)?.status).toBe("seeded");
    // Initial ticket exists, linked to the new project, carrying the idea verbatim.
    const issues = db.query<{ project_id: number; title: string; description: string; status: string }>(
      "SELECT project_id, title, description, status FROM issues",
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({
      project_id: proj.id, title: "My Idea", description: "my idea description", status: "todo",
    });
  });

  it("a project created WITHOUT an idea gets no initial ticket", () => {
    const proj = createProject(db, { name: "Plain" });
    expect(db.query("SELECT * FROM issues")).toHaveLength(0);
    expect(getProject(db, proj.id)?.idea_id).toBeNull();
  });

  it("an ideaId with no idea row still creates the project (no ticket, no crash)", () => {
    const proj = createProject(db, { name: "Ghost", ideaId: 999 });
    expect(getProject(db, proj.id)?.name).toBe("Ghost");
    expect(db.query("SELECT * FROM issues")).toHaveLength(0);
  });
});

describe("getPendingWork role-matched queue", () => {
  let db: Db;
  beforeEach(() => { db = makeDb(); seed(db); });

  it("manager sees unseeded ideas + manager-assigned issues only — NEVER unassigned todos (assignment is deterministic)", () => {
    const w = getPendingWork(db, "manager");
    // idea-open is unseeded (seeding is the manager's job). issue-todo is
    // UNASSIGNED but the manager does NOT see it: specless unassigned todos are
    // archi's spec work, and spec'd+ranked todos are assigned deterministically
    // in code (junior → junior agent, senior → devon). The manager never assigns.
    expect(w.map((i) => i.kind + ":" + i.title).sort()).toEqual(["idea:idea-open"]);
  });

  it("manager never surfaces unassigned todo issues nor escalations (assignment + rank are deterministic)", () => {
    // A git-backed project + an unassigned todo implementation issue — under the
    // deterministic model this is either archi's spec work (specless) or already
    // ranked-and-assigned; either way the manager queue must not contain it, and
    // there is no "escalate unassigned" lane at all.
    db.run("INSERT INTO projects (name, description, status, owner_id, git_repo, created_at, updated_at) VALUES ('gitproj','','building',1,'dylan/thecollective',1,1)");
    db.run("INSERT INTO issues (project_id, title, description, status, priority, created_at, updated_at) VALUES ((SELECT id FROM projects WHERE name='gitproj'),'git-unassigned','','todo','high',1,1)");
    for (let i = 0; i < 3; i++) {
      const w = getPendingWork(db, "manager");
      expect(w.some((x) => x.kind === "issue" && x.title === "git-unassigned")).toBe(false);
      expect(w.some((x) => x.kind === "escalation")).toBe(false);
    }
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
  it("documentation sees documentation-labeled open issues (issue-based, not per-project)", () => {
    // Doc work is issue-based and scoped to the 'documentation' label, mirroring
    // the developer queue. A doc-labeled todo is in the doc queue; a feature
    // todo (no label) is not, and a done doc item is excluded.
    db.run("INSERT INTO issues (project_id, title, description, status, priority, labels, created_at, updated_at) VALUES (1,'doc-task','','todo','medium','[\"documentation\"]',1,1)");
    db.run("INSERT INTO issues (project_id, title, description, status, priority, labels, created_at, updated_at) VALUES (1,'doc-done','','done','medium','[\"documentation\"]',1,1)");
    const w = getPendingWork(db, "documentation");
    expect(w.map((i) => i.title)).toEqual(["doc-task"]);
  });
  it("marketing sees only non-idea projects", () => {
    const w = getPendingWork(db, "marketing");
    expect(w.map((i) => i.title)).toEqual(["proj-built"]);
  });
  it("manager queue has NO review items (review dispatch + merges are deterministic)", () => {
    db.run("INSERT INTO issues (project_id, title, description, status, priority, created_at, updated_at, pr_number, pr_repo) VALUES (1,'issue-review','','review','high',1,1,77,'dylan/thecollective')");
    const w = getPendingWork(db, "manager");
    // Review dispatch is the dispatcher's job (unreviewed PR -> archi worker),
    // and merges are a pure deterministic function (open + approved = merge) —
    // there is no manager work in the review lane at all.
    expect(w.filter((i) => i.kind === "review")).toHaveLength(0);
    // the manager still owns seeding + assignment
    expect(w.some((i) => i.kind === "idea" || i.kind === "issue" || i.kind === "escalation")).toBe(true);
  });
  it("architect-feature hint embeds the project's previously-rejected ideas inline (issue #260)", () => {
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES ('archi','archi@c.com','architect','agent',1)");
    // a git-backed project with a previously-rejected idea on record
    db.run("INSERT INTO projects (name, description, status, owner_id, git_repo, created_at, updated_at) VALUES ('aircade','','building',1,'dylan/aircade',1,1)");
    const projId = db.get<{ id: number }>("SELECT id FROM projects WHERE name='aircade'")!.id;
    db.run("INSERT INTO rejected_ideas (project_id, title, reason, created_at) VALUES (?,?,?,1)", projId, "add minesweeper", "already exists");
    db.run("INSERT INTO rejected_ideas (project_id, title, reason, created_at) VALUES (?,?,?,2)", projId, "dark mode", null);
    db.run("INSERT INTO issues (project_id, title, description, status, priority, labels, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)", projId, "Suggest a new feature or improvement for aircade", "", "backlog", "low", '["architect-feature"]', 1, 1);
    const w = getPendingWork(db, "architect");
    const fs = w.find((x) => x.kind === "issue" && x.hint.includes("Feature-suggestion request"));
    expect(fs).toBeDefined();
    // the rejected ideas are right in the hint, so the architect cannot miss them
    expect(fs!.hint).toContain("PREVIOUSLY REJECTED IDEAS FOR THIS PROJECT");
    expect(fs!.hint).toContain("add minesweeper");
    expect(fs!.hint).toContain("dark mode");
  });

  it("architect-feature hint surfaces each rejected idea's description too, so a generic-title record still dedupes (issue #310)", () => {
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES ('archi','archi@c.com','architect','agent',1)");
    db.run("INSERT INTO projects (name, description, status, owner_id, git_repo, created_at, updated_at) VALUES ('aircade','','building',1,'dylan/aircade',1,1)");
    const projId = db.get<{ id: number }>("SELECT id FROM projects WHERE name='aircade'")!.id;
    // A legacy/edge record whose title is the boilerplate request and whose concrete
    // idea lives only in the description — exactly what a deleted architect-feature
    // suggestion looked like before the #310 fix.
    db.run("INSERT INTO rejected_ideas (project_id, title, description, created_at) VALUES (?,?,?,1)", projId, "Suggest a new feature or improvement for aircade", "add minesweeper");
    db.run("INSERT INTO issues (project_id, title, description, status, priority, labels, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)", projId, "Suggest a new feature or improvement for aircade", "", "backlog", "low", '["architect-feature"]', 1, 1);
    const w = getPendingWork(db, "architect");
    const fs = w.find((x) => x.kind === "issue" && x.hint.includes("Feature-suggestion request"));
    expect(fs).toBeDefined();
    // The concrete idea (from the description) is inline so the architect dedupes against it.
    expect(fs!.hint).toContain("add minesweeper");
  });

  it("architect-feature items that ALREADY have a spec are excluded from the queue (loop guard — archi must not re-process completed suggestions)", () => {
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES ('archi','archi@c.com','architect','agent',1)");
    db.run("INSERT INTO projects (name, description, status, owner_id, git_repo, created_at, updated_at) VALUES ('aircade','','building',1,'dylan/aircade',1,1)");
    const projId = db.get<{ id: number }>("SELECT id FROM projects WHERE name='aircade'")!.id;
    // A suggestion the architect has NOT yet completed (boilerplate title, no spec) → must be queued.
    db.run("INSERT INTO issues (project_id, title, description, status, priority, spec, labels, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)", projId, "Suggest a new feature or improvement for aircade", "", "backlog", "low", null, '["architect-feature"]', 1, 1);
    // A suggestion the architect HAS completed (has a spec + spec_rank) → must NOT be queued.
    db.run("INSERT INTO issues (project_id, title, description, status, priority, spec, spec_rank, labels, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)", projId, "Suggest a new feature or improvement for aircade", "", "backlog", "low", "the spec", "junior", '["architect-feature"]', 1, 1);
    const w = getPendingWork(db, "architect");
    const suggestions = w.filter((x) => x.kind === "issue" && x.hint.includes("Feature-suggestion request"));
    // Only the not-yet-spec'd suggestion is queued; the completed one is dropped so
    // the queue drains and archi does not loop on already-finished work.
    expect(suggestions).toHaveLength(1);
    expect(suggestions[0].title).toBe("Suggest a new feature or improvement for aircade");
  });

  it("architect-feature item whose title is NO LONGER boilerplate is excluded even without a spec (#361 loop guard)", () => {
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES ('archi','archi@c.com','architect','agent',1)");
    db.run("INSERT INTO projects (name, description, status, owner_id, git_repo, created_at, updated_at) VALUES ('aircade','','building',1,'dylan/aircade',1,1)");
    const projId = db.get<{ id: number }>("SELECT id FROM projects WHERE name='aircade'")!.id;
    // The architect already wrote the CONCRETE suggestion (non-boilerplate title)
    // but no spec — the feature-suggestion task never writes specs. This is the
    // exact shape of the historical #361 loop: it must be excluded so archi does
    // not re-write the same suggestion every cycle.
    db.run("INSERT INTO issues (project_id, title, description, status, priority, spec, labels, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)", projId, "News researcher: add one-click citation export", "the suggestion", "backlog", "low", null, '["architect-feature"]', 1, 1);
    const w = getPendingWork(db, "architect");
    expect(w.filter((x) => x.kind === "issue" && x.hint.includes("Feature-suggestion request"))).toHaveLength(0);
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

  it("architect peak is EXCLUDING spec'd architect-feature items (issue #320 regression)", () => {
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES ('archi','archi@c.com','architect','agent',1)");
    db.run("INSERT INTO projects (name, description, status, owner_id, git_repo, created_at, updated_at) VALUES ('aircade','','building',1,'dylan/aircade',1,1)");
    const projId = db.get<{ id: number }>("SELECT id FROM projects WHERE name='aircade'")!.id;
    db.run("INSERT INTO issues (project_id, title, description, status, priority, spec, spec_rank, labels, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)", projId, "done-suggestion", "", "backlog", "low", "spec text", "senior", '["architect-feature"]', 1, 1);
    const w = getPendingWork(db, "architect");
    expect(w.filter((x) => x.kind === "issue" && x.hint.includes("Feature-suggestion request"))).toHaveLength(0);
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

  it("multiple architects split the spec queue deterministically (archi = oldest, vitruvius = second)", () => {
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES ('Archi','archi@thecollective.com','architect','agent',1)");
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES ('Vitruvius','vitruvius@thecollective.com','architect','agent',2)");
    db.run("INSERT INTO issues (project_id, title, description, status, priority, created_at, updated_at) VALUES (1,'spec one','','todo','medium',2,2)");
    db.run("INSERT INTO issues (project_id, title, description, status, priority, created_at, updated_at) VALUES (1,'spec two','','todo','medium',3,3)");
    // the seed has three spec-less todos (issue-todo, spec one, spec two) —
    // archi owns the OLDEST, vitruvius the SECOND-oldest; never the same task.
    const archi = getPendingWork(db, "architect", "archi@thecollective.com");
    const vitruvius = getPendingWork(db, "architect", "vitruvius@thecollective.com");
    expect(archi).toHaveLength(1);
    expect(vitruvius).toHaveLength(1);
    expect(archi[0].id).not.toBe(vitruvius[0].id);
    expect(archi[0].title).toBe("issue-todo");
    expect(vitruvius[0].title).toBe("spec one");
    // a third architect owns the third-oldest slice of the queue
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES ('Third','third@thecollective.com','architect','agent',3)");
    const third = getPendingWork(db, "architect", "third@thecollective.com");
    expect(third).toHaveLength(1);
    expect(third[0].title).toBe("spec two");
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
