import { describe, it, expect } from "vitest";
import { openDb, SCHEMA_SQL, type Db } from "@collective/core";
import {
  STUCK_THRESHOLD,
  getMergeAttempt,
  recordMergeAttempt,
  clearMergeAttempt,
  isMergeStuck,
  classifyMergeError,
} from "./merge-tracking.js";

function seed(): Db {
  const db = openDb(":memory:");
  for (const sql of SCHEMA_SQL) db.run(sql);
  return db;
}

describe("stuck-work detector (issue #44)", () => {
  it("records a first failed merge as attempts=1", () => {
    const db = seed();
    const row = recordMergeAttempt(db, { issueId: 17, prNumber: 5, headSha: "abc", error: "405" });
    expect(row.attempts).toBe(1);
    expect(row.pr_number).toBe(5);
    expect(row.last_error).toBe("405");
  });

  it("increments the streak on repeated failure of the SAME pr/head", () => {
    const db = seed();
    recordMergeAttempt(db, { issueId: 17, prNumber: 5, headSha: "abc", error: "405" });
    recordMergeAttempt(db, { issueId: 17, prNumber: 5, headSha: "abc", error: "405" });
    const row = recordMergeAttempt(db, { issueId: 17, prNumber: 5, headSha: "abc", error: "405" });
    expect(row.attempts).toBe(3);
    expect(isMergeStuck(db, 17)).toBe(true);
    expect(isMergeStuck(db, 17, STUCK_THRESHOLD)).toBe(true);
  });

  it("resets the streak when the PR head changes (fresh commit re-runs CI/review)", () => {
    const db = seed();
    recordMergeAttempt(db, { issueId: 17, prNumber: 5, headSha: "abc", error: "405" });
    recordMergeAttempt(db, { issueId: 17, prNumber: 5, headSha: "abc", error: "405" });
    const row = recordMergeAttempt(db, { issueId: 17, prNumber: 5, headSha: "def", error: "405" });
    expect(row.attempts).toBe(1);
    expect(isMergeStuck(db, 17)).toBe(false);
  });

  it("resets the streak when a different PR is attempted", () => {
    const db = seed();
    recordMergeAttempt(db, { issueId: 17, prNumber: 5, headSha: "abc", error: "405" });
    recordMergeAttempt(db, { issueId: 17, prNumber: 5, headSha: "abc", error: "405" });
    const row = recordMergeAttempt(db, { issueId: 17, prNumber: 6, headSha: "xyz", error: "conflict" });
    expect(row.attempts).toBe(1);
  });

  it("isMergeStuck returns false below the threshold", () => {
    const db = seed();
    recordMergeAttempt(db, { issueId: 1, prNumber: 9, headSha: "abc", error: "timeout" });
    expect(isMergeStuck(db, 1)).toBe(false);
  });

  it("a successful merge clears the streak", () => {
    const db = seed();
    recordMergeAttempt(db, { issueId: 17, prNumber: 5, headSha: "abc", error: "405" });
    recordMergeAttempt(db, { issueId: 17, prNumber: 5, headSha: "abc", error: "405" });
    expect(isMergeStuck(db, 17)).toBe(false); // only 2
    recordMergeAttempt(db, { issueId: 17, prNumber: 5, headSha: "abc", error: "405" });
    expect(isMergeStuck(db, 17)).toBe(true);
    clearMergeAttempt(db, 17);
    expect(getMergeAttempt(db, 17)).toBeUndefined();
    expect(isMergeStuck(db, 17)).toBe(false);
  });

  it("classifies ghost errors (branch already in target) explicitly", () => {
    expect(classifyMergeError("This branch is already included in the target branch. There is nothing to merge.")).toBe("ghost");
    expect(classifyMergeError("nothing to merge")).toBe("ghost");
    expect(classifyMergeError("no valid commits")).toBe("ghost");
    expect(classifyMergeError("empty merge")).toBe("ghost");
    expect(classifyMergeError("already merged")).toBe("ghost");
    expect(classifyMergeError("already in the target branch")).toBe("ghost");
  });

  it("classifies transient network errors as transient (may succeed on retry)", () => {
    expect(classifyMergeError("connect ETIMEDOUT")).toBe("transient");
    expect(classifyMergeError("socket hang up")).toBe("transient");
    expect(classifyMergeError("ECONNREFUSED")).toBe("transient");
    expect(classifyMergeError("network error")).toBe("transient");
  });

  it("classifies unknown errors as other", () => {
    expect(classifyMergeError("merge conflict: please resolve manually")).toBe("other");
    expect(classifyMergeError("")).toBe("other");
  });
});
