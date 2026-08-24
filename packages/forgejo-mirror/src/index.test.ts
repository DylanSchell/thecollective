import { describe, it, expect } from "bun:test";
import { openDb, SCHEMA_SQL, type Db } from "@collective/core";
import type { ForgejoIssue } from "@collective/gitproviders";
import type { IssueMirrorSource } from "./index.js";
import {
  syncIssues, listMirrorIssues, lastSyncAt, deriveColumn, listMirrorBoard,
  setMirrorLocal, reconcileGhosts, applyReconciliation, getMirrorIssue,
} from "./index.js";

function seed(): Db {
  const db = openDb(":memory:");
  for (const sql of SCHEMA_SQL) db.run(sql);
  return db;
}

/** In-memory Forgejo stand-in (implements the issue surface the mirror needs). */
function fakeForgejo(issues: ForgejoIssue[]): IssueMirrorSource {
  return {
    async listIssues(_owner, _repo, opts) {
      let out = issues;
      if (opts?.since != null) {
        const t = typeof opts.since === "number" ? opts.since : Date.parse(opts.since);
        out = out.filter((i) => i.updatedAt >= t);
      }
      return out;
    },
  };
}

const mk = (partial: Partial<ForgejoIssue>): ForgejoIssue => ({
  number: 1, title: "t", body: "", state: "open", labels: [], assignees: [],
  dueDate: null, milestoneId: null, milestoneTitle: null, comments: 0,
  htmlUrl: "", createdAt: 1_000, updatedAt: 2_000, ...partial,
});

describe("syncIssues", () => {
  it("mirrors Forgejo issues into the local table with mapped fields", async () => {
    const db = seed();
    const source = fakeForgejo([
      mk({ number: 7, title: "Ship dashboard", labels: ["priority:high", "ui"], assignees: ["devon"], dueDate: Date.parse("2026-01-15"), state: "open" }),
      mk({ number: 8, title: "Fix aircade gap", state: "closed" }),
    ]);
    const res = await syncIssues(db, source, { owner: "dylan", repo: "thecollective", projectId: 3 });
    expect(res.upserted).toBe(2);
    expect(res.total).toBe(2);

    const row = getMirrorIssue(db, "dylan", "thecollective", 7)!;
    expect(row.title).toBe("Ship dashboard");
    expect(row.labels).toEqual(["priority:high", "ui"]);
    expect(row.assignees).toEqual(["devon"]);
    expect(row.due_date).toBe(Date.parse("2026-01-15"));
    expect(row.project_id).toBe(3);
    expect(row.state).toBe("open");
    expect(lastSyncAt(db, "dylan", "thecollective")).toBeGreaterThan(0);
  });

  it("upserts on the second tick (idempotent) and preserves position", async () => {
    const db = seed();
    const source = fakeForgejo([mk({ number: 1, title: "A" })]);
    await syncIssues(db, source, { owner: "dylan", repo: "thecollective" });
    setMirrorLocal(db, "dylan", "thecollective", 1, { position: 42 });
    await syncIssues(db, source, { owner: "dylan", repo: "thecollective" });
    expect(listMirrorIssues(db)).toHaveLength(1);
    // position is local-only and preserved across syncs
    expect(getMirrorIssue(db, "dylan", "thecollective", 1)!.position).toBe(42);
  });

  it("honors the incremental since filter", async () => {
    const db = seed();
    const source = fakeForgejo([
      mk({ number: 1, title: "old", updatedAt: 100 }),
      mk({ number: 2, title: "new", updatedAt: 5_000 }),
    ]);
    await syncIssues(db, source, { owner: "o", repo: "r", since: 1_000 });
    const rows = listMirrorIssues(db);
    expect(rows.map((r) => r.forgejo_number)).toEqual([2]);
  });

  it("prunes mirror rows for issues Forgejo no longer returns", async () => {
    const db = seed();
    let issues = [mk({ number: 1 }), mk({ number: 2 })];
    await syncIssues(db, fakeForgejo(issues), { owner: "o", repo: "r" });
    issues = [mk({ number: 1 })];
    const res = await syncIssues(db, fakeForgejo(issues), { owner: "o", repo: "r", prune: true });
    expect(res.pruned).toBe(1);
    expect(listMirrorIssues(db).map((r) => r.forgejo_number)).toEqual([1]);
  });
});

describe("deriveColumn", () => {
  it("maps Forgejo state + local deploy lane to board columns", () => {
    const base = { deploy_lane: 0, state: "open" as const, labels: [] as string[], assignees: [] as string[] };
    expect(deriveColumn({ ...base })).toBe("todo");
    expect(deriveColumn({ ...base, assignees: ["devon"] })).toBe("in_progress");
    expect(deriveColumn({ ...base, labels: ["in-review"] })).toBe("review");
    expect(deriveColumn({ ...base, state: "closed" })).toBe("done");
    expect(deriveColumn({ ...base, deploy_lane: 1 })).toBe("deploy");
  });
});

describe("listMirrorBoard (local, offline)", () => {
  it("groups mirror rows into columns without any source (mirror is local)", async () => {
    const db = seed();
    await syncIssues(db, fakeForgejo([
      mk({ number: 1, title: "todo item" }),
      mk({ number: 2, title: "assigned", assignees: ["devon"] }),
      mk({ number: 3, title: "reviewing", labels: ["in-review"] }),
      mk({ number: 4, title: "shipped", state: "closed" }),
    ]), { owner: "o", repo: "r" });
    setMirrorLocal(db, "o", "r", 4, { deployLane: true });

    // No source passed: the board is a pure local read, so it works with
    // Forgejo briefly unreachable (acceptance #4).
    const board = listMirrorBoard(db, { owner: "o", repo: "r" });
    const byStatus = Object.fromEntries(board.columns.map((c) => [c.status, c.issues.length]));
    expect(byStatus).toEqual({ todo: 1, in_progress: 1, review: 1, deploy: 1, done: 0 });
    expect(board.columns.find((c) => c.status === "deploy")!.issues[0].title).toBe("shipped");
  });
});

describe("reconciliation (ghost detector)", () => {
  it("flags ghosts where Forgejo has closed/missing issues the mirror still shows", async () => {
    const db = seed();
    // Mirror is one tick stale: issue 1 open here but closed on Forgejo.
    await syncIssues(db, fakeForgejo([
      mk({ number: 1, title: "ghost", state: "open" }),
      mk({ number: 2, title: "ok", state: "open" }),
    ]), { owner: "o", repo: "r" });

    // Forgejo now reports issue 1 closed and no longer has issue 3.
    const source = fakeForgejo([
      mk({ number: 1, title: "ghost", state: "closed" }),
      mk({ number: 2, title: "ok", state: "open" }),
    ]);
    const ghosts = await reconcileGhosts(db, source, { owner: "o", repo: "r" });
    expect(ghosts).toHaveLength(1);
    expect(ghosts[0].forgejo_number).toBe(1);
    expect(ghosts[0].reason).toBe("closed_in_forgejo");
    expect(ghosts[0].title).toBe("ghost");
  });

  it("applyReconciliation fixes closed ghosts in the mirror", async () => {
    const db = seed();
    await syncIssues(db, fakeForgejo([mk({ number: 1, title: "g", state: "open" })]), { owner: "o", repo: "r" });
    const ghosts = await reconcileGhosts(db, fakeForgejo([mk({ number: 1, title: "g", state: "closed" })]), { owner: "o", repo: "r" });
    const changed = applyReconciliation(db, ghosts);
    expect(changed).toBe(1);
    expect(getMirrorIssue(db, "o", "r", 1)!.state).toBe("closed");
  });

  it("flags issues missing entirely on Forgejo as ghosts", async () => {
    const db = seed();
    await syncIssues(db, fakeForgejo([mk({ number: 9, title: "gone" })]), { owner: "o", repo: "r" });
    const ghosts = await reconcileGhosts(db, fakeForgejo([]), { owner: "o", repo: "r" });
    expect(ghosts[0].reason).toBe("missing_in_forgejo");
  });
});
