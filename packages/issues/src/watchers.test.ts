import { describe, it, expect } from "bun:test";
import { openDb, SCHEMA_SQL, type Db } from "@collective/core";
import { createIssue } from "./index.js";
import { logActivity } from "@collective/core";
import { addWatcher, removeWatcher, listWatcherUserIds, isWatching, listWatchedIssueIds, aggregateFollowing, FOLLOWING_ACTIVITY_LIMIT } from "./watchers.js";

function seed(): Db {
  const db = openDb(":memory:");
  for (const sql of SCHEMA_SQL) db.run(sql);
  db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES ('Ada','ada@thecollective.com','manager','human',1)");
  db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES ('Devon','devon@thecollective.com','developer','agent',2)");
  db.run("INSERT INTO projects (name, status, created_at, updated_at) VALUES ('Alpha','shipped',1,1)");
  return db;
}

const ADA = 1;
const DEVON = 2;

describe("issue watchers store", () => {
  it("adds a watcher and lists it; duplicate add is a no-op", () => {
    const db = seed();
    const issue = createIssue(db, { title: "Watch me", projectId: 1 });
    expect(listWatcherUserIds(db, issue.id)).toEqual([]);
    expect(addWatcher(db, issue.id, ADA)).toBe(true);
    expect(addWatcher(db, issue.id, ADA)).toBe(false); // duplicate no-op
    expect(isWatching(db, issue.id, ADA)).toBe(true);
    expect(listWatcherUserIds(db, issue.id)).toEqual([ADA]);
  });

  it("removes a watcher; remove-missing is a no-op", () => {
    const db = seed();
    const issue = createIssue(db, { title: "Watch me", projectId: 1 });
    addWatcher(db, issue.id, ADA);
    expect(removeWatcher(db, issue.id, ADA)).toBe(true);
    expect(removeWatcher(db, issue.id, ADA)).toBe(false); // missing no-op
    expect(isWatching(db, issue.id, ADA)).toBe(false);
    expect(listWatcherUserIds(db, issue.id)).toEqual([]);
  });

  it("isolates per-user: two users watching the same issue are independent", () => {
    const db = seed();
    const issue = createIssue(db, { title: "Shared", projectId: 1 });
    addWatcher(db, issue.id, ADA);
    addWatcher(db, issue.id, DEVON);
    expect(listWatcherUserIds(db, issue.id)).toEqual([ADA, DEVON]);
    expect(isWatching(db, issue.id, ADA)).toBe(true);
    expect(isWatching(db, issue.id, DEVON)).toBe(true);
    removeWatcher(db, issue.id, ADA);
    expect(isWatching(db, issue.id, ADA)).toBe(false);
    expect(isWatching(db, issue.id, DEVON)).toBe(true);
    expect(listWatchedIssueIds(db, ADA)).toEqual([]);
    expect(listWatchedIssueIds(db, DEVON)).toEqual([issue.id]);
  });

  it("listWatchedIssueIds returns newest watch first", () => {
    const db = seed();
    const a = createIssue(db, { title: "A", projectId: 1 });
    const b = createIssue(db, { title: "B", projectId: 1 });
    addWatcher(db, a.id, ADA);
    addWatcher(db, b.id, ADA);
    expect(listWatchedIssueIds(db, ADA)).toEqual([b.id, a.id]);
  });

  it("records watch/unwatch as activity entries", () => {
    const db = seed();
    const issue = createIssue(db, { title: "Activity", projectId: 1 });
    addWatcher(db, issue.id, ADA);
    const watched = db.query<{ action: string }>("SELECT action FROM activity WHERE issue_id = ?", issue.id).map((r) => r.action);
    expect(watched).toContain("issue.watched");
    removeWatcher(db, issue.id, ADA);
    const actions = db.query<{ action: string }>("SELECT action FROM activity WHERE issue_id = ?", issue.id).map((r) => r.action);
    expect(actions).toContain("issue.unwatched");
  });
});

describe("Following aggregation", () => {
  it("returns watched issues with current state + recent activity, newest watch first", () => {
    const db = seed();
    const issue = createIssue(db, { title: "Following", projectId: 1 });
    addWatcher(db, issue.id, ADA);
    logActivity(db, { actorId: DEVON, actorRole: "developer", action: "issue.moved", summary: "moved", issueId: issue.id });
    const activity = db.query<{ id: number; issue_id: number | null; action: string; summary: string; actor_role: string | null; actor_email: string | null; created_at: number }>(
      "SELECT id, issue_id, action, summary, actor_role, actor_email, created_at FROM activity ORDER BY id DESC",
    );
    const entries = aggregateFollowing(db, ADA, listWatchedIssueIds(db, ADA), activity);
    expect(entries).toHaveLength(1);
    expect(entries[0].issue.id).toBe(issue.id);
    expect(entries[0].issue.status).toBe(issue.status);
    expect(entries[0].project_name).toBe("Alpha");
    expect(entries[0].activity.length).toBeGreaterThan(0);
    expect(entries[0].activity[0].action).toBe("issue.moved");
  });

  it("caps recent activity per watched issue at FOLLOWING_ACTIVITY_LIMIT, newest first", () => {
    const db = seed();
    const issue = createIssue(db, { title: "Chatty", projectId: 1 });
    addWatcher(db, issue.id, ADA);
    for (let i = 0; i < 10; i++) {
      logActivity(db, { actorId: DEVON, actorRole: "developer", action: "issue.moved", summary: "move " + i, issueId: issue.id });
    }
    const activity = db.query<{ id: number; issue_id: number | null; action: string; summary: string; actor_role: string | null; actor_email: string | null; created_at: number }>(
      "SELECT id, issue_id, action, summary, actor_role, actor_email, created_at FROM activity ORDER BY id DESC",
    );
    const entries = aggregateFollowing(db, ADA, listWatchedIssueIds(db, ADA), activity);
    expect(entries[0].activity).toHaveLength(FOLLOWING_ACTIVITY_LIMIT);
    // Newest first: the first entry is the most recent (highest id).
    expect(entries[0].activity[0].id).toBe(activity[0].id);
  });

  it("returns an empty list when the user watches nothing", () => {
    const db = seed();
    const activity = db.query<{ id: number; issue_id: number | null; action: string; summary: string; actor_role: string | null; actor_email: string | null; created_at: number }>(
      "SELECT id, issue_id, action, summary, actor_role, actor_email, created_at FROM activity ORDER BY id DESC",
    );
    expect(aggregateFollowing(db, ADA, [], activity)).toEqual([]);
  });

  it("ignores activity for issues the user does not watch", () => {
    const db = seed();
    const watched = createIssue(db, { title: "Watched", projectId: 1 });
    const other = createIssue(db, { title: "Other", projectId: 1 });
    addWatcher(db, watched.id, ADA);
    logActivity(db, { actorId: DEVON, actorRole: "developer", action: "issue.moved", summary: "on watched", issueId: watched.id });
    logActivity(db, { actorId: DEVON, actorRole: "developer", action: "issue.moved", summary: "on other", issueId: other.id });
    const activity = db.query<{ id: number; issue_id: number | null; action: string; summary: string; actor_role: string | null; actor_email: string | null; created_at: number }>(
      "SELECT id, issue_id, action, summary, actor_role, actor_email, created_at FROM activity ORDER BY id DESC",
    );
    const entries = aggregateFollowing(db, ADA, listWatchedIssueIds(db, ADA), activity);
    expect(entries).toHaveLength(1);
    expect(entries[0].issue.id).toBe(watched.id);
    expect(entries[0].activity.every((a) => a.summary !== "on other")).toBe(true);
  });
});
