import { describe, it, expect } from "bun:test";
import { openDb, SCHEMA_SQL, type Db } from "@collective/core";
import { createIssue } from "@collective/issues";
import { createProject } from "@collective/projects";
import { createRelease } from "@collective/releases";
import { matchScore, rankAndGroup, searchAll, type SearchCandidate } from "./index.js";

function seed(): Db {
  const db = openDb(":memory:");
  for (const sql of SCHEMA_SQL) db.run(sql);
  return db;
}

const cand = (over: Partial<SearchCandidate> & Pick<SearchCandidate, "kind" | "id" | "title">): SearchCandidate => ({
  kind: over.kind,
  id: over.id,
  title: over.title,
  description: over.description ?? "",
  projectId: over.projectId ?? null,
  projectName: over.projectName ?? null,
  url: over.url ?? "/board",
  prNumber: over.prNumber ?? null,
  status: over.status ?? null,
});

describe("search matchScore (deterministic ranking)", () => {
  it("ranks exact title > id > partial title > description > none", () => {
    const base = { kind: "issue" as const, id: 42, title: "Fix the login bug", description: "The login flow is broken on mobile." };
    expect(matchScore("fix the login bug", cand(base))).toBe(100); // exact title
    expect(matchScore("42", cand(base))).toBe(90);                 // id match
    expect(matchScore("login", cand(base))).toBe(50);              // partial title
    expect(matchScore("mobile", cand(base))).toBe(20);             // description only
    expect(matchScore("zebra", cand(base))).toBeNull();            // no match
  });

  it("is case-insensitive and trims the query", () => {
    const base = { kind: "issue" as const, id: 1, title: "Alpha Beta", description: "" };
    expect(matchScore("  ALPHA BETA  ", cand(base))).toBe(100);
    expect(matchScore("alpha", cand(base))).toBe(50);
  });

  it("matches a PR by its PR number at id level", () => {
    const pr = { kind: "pr" as const, id: 7, title: "Add global search", description: "", prNumber: 1234 };
    expect(matchScore("1234", cand(pr))).toBe(90);
    expect(matchScore("7", cand(pr))).toBeNull(); // issue id is not the searchable id for PRs
  });

  it("returns null for an empty / whitespace query", () => {
    expect(matchScore("", cand({ kind: "issue", id: 1, title: "x" }))).toBeNull();
    expect(matchScore("   ", cand({ kind: "issue", id: 1, title: "x" }))).toBeNull();
  });
});

describe("search rankAndGroup (pure normalizer)", () => {
  const candidates = [
    cand({ kind: "issue", id: 1, title: "Fix the login bug", description: "Login is broken" }),
    cand({ kind: "issue", id: 2, title: "login", description: "" }),
    cand({ kind: "issue", id: 3, title: "Something about auth", description: "handles login flows" }),
    cand({ kind: "project", id: 5, title: "Login Platform", description: "" }),
  ];

  it("groups results by kind and ranks best-first", () => {
    const out = rankAndGroup("login", candidates);
    // issue group: exact title (id 2) first, then partial title (id 1), then description (id 3)
    expect(out.results.issue.map((i) => i.id)).toEqual([2, 1, 3]);
    expect(out.results.issue[0].match).toBe("title");
    expect(out.results.issue[1].match).toBe("title");
    expect(out.results.issue[2].match).toBe("description");
    expect(out.results.project.map((p) => p.id)).toEqual([5]);
    expect(out.counts.issue).toBe(3);
    expect(out.counts.project).toBe(1);
  });

  it("breaks score ties deterministically by ascending id", () => {
    const out = rankAndGroup("same", [
      cand({ kind: "issue", id: 9, title: "Same title" }),
      cand({ kind: "issue", id: 2, title: "Same title" }),
    ]);
    expect(out.results.issue.map((i) => i.id)).toEqual([2, 9]);
  });

  it("empty query returns empty groups (graceful degradation)", () => {
    const out = rankAndGroup("", candidates);
    for (const k of ["issue", "project", "release", "pr"] as const) {
      expect(out.results[k]).toEqual([]);
      expect(out.counts[k]).toBe(0);
    }
  });

  it("honors the per-group limit", () => {
    const many = Array.from({ length: 20 }, (_, i) => cand({ kind: "release", id: i + 1, title: "Release v" + (i + 1), description: "contains login" }));
    const out = rankAndGroup("login", many, 3);
    expect(out.results.release.length).toBe(3);
    expect(out.counts.release).toBe(3);
  });
});

describe("search searchAll (query-builder over the DB)", () => {
  it("searches issues, projects, releases, and PRs across projects, excluding deleted issues", () => {
    const db = seed();
    createProject(db, { name: "Horse Tinder", description: "Dating for horses" });
    const projectId = db.get<{ id: number }>("SELECT id FROM projects WHERE name='Horse Tinder'")!.id;
    createIssue(db, { title: "Add global search", description: "Search across everything", projectId });
    const issueId = db.get<{ id: number }>("SELECT id FROM issues WHERE title='Add global search'")!.id;
    // a soft-deleted issue must not appear in results
    db.run("INSERT INTO issues (title, description, status, created_at, updated_at, deleted_at) VALUES ('deleted ghost', 'contains horses', 'todo', 1, 1, 1)");
    // a PR: an issue carrying an open PR back-link
    db.run("UPDATE issues SET pr_number = 777, pr_repo = 'thecollective/horse-tinder' WHERE id = ?", issueId);
    createRelease(db, { name: "v1.0 launch", description: "Ship global search", projectId });

    const out = searchAll(db, "global search", { gitBase: "https://git.example/" });

    expect(out.results.issue.length).toBe(1);
    expect(out.results.issue[0].title).toBe("Add global search");
    expect(out.results.issue[0].projectName).toBe("Horse Tinder");

    // PR surfaced with a git-host url and its project label
    expect(out.results.pr.length).toBe(1);
    expect(out.results.pr[0].prNumber).toBe(777);
    expect(out.results.pr[0].url).toBe("https://git.example/thecollective/horse-tinder/pulls/777");
    expect(out.results.pr[0].projectName).toBe("Horse Tinder");

    // the deleted issue's description match must NOT surface
    expect(out.results.issue.some((i) => i.title === "deleted ghost")).toBe(false);
  });

  it("returns empty groups for an empty query and no-match queries", () => {
    const db = seed();
    createProject(db, { name: "Alpha", description: "First project" });
    const empty = searchAll(db, "   ");
    for (const k of ["issue", "project", "release", "pr"] as const) expect(empty.results[k]).toEqual([]);
    const none = searchAll(db, "zzzzz-no-such-thing");
    for (const k of ["issue", "project", "release", "pr"] as const) expect(none.results[k]).toEqual([]);
  });
});
