import { describe, it, expect } from "bun:test";
import { openDb, SCHEMA_SQL, type Db } from "@collective/core";
import { createIssue, getIssue, listIssues, updateIssue, listBoard, reorderIssues, routeMergedIssue, canEditStatus, developerForRank, documentationForRank, enforceRankAssignment, enforceSeniorFallback, isSeniorFallbackHold, assignIssue, deleteIssue, restoreIssue, listDeleted, restoreDeleted } from "./index.js";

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

  it("documentationForRank returns the doc agent for both ranks (DocBot is senior and the only doc persona)", () => {
    const db = seed();
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES ('DocBot','docbot@thecollective.com','documentation','agent',1)");
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES ('Devon','devon@thecollective.com','developer','agent',2)");
    const doc = db.get<{ id: number }>("SELECT id FROM users WHERE email='docbot@thecollective.com'")!.id;
    // DocBot is the only documentation agent; both junior and senior doc work route to it.
    expect(documentationForRank(db, "junior")).toBe(doc);
    expect(documentationForRank(db, "senior")).toBe(doc);
  });

  it("enforceRankAssignment routes a documentation-labeled ranked todo to DocBot (senior takes junior+senior), not a developer", () => {
    const db = seed();
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES ('DocBot','docbot@thecollective.com','documentation','agent',1)");
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES ('Devon','devon@thecollective.com','developer','agent',2)");
    const doc = db.get<{ id: number }>("SELECT id FROM users WHERE email='docbot@thecollective.com'")!.id;
    const dv = db.get<{ id: number }>("SELECT id FROM users WHERE email='devon@thecollective.com'")!.id;
    // Junior doc work -> DocBot (senior doc agent), not the junior/developer role.
    const d1 = createIssue(db, { title: "doc junior", labels: ["documentation"] });
    const r1 = updateIssue(db, d1.id, { spec: "j", specRank: "junior" });
    expect(r1?.assignee_id).toBe(doc);
    // Senior doc work -> DocBot too.
    const d2 = createIssue(db, { title: "doc senior", labels: ["documentation"] });
    const r2 = updateIssue(db, d2.id, { spec: "s", specRank: "senior" });
    expect(r2?.assignee_id).toBe(doc);
    // A NON-doc (feature) junior issue still routes to the junior/developer path —
    // devon is a senior here, so a senior feature issue goes to the developer role.
    const f1 = createIssue(db, { title: "feature senior", labels: ["ui"] });
    const r3 = updateIssue(db, f1.id, { spec: "f", specRank: "senior" });
    expect(r3?.assignee_id).toBe(dv);
  });

  it("senior fallback: an idle senior picks up the oldest eligible junior todo", () => {
    const db = seed();
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES ('JuniorBot','juniorbot@thecollective.com','junior','agent',1)");
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES ('Devon','devon@thecollective.com','developer','agent',2)");
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES ('Rex','rex@thecollective.com','developer','agent',3)");
    const dv = db.get<{ id: number }>("SELECT id FROM users WHERE email='devon@thecollective.com'")!.id;
    const rx = db.get<{ id: number }>("SELECT id FROM users WHERE email='rex@thecollective.com'")!.id;
    const proj = db.run("INSERT INTO projects (name, git_repo, created_at, updated_at) VALUES ('p', 'o/r', 1, 1)").lastInsertRowid as number;
    const j1 = createIssue(db, { title: "junior A", projectId: proj });
    const j2 = createIssue(db, { title: "junior B", projectId: proj });
    updateIssue(db, j1.id, { spec: "a", specRank: "junior" });
    updateIssue(db, j2.id, { spec: "b", specRank: "junior" });
    // both seniors idle: devon (lowest id) gets the oldest item, rex the next
    expect(enforceSeniorFallback(db)).toBe(2);
    expect(getIssue(db, j1.id)?.assignee_id).toBe(dv);
    expect(getIssue(db, j2.id)?.assignee_id).toBe(rx);
  });

  it("senior fallback: busy seniors / seniors with open work are not offered; spec-less or repo-less items are skipped", () => {
    const db = seed();
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES ('JuniorBot','juniorbot@thecollective.com','junior','agent',1)");
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES ('Devon','devon@thecollective.com','developer','agent',2)");
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES ('Rex','rex@thecollective.com','developer','agent',3)");
    const dv = db.get<{ id: number }>("SELECT id FROM users WHERE email='devon@thecollective.com'")!.id;
    const rx = db.get<{ id: number }>("SELECT id FROM users WHERE email='rex@thecollective.com'")!.id;
    const proj = db.run("INSERT INTO projects (name, git_repo, created_at, updated_at) VALUES ('p', 'o/r', 1, 1)").lastInsertRowid as number;
    const specLess = createIssue(db, { title: "no spec", projectId: proj });
    updateIssue(db, specLess.id, { specRank: "junior" }); // rank enforcement assigns it to JuniorBot
    const repoLess = createIssue(db, { title: "no repo" });
    updateIssue(db, repoLess.id, { spec: "x", specRank: "junior" });
    // devon is busy (live session) and rex already owns a senior item
    createIssue(db, { title: "senior task", assigneeId: rx });
    expect(enforceSeniorFallback(db, new Set(["devon@thecollective.com"]))).toBe(0);
    // the fallback never touched them: still on JuniorBot (rank enforcement), NOT a senior
    expect(getIssue(db, specLess.id)?.assignee_id).not.toBe(dv);
    expect(getIssue(db, specLess.id)?.assignee_id).not.toBe(rx);
    expect(getIssue(db, repoLess.id)?.assignee_id).not.toBe(dv);
    expect(getIssue(db, repoLess.id)?.assignee_id).not.toBe(rx);
    // now rex finishes its own work and devon is no longer busy: both idle —
    // devon (lowest id) gets the eligible junior item
    db.run("UPDATE issues SET status='done' WHERE title='senior task'");
    const j = createIssue(db, { title: "junior C", projectId: proj });
    updateIssue(db, j.id, { spec: "c", specRank: "junior" });
    expect(enforceSeniorFallback(db)).toBe(1);
    expect(getIssue(db, j.id)?.assignee_id).toBe(dv);
    // serial per senior: devon now holds one (no longer zero-loaded) — rex takes the next
    const j2 = createIssue(db, { title: "junior D", projectId: proj });
    updateIssue(db, j2.id, { spec: "d", specRank: "junior" });
    expect(enforceSeniorFallback(db)).toBe(1);
    expect(getIssue(db, j2.id)?.assignee_id).toBe(rx);
    // both seniors hold one each now — nothing more to offer
    const j3 = createIssue(db, { title: "junior E", projectId: proj });
    updateIssue(db, j3.id, { spec: "e", specRank: "junior" });
    expect(enforceSeniorFallback(db)).toBe(0);
    expect(getIssue(db, j3.id)?.assignee_id).not.toBe(dv);
    expect(getIssue(db, j3.id)?.assignee_id).not.toBe(rx);
  });

  it("fallback hold: isSeniorFallbackHold flags a junior item held by an idle senior; pure enforcement still routes by rank; the hold expires when the senior gains work", () => {
    const db = seed();
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES ('JuniorBot','juniorbot@thecollective.com','junior','agent',1)");
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES ('Devon','devon@thecollective.com','developer','agent',2)");
    const dv = db.get<{ id: number }>("SELECT id FROM users WHERE email='devon@thecollective.com'")!.id;
    const jb = db.get<{ id: number }>("SELECT id FROM users WHERE email='juniorbot@thecollective.com'")!.id;
    const j = createIssue(db, { title: "junior A" });
    updateIssue(db, j.id, { spec: "a", specRank: "junior" });
    // devon holds it as a fallback (idle): the sweep must skip it via the hold check
    assignIssue(db, j.id, dv);
    expect(isSeniorFallbackHold(db, j.id)).toBe(true);
    // the pure function still routes by rank (a spec write re-classifies immediately)
    expect(enforceRankAssignment(db, j.id)).toBe(jb);
    assignIssue(db, j.id, dv);
    // devon gains its own (senior) work -> the hold expires
    createIssue(db, { title: "senior task", assigneeId: dv });
    expect(isSeniorFallbackHold(db, j.id)).toBe(false);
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

  it("listBoard excludes the done column with includeDone:false and includes it with includeDone:true", () => {
    const db = seed();
    const open = createIssue(db, { title: "Open" });
    const done = createIssue(db, { title: "Shipped" });
    updateIssue(db, done.id, { status: "done" });
    // includeDone: false -> done column absent entirely, non-done columns intact
    const board = listBoard(db, undefined, { includeDone: false });
    expect(board.columns.map((c) => c.status)).not.toContain("done");
    expect(board.columns.flatMap((c) => c.issues.map((i) => i.id))).toContain(open.id);
    expect(board.columns.flatMap((c) => c.issues.map((i) => i.id))).not.toContain(done.id);
    // includeDone: true -> full board including done
    const full = listBoard(db, undefined, { includeDone: true });
    expect(full.columns.map((c) => c.status)).toContain("done");
    expect(full.columns.find((c) => c.status === "done")!.issues.map((i) => i.id)).toEqual([done.id]);
  });

  it("listBoard caps the done column to the 10 most recently completed items (issue #157)", () => {
    const db = seed();
    // Create 15 done issues (ids ascending with completion order).
    const ids: number[] = [];
    for (let n = 1; n <= 15; n++) {
      const i = createIssue(db, { title: "done " + n });
      updateIssue(db, i.id, { status: "done" });
      ids.push(i.id);
    }
    const doneCol = listBoard(db, undefined, { includeDone: true }).columns.find((c) => c.status === "done")!;
    // Newest-first, capped at 10: the 15th..6th completed items (highest ids).
    expect(doneCol.issues.length).toBe(10);
    expect(doneCol.issues.map((i) => i.id)).toEqual(ids.slice(-10).reverse());
    // The full history is still queryable in the DB — only the board display is capped.
    expect(listIssues(db, { status: "done" }).length).toBe(15);
  });

  it("listBoard keeps the done column uncapped when there are 10 or fewer done items", () => {
    const db = seed();
    for (let n = 1; n <= 5; n++) {
      const i = createIssue(db, { title: "done " + n });
      updateIssue(db, i.id, { status: "done" });
    }
    const doneCol = listBoard(db, undefined, { includeDone: true }).columns.find((c) => c.status === "done")!;
    expect(doneCol.issues.length).toBe(5);
  });

  // Issue #171: the architect-feature button creates items directly in a new
  // backlog lane; only the human operator (sessionless web request) may move a
  // backlog item to todo ("set it in motion").
  it("backlog lane: createIssue(status:'backlog') lands in the backlog column", () => {
    const db = seed();
    const i = createIssue(db, { title: "architect feature", status: "backlog", labels: ["architect-feature"] });
    expect(getIssue(db, i.id)?.status).toBe("backlog");
    const board = listBoard(db, undefined, { includeDone: true });
    const statuses = board.columns.map((c) => c.status);
    expect(statuses[0]).toBe("backlog"); // backlog is the leftmost lane
    const backlogCol = board.columns.find((c) => c.status === "backlog")!;
    expect(backlogCol.issues.map((x) => x.id)).toEqual([i.id]);
  });

  it("backlog lane: only the human operator (no actorRole) can move a backlog item to todo", () => {
    const db = seed();
    const i = createIssue(db, { title: "suggestion", status: "backlog" });
    // Agents (a role is passed) can NEVER move a backlog item — not even to todo.
    expect(canEditStatus(db, i.id, "todo", { actorRole: "architect" })).toBe(false);
    expect(canEditStatus(db, i.id, "todo", { actorRole: "developer" })).toBe(false);
    expect(canEditStatus(db, i.id, "in_progress", { actorRole: "architect" })).toBe(false);
    // The human operator (sessionless web request — no actorRole) may move it to todo.
    expect(canEditStatus(db, i.id, "todo", {})).toBe(true);
    expect(canEditStatus(db, i.id, "in_progress", {})).toBe(false); // only todo, not straight into the pipeline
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
    const done = listBoard(db, undefined, { includeDone: true }).columns.find((col) => col.status === "done")!.issues;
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

  it("routeMergedIssue routes a deployable project's merged issue to deploy (owned by the deterministic deploy-runner; assignee kept for attribution)", () => {
    const db = seed();
    const i = createIssue(db, { title: "Ship" });
    const out = routeMergedIssue(db, i.id, { deployable: true });
    expect(out?.status).toBe("deploy");
    expect(out?.assignee_id).toBeNull(); // no assignee set — the runner owns the lane
    expect(getIssue(db, i.id)?.status).toBe("deploy");
  });

  it("routeMergedIssue routes a non-deployable project's merged issue straight to done", () => {
    const db = seed();
    const i = createIssue(db, { title: "CLI" });
    const out = routeMergedIssue(db, i.id, { deployable: false });
    expect(out?.status).toBe("done");
  });

  it("routeMergedIssue returns undefined for a missing issue", () => {
    const db = seed();
    expect(routeMergedIssue(db, 999, { deployable: true })).toBeUndefined();
  });

  it("canEditStatus rejects any hand-written move INTO deploy", () => {
    const db = seed();
    const i = createIssue(db, { title: "X" });
    expect(canEditStatus(db, i.id, "deploy")).toBe(false);
  });

  it("canEditStatus only allows deploy -> done (deterministic shipping-completion)", () => {
    const db = seed();
    const i = createIssue(db, { title: "Y" });
    routeMergedIssue(db, i.id, { deployable: true });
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

  it("deleteIssue soft-deletes an unguarded issue from any lane and cleans up derived rows", () => {
    const db = seed();
    db.run("INSERT INTO unassigned_tracker (issue_id, cycles, first_seen_at, last_seen_at) VALUES (?,?,?,?)", 999, 1, 1, 1);
    const i = createIssue(db, { title: "duplicate", priority: "medium" });
    const res = deleteIssue(db, i.id);
    expect(res).toEqual({ ok: true, id: i.id, title: "duplicate" });
    expect(getIssue(db, i.id)).toBeUndefined(); // hidden from reads
    const row = db.get<{ deleted_at: number | null }>("SELECT deleted_at FROM issues WHERE id = ?", i.id);
    expect(row?.deleted_at).not.toBeNull(); // soft delete keeps the row
    expect(listIssues(db, {})).not.toContainEqual(expect.objectContaining({ id: i.id }));
  });

  it("deleteIssue refuses an issue with an open PR, an active claim, or a non-done release; force bypasses", () => {
    const db = seed();
    // AC2 — open PR (pr_number set, issue not merged).
    const pr = createIssue(db, { title: "open pr" });
    db.run("UPDATE issues SET pr_number = 42, pr_repo = 'dylan/thecollective' WHERE id = ?", pr.id);
    expect(deleteIssue(db, pr.id)).toEqual({ ok: false, code: "open_pr", prNumber: 42 });
    // AC2 — actively claimed in_progress work.
    const claim = createIssue(db, { title: "claimed" });
    db.run("UPDATE issues SET status='in_progress', claimed_by='devon@thecollective.com' WHERE id = ?", claim.id);
    expect(deleteIssue(db, claim.id)).toEqual({ ok: false, code: "in_progress", claimedBy: "devon@thecollective.com" });
    // AC3 — tied to a not-yet-done release.
    const rel = createIssue(db, { title: "in release" });
    db.run("INSERT INTO releases (project_id, name, description, status, created_at) VALUES (NULL, 'r', '', 'draft', ?)", Date.now());
    const relId = db.get<{ id: number }>("SELECT id FROM releases ORDER BY id DESC LIMIT 1")!.id;
    db.run("UPDATE issues SET release_id = ? WHERE id = ?", relId, rel.id);
    expect(deleteIssue(db, rel.id)).toEqual({ ok: false, code: "in_release", releaseId: relId, releaseStatus: "draft" });
    // A merged (done) issue with a pr_number is NOT treated as having an open PR.
    const merged = createIssue(db, { title: "merged" });
    db.run("UPDATE issues SET status='done', pr_number=7 WHERE id = ?", merged.id);
    expect(deleteIssue(db, merged.id)).toEqual({ ok: true, id: merged.id, title: "merged" });
    // force bypasses the guards for authorized operator cleanup.
    const forced = deleteIssue(db, pr.id, { force: true });
    expect(forced).toEqual({ ok: true, id: pr.id, title: "open pr" });
    expect(getIssue(db, pr.id)).toBeUndefined();
  });

  it("deleteIssue returns not_found for a missing or already-deleted issue", () => {
    const db = seed();
    expect(deleteIssue(db, 999)).toEqual({ ok: false, code: "not_found" });
    const i = createIssue(db, { title: "dup" });
    deleteIssue(db, i.id);
    expect(deleteIssue(db, i.id)).toEqual({ ok: false, code: "not_found" }); // already deleted
  });

  it("restoreIssue brings a soft-deleted issue back onto the board", () => {
    const db = seed();
    const i = createIssue(db, { title: "oops" });
    deleteIssue(db, i.id);
    expect(getIssue(db, i.id)).toBeUndefined();
    const restored = restoreIssue(db, i.id);
    expect(restored?.id).toBe(i.id);
    expect(getIssue(db, i.id)?.title).toBe("oops");
  });

  // Issue #338 — Deleted view: list soft-deleted issues (newest first, per-project)
  // and restore them to their prior lane, without resurrecting release/PR refs.
  it("listDeleted returns soft-deleted issues newest-first, scoped per project", () => {
    const db = seed();
    const p1 = db.run("INSERT INTO projects (name, created_at, updated_at) VALUES ('p1', 1, 1)").lastInsertRowid as number;
    const p2 = db.run("INSERT INTO projects (name, created_at, updated_at) VALUES ('p2', 1, 1)").lastInsertRowid as number;
    const a = createIssue(db, { title: "a", projectId: p1 });
    const b = createIssue(db, { title: "b", projectId: p1 });
    const c = createIssue(db, { title: "c", projectId: p2 });
    // b deleted after a -> newest first across the project.
    deleteIssue(db, a.id, { deletedBy: "op@thecollective.com" });
    deleteIssue(db, b.id, { deletedBy: "op@thecollective.com" });
    deleteIssue(db, c.id);
    const all = listDeleted(db);
    expect(all.map((d) => d.id)).toEqual([c.id, b.id, a.id]); // newest first
    // Per-project scoping.
    const p1Deleted = listDeleted(db, { projectId: p1 });
    expect(p1Deleted.map((d) => d.id)).toEqual([b.id, a.id]);
    expect(p1Deleted.every((d) => d.project_id === p1)).toBe(true);
    // deleted_by attribution + prior lane (stored status, preserved by soft delete).
    expect(listDeleted(db, { projectId: p1 })[1].deleted_by).toBe("op@thecollective.com");
    expect(listDeleted(db, { projectId: p1 })[1].priorLane).toBe("todo");
    // Live issues are never listed as deleted.
    expect(listDeleted(db).map((d) => d.id)).not.toContain(createIssue(db, { title: "live" }).id);
  });

  it("restoreDeleted restores to the prior lane and re-links the project; release/PR refs are not resurrected", () => {
    const db = seed();
    const p1 = db.run("INSERT INTO projects (name, created_at, updated_at) VALUES ('p1', 1, 1)").lastInsertRowid as number;
    const i = createIssue(db, { title: "dup", projectId: p1 });
    db.run("UPDATE issues SET status='in_progress' WHERE id=?", i.id);
    db.run("INSERT INTO releases (project_id, name, description, status, created_at) VALUES (?, 'r', '', 'draft', ?)", p1, Date.now());
    const relId = db.get<{ id: number }>("SELECT id FROM releases ORDER BY id DESC LIMIT 1")!.id;
    db.run("UPDATE issues SET release_id = ?, pr_number = 7, pr_repo = 'o/r' WHERE id = ?", relId, i.id);
    deleteIssue(db, i.id, { force: true }); // force clears the release/PR refs on delete
    // soft delete cleared release/PR refs; the deleted record shows prior lane in_progress.
    expect(listDeleted(db, { projectId: p1 })[0].priorLane).toBe("in_progress");
    const restored = restoreDeleted(db, i.id);
    expect(restored?.id).toBe(i.id);
    expect(restored?.status).toBe("in_progress"); // prior lane recovered
    expect(restored?.project_id).toBe(p1); // re-linked to its project
    expect(getIssue(db, i.id)?.release_id).toBeNull(); // no resurrection of release ref
    expect(getIssue(db, i.id)?.pr_number).toBeNull(); // no resurrection of PR ref
    expect(getIssue(db, i.id)?.deleted_at).toBeNull();
    expect(listDeleted(db, { projectId: p1 })).toHaveLength(0); // no longer listed as deleted
  });

  it("restoreDeleted restores to a chosen lane (landing at lane end) and is idempotent", () => {
    const db = seed();
    const i = createIssue(db, { title: "oops" });
    deleteIssue(db, i.id);
    const restored = restoreDeleted(db, i.id, { status: "review" });
    expect(restored?.status).toBe("review");
    // idempotent: restoring an already-live issue returns it unchanged, no error.
    const again = restoreDeleted(db, i.id);
    expect(again?.id).toBe(i.id);
    expect(again?.status).toBe("review"); // not reset by the second call
    expect(listDeleted(db)).toHaveLength(0);
    // unknown id -> undefined.
    expect(restoreDeleted(db, 999)).toBeUndefined();
  });

  it("restoreDeleted never resurrects the rejected-ideas capture", () => {
    const db = seed();
    const i = createIssue(db, { title: "suggestion", labels: ["architect-feature"] });
    deleteIssue(db, i.id, { deletedBy: "op" });
    // Simulate the rejected-idea capture recorded on delete (issue #227/#310).
    db.run("INSERT INTO rejected_ideas (project_id, title, description, source_issue_id, reason, created_at) VALUES (NULL, ?, '', ?, NULL, ?)", i.title, i.id, Date.now());
    expect(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM rejected_ideas WHERE source_issue_id = ?", i.id)!.n).toBe(1);
    restoreDeleted(db, i.id);
    // Restore does NOT delete the rejected-idea capture — it is a separate
    // registry and stays intact so the architect still dedupes against it.
    expect(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM rejected_ideas WHERE source_issue_id = ?", i.id)!.n).toBe(1);
  });

  it("updateIssue persists specBranch + specFile (architect spec-file handoff, issue #517)", () => {
    const db = seed();
    const i = createIssue(db, { title: "spec handoff" });
    // A fresh issue carries neither handoff field. It is null (not empty) so the
    // dispatch side takes the legacy spec-first path — no behavior change.
    expect(i.spec_branch).toBeNull();
    expect(i.spec_file).toBeNull();
    // Architect records the branch + file it authored the spec on.
    const updated = updateIssue(db, i.id, { specBranch: "feat/x-517", specFile: "specs/0517-x.md" })!;
    expect(updated.spec_branch).toBe("feat/x-517");
    expect(updated.spec_file).toBe("specs/0517-x.md");
    // Round-trips through the read path.
    expect(getIssue(db, i.id)!.spec_branch).toBe("feat/x-517");
    expect(getIssue(db, i.id)!.spec_file).toBe("specs/0517-x.md");
  });

  it("updateIssue partial write leaves the other handoff field intact and supports clearing to null", () => {
    const db = seed();
    const i = createIssue(db, { title: "partial handoff", description: "d" });
    updateIssue(db, i.id, { specBranch: "b1", specFile: "f1" });
    // Editing only the branch (e.g. re-pointed to a new branch) keeps the file.
    const r1 = updateIssue(db, i.id, { specBranch: "b2", title: "renamed" })!;
    expect(r1.spec_branch).toBe("b2");
    expect(r1.spec_file).toBe("f1"); // unchanged by a branch-only write
    expect(r1.title).toBe("renamed");
    // Explicitly clearing specBranch back to null restores the legacy fallback.
    const r2 = updateIssue(db, i.id, { specBranch: null })!;
    expect(r2.spec_branch).toBeNull();
    expect(r2.spec_file).toBe("f1"); // clearing the branch does not touch the file
  });
});
