import { describe, it, expect } from "vitest";
import { openDb, SCHEMA_SQL, type Db } from "@collective/core";
import { createIssue, getIssue, listIssues, updateIssue, listBoard, reorderIssues, routeMergedIssue, canEditStatus, developerForRank, enforceRankAssignment } from "./index.js";

function seed(): Db {
  const db = openDb(":memory:");
  for (const sql of SCHEMA_SQL) db.run(sql);
  return db;
}

describe("issues", () => {
  it("developerForRank picks the least-loaded agent of the rank (multiple juniors/seniors spread the queue)", () => {
    const db = seed();
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES ('JuniorBot','juniorbot@thecollective.com','junior','agent',1)");
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES ('Pebble','pebble@thecollective.com','junior','agent',2)");
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES ('Devon','devon@thecollective.com','developer','agent',3)");
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES ('Rex','rex@thecollective.com','developer','agent',4)");
    const jb = db.get<{ id: number }>("SELECT id FROM users WHERE email='juniorbot@thecollective.com'")!.id;
    const pb = db.get<{ id: number }>("SELECT id FROM users WHERE email='pebble@thecollective.com'")!.id;
    const dv = db.get<{ id: number }>("SELECT id FROM users WHERE email='devon@thecollective.com'")!.id;
    const rx = db.get<{ id: number }>("SELECT id FROM users WHERE email='rex@thecollective.com'")!.id;
    // nobody loaded: lowest id wins the tie
    expect(developerForRank(db, "junior")).toBe(jb);
    expect(developerForRank(db, "senior")).toBe(dv);
    // juniorbot picks up an item -> pebble (0 open) becomes the least-loaded junior
    createIssue(db, { title: "junior task A", assigneeId: jb });
    expect(developerForRank(db, "junior")).toBe(pb);
    // devon loaded -> rex wins the senior slot; both loaded again -> lowest id
    createIssue(db, { title: "senior task A", assigneeId: dv });
    expect(developerForRank(db, "senior")).toBe(rx);
    createIssue(db, { title: "junior task B", assigneeId: pb });
    createIssue(db, { title: "senior task B", assigneeId: rx });
    expect(developerForRank(db, "junior")).toBe(jb);
    expect(developerForRank(db, "senior")).toBe(dv);
  });

  it("enforceRankAssignment routes a ranked todo to the least-loaded agent of its rank", () => {
    const db = seed();
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES ('JuniorBot','juniorbot@thecollective.com','junior','agent',1)");
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES ('Pebble','pebble@thecollective.com','junior','agent',2)");
    const jb = db.get<{ id: number }>("SELECT id FROM users WHERE email='juniorbot@thecollective.com'")!.id;
    const pb = db.get<{ id: number }>("SELECT id FROM users WHERE email='pebble@thecollective.com'")!.id;
    const i = createIssue(db, { title: "ranked" });
    updateIssue(db, i.id, { spec: "do it", specRank: "junior" });
    expect(getIssue(db, i.id)?.assignee_id).toBe(jb); // tie -> lowest id
    createIssue(db, { title: "loads jb", assigneeId: jb });
    const i2 = createIssue(db, { title: "ranked 2" });
    updateIssue(db, i2.id, { spec: "do it too", specRank: "junior" });
    expect(getIssue(db, i2.id)?.assignee_id).toBe(pb); // pebble is now least-loaded
  });

  it("create/read round-trips labels and due date", () => {
    const db = seed();
    const i = createIssue(db, {
      title: "Ship dashboard",
      priority: "high",
      labels: ["ui", "p1"],
      dueDate: 1_800_000_000_000,
      assigneeId: 3,
    });
    expect(i.labels).toEqual(["ui", "p1"]);
    expect(i.due_date).toBe(1_800_000_000_000);
    expect(i.status).toBe("todo");
    const got = getIssue(db, i.id);
    expect(got?.labels).toEqual(["ui", "p1"]);
    expect(got?.due_date).toBe(1_800_000_000_000);
  });

  it("create defaults to empty labels and null due date", () => {
    const db = seed();
    const i = createIssue(db, { title: "Plain" });
    expect(i.labels).toEqual([]);
    expect(i.due_date).toBeNull();
  });

  it("listIssues filters by priority, assignee, status, and label", () => {
    const db = seed();
    createIssue(db, { title: "A", priority: "high", labels: ["ui"], assigneeId: 3 });
    createIssue(db, { title: "B", priority: "low", labels: ["ops"], assigneeId: 4 });
    createIssue(db, { title: "C", priority: "high", labels: ["ui"], assigneeId: 4 });

    const titles = (opts: Parameters<typeof listIssues>[1]) => listIssues(db, opts).map((i) => i.title).sort();
    expect(titles({ priority: "high" })).toEqual(["A", "C"]);
    expect(titles({ assigneeId: 4 })).toEqual(["B", "C"]);
    expect(titles({ label: "ui" })).toEqual(["A", "C"]);
    expect(titles({ label: "ops" })).toEqual(["B"]);
    expect(titles({ priority: "high", label: "ui", assigneeId: 4 })).toEqual(["C"]);
  });

  it("updateIssue patches only provided fields and can clear due date", () => {
    const db = seed();
    const i = createIssue(db, { title: "X", priority: "medium", labels: ["a"], dueDate: 123 });
    const moved = updateIssue(db, i.id, { status: "in_progress", priority: "urgent" });
    expect(moved?.status).toBe("in_progress");
    expect(moved?.priority).toBe("urgent");
    expect(moved?.labels).toEqual(["a"]); // untouched
    expect(moved?.due_date).toBe(123);     // untouched
    const relabeled = updateIssue(db, i.id, { labels: ["b", "c"] });
    expect(relabeled?.labels).toEqual(["b", "c"]);
    const cleared = updateIssue(db, i.id, { dueDate: null });
    expect(cleared?.due_date).toBeNull();
  });

  it("updateIssue can edit title and description", () => {
    const db = seed();
    const i = createIssue(db, { title: "Old title", description: "use port 8082" });
    const edited = updateIssue(db, i.id, { title: "New title", description: "use port 8084" });
    expect(edited?.title).toBe("New title");
    expect(edited?.description).toBe("use port 8084");
    expect(getIssue(db, i.id)?.description).toBe("use port 8084");
  });

  it("board issues carry claimed_by (the live worker identity) for the avatar indicator", () => {
    const db = seed();
    const issue = createIssue(db, { title: "Claimed work" });
    db.run("UPDATE issues SET claimed_by='devon@thecollective.com' WHERE id=?", issue.id);
    const board = listBoard(db);
    const row = board.columns.flatMap((c) => c.issues).find((i) => i.id === issue.id)!;
    expect(row.claimed_by).toBe("devon@thecollective.com");
    // an unclaimed item is null, not undefined
    const other = createIssue(db, { title: "Unclaimed" });
    const otherRow = listIssues(db).find((i) => i.id === other.id)!;
    expect(otherRow.claimed_by).toBeNull();
  });

  it("board filters propagate to columns", () => {
    const db = seed();
    createIssue(db, { title: "H1", priority: "high" });
    createIssue(db, { title: "H2", priority: "high" });
    createIssue(db, { title: "L1", priority: "low" });
    const board = listBoard(db, undefined, { priority: "high" });
    const titles = board.columns.flatMap((c) => c.issues.map((i) => i.title)).sort();
    expect(titles).toEqual(["H1", "H2"]);
  });

  it("reorderIssues persists lane order; create/status-change land at lane end", () => {
    const db = seed();
    const a = createIssue(db, { title: "A" });
    const b = createIssue(db, { title: "B" });
    const c = createIssue(db, { title: "C" });
    // creation order -> positions 1,2,3
    expect(listIssues(db).map((i) => i.id)).toEqual([a.id, b.id, c.id]);
    // reorder: C, A, B
    reorderIssues(db, "todo", [c.id, a.id, b.id]);
    expect(listIssues(db).map((i) => i.id)).toEqual([c.id, a.id, b.id]);
    // moving C to another lane lands it at the END of that lane
    const d = createIssue(db, { title: "D" });
    updateIssue(db, c.id, { status: "done" });
    const done = listBoard(db).columns.find((col) => col.status === "done")!.issues;
    expect(done.map((i) => i.id)).toEqual([c.id]);
    // moving it back appends to todo after A,B (and D which is at the end)
    updateIssue(db, c.id, { status: "todo" });
    expect(listIssues(db).map((i) => i.id)).toEqual([a.id, b.id, d.id, c.id]);
  });

  it("reorderIssues ignores ids from other lanes", () => {
    const db = seed();
    const a = createIssue(db, { title: "A" });
    const b = createIssue(db, { title: "B" });
    const moved = createIssue(db, { title: "M" });
    updateIssue(db, moved.id, { status: "review" });
    const n = reorderIssues(db, "todo", [b.id, moved.id, a.id]);
    expect(n).toBe(2); // only the two todo issues touched
    expect(listIssues(db, { status: "todo" }).map((i) => i.id)).toEqual([b.id, a.id]);
  });

  it("routeMergedIssue routes a deployable project's merged issue to deploy owned by devops", () => {
    const db = seed();
    const i = createIssue(db, { title: "Ship" });
    const out = routeMergedIssue(db, i.id, { deployable: true, devopsUserId: 6 });
    expect(out?.status).toBe("deploy");
    expect(out?.assignee_id).toBe(6);
    expect(getIssue(db, i.id)?.status).toBe("deploy");
  });

  it("routeMergedIssue routes a non-deployable project's merged issue straight to done", () => {
    const db = seed();
    const i = createIssue(db, { title: "CLI" });
    const out = routeMergedIssue(db, i.id, { deployable: false, devopsUserId: 6 });
    expect(out?.status).toBe("done");
  });

  it("routeMergedIssue returns undefined for a missing issue", () => {
    const db = seed();
    expect(routeMergedIssue(db, 999, { deployable: true, devopsUserId: 6 })).toBeUndefined();
  });

  it("canEditStatus rejects any hand-written move INTO deploy", () => {
    const db = seed();
    const i = createIssue(db, { title: "X" });
    expect(canEditStatus(db, i.id, "deploy")).toBe(false);
  });

  it("canEditStatus only allows deploy -> done (deterministic shipping-completion)", () => {
    const db = seed();
    const i = createIssue(db, { title: "Y" });
    routeMergedIssue(db, i.id, { deployable: true, devopsUserId: 6 });
    expect(getIssue(db, i.id)?.status).toBe("deploy");
    expect(canEditStatus(db, i.id, "done")).toBe(true); // deploy-runner shipping-completion
    expect(canEditStatus(db, i.id, "todo")).toBe(false);
    expect(canEditStatus(db, i.id, "review")).toBe(false);
    expect(canEditStatus(db, i.id, "in_progress")).toBe(false);
    expect(canEditStatus(db, i.id, "deploy")).toBe(false);
  });

  it("canEditStatus allows ordinary lane moves for non-deploy issues", () => {
    const db = seed();
    const i = createIssue(db, { title: "Z" });
    expect(canEditStatus(db, i.id, "in_progress")).toBe(true);
    expect(canEditStatus(db, i.id, "done")).toBe(true);
  });
});
