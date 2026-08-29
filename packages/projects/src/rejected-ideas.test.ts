import { describe, it, expect } from "bun:test";
import { openDb, SCHEMA_SQL } from "@collective/core";
import { listRejectedIdeas, recordRejectedIdea } from "./index.js";

function seed() {
  const db = openDb(":memory:");
  for (const sql of SCHEMA_SQL) db.run(sql);
  return db;
}

describe("rejected-ideas registry (architect feature #227)", () => {
  it("recordRejectedIdea persists title + description + reason + project, newest first", () => {
    const db = seed();
    const issueId = 7;
    recordRejectedIdea(db, { projectId: 1, title: "Add dark mode", description: "Theme toggle for the app", sourceIssueId: issueId, reason: "not in scope" });
    const rows = listRejectedIdeas(db);
    expect(rows).toHaveLength(1);
    expect(rows[0].source_issue_id).toBe(issueId);
    expect(rows[0].title).toBe("Add dark mode");
    expect(rows[0].description).toBe("Theme toggle for the app");
    expect(rows[0].reason).toBe("not in scope");
    expect(rows[0].project_id).toBe(1);
  });

  it("recordRejectedIdea is idempotent per source_issue_id", () => {
    const db = seed();
    recordRejectedIdea(db, { sourceIssueId: 7, title: "Idea", description: "d" });
    recordRejectedIdea(db, { sourceIssueId: 7, title: "Idea", description: "d", reason: "again" });
    expect(listRejectedIdeas(db)).toHaveLength(1);
  });

  it("listRejectedIdeas orders newest first and filters by project", () => {
    const db = seed();
    recordRejectedIdea(db, { projectId: 1, title: "First", description: "a" });
    recordRejectedIdea(db, { projectId: 2, title: "Second", description: "b" });
    recordRejectedIdea(db, { projectId: 1, title: "Third", description: "c" });
    const all = listRejectedIdeas(db);
    expect(all.map((r) => r.title)).toEqual(["Third", "Second", "First"]);
    const onlyProj1 = listRejectedIdeas(db, 1);
    expect(onlyProj1.map((r) => r.title)).toEqual(["Third", "First"]);
  });
});
