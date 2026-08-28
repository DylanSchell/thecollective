import { describe, it, expect } from "bun:test";
import { openDb, SCHEMA_SQL } from "@collective/core";
import { createIssue, updateIssue } from "@collective/issues";
import { createRelease, setIssueRelease, releaseChangelogEntries } from "./index.js";

function setPr(db: any, issueId: number, prNumber: number, prRepo: string) {
  db.run("UPDATE issues SET pr_number=?, pr_repo=?, updated_at=? WHERE id=?", prNumber, prRepo, Date.now(), issueId);
}
import { parseCommitType, buildChangelogMarkdown, type ChangelogEntry } from "./changelog.js";

function seedDb() {
  const db = openDb(":memory:");
  for (const sql of SCHEMA_SQL) db.run(sql);
  return db;
}

function entry(over: Partial<ChangelogEntry>): ChangelogEntry {
  return {
    type: "feat", cleanTitle: "Add CLI tool", title: "feat: Add CLI tool",
    issueId: 1, prNumber: 45, prUrl: "https://git.example/repo/pulls/45", body: "A handy tool.",
    ...over,
  };
}

describe("parseCommitType", () => {
  it("parses a conventional-commit prefix", () => {
    expect(parseCommitType("feat: add CLI tool")).toEqual({ type: "feat", cleanTitle: "add CLI tool" });
  });
  it("handles a scope", () => {
    expect(parseCommitType("fix(web): board crash")).toEqual({ type: "fix", cleanTitle: "board crash" });
  });
  it("handles breaking-change marker", () => {
    expect(parseCommitType("feat!: drop v1 API")).toEqual({ type: "feat", cleanTitle: "drop v1 API" });
  });
  it("falls back to other for non-conforming titles", () => {
    expect(parseCommitType("Just a thing")).toEqual({ type: "other", cleanTitle: "Just a thing" });
  });
});

describe("buildChangelogMarkdown", () => {
  it("groups entries by conventional-commit type", () => {
    const md = buildChangelogMarkdown({
      releaseName: "v1.1",
      releaseDescription: "Q3 ship",
      entries: [
        entry({ type: "docs", cleanTitle: "Update README", title: "docs: Update README", issueId: 2, prNumber: null }),
        entry({ issueId: 1, cleanTitle: "Add CLI tool", title: "feat: Add CLI tool", prNumber: 45 }),
        entry({ type: "fix", cleanTitle: "Fix crash", title: "fix: Fix crash", issueId: 3, prNumber: 46 }),
      ],
    });
    expect(md).toContain("# CHANGELOG");
    expect(md).toContain("## v1.1");
    expect(md).toContain("> Q3 ship");
    expect(md).toContain("### ✨ Features");
    expect(md).toContain("### 🐛 Bug Fixes");
    expect(md).toContain("### 📝 Documentation");
    // feat comes before fix in TYPE_ORDER
    expect(md.indexOf("### ✨ Features")).toBeLessThan(md.indexOf("### 🐛 Bug Fixes"));
    expect(md).toContain("- Add CLI tool (#1, PR #45)");
    expect(md).toContain("- Fix crash (#3, PR #46)");
    expect(md).toContain("- Update README (#2)");
  });

  it("renders the first line of the PR description as detail", () => {
    const md = buildChangelogMarkdown({ releaseName: "v1", entries: [entry({ body: "A handy tool.\nMore text." })] });
    expect(md).toContain("- Add CLI tool (#1, PR #45) — A handy tool.");
  });

  it("emits a placeholder when there are no entries", () => {
    const md = buildChangelogMarkdown({ releaseName: "v1", entries: [] });
    expect(md).toContain("_No merged changes in this release yet._");
  });

  it("is deterministic (stable output for identical input)", () => {
    const entries = [
      entry({ issueId: 2, type: "fix", cleanTitle: "B", title: "fix: B" }),
      entry({ issueId: 1, type: "feat", cleanTitle: "A", title: "feat: A" }),
    ];
    const a = buildChangelogMarkdown({ releaseName: "v1", entries });
    const b = buildChangelogMarkdown({ releaseName: "v1", entries });
    expect(a).toBe(b);
  });
});

describe("releaseChangelogEntries", () => {
  it("collects merged PRs for the release's issues", async () => {
    const db = seedDb();
    const r = createRelease(db, { name: "v1.1" });
    const merged = createIssue(db, { title: "feat: add CLI tool" });
    const open = createIssue(db, { title: "feat: still open" });
    setIssueRelease(db, merged.id, r.id);
    setIssueRelease(db, open.id, r.id);
    // only the merged issue carries a PR back-link
    setPr(db, merged.id, 10, "thecollective/horse-tinder");
    setPr(db, open.id, 11, "thecollective/horse-tinder");

    const git = {
      async getPr({ prNumber }: { prNumber: number }) {
        return prNumber === 10
          ? { number: 10, title: "feat: add CLI tool", body: "Great tool", url: "u", state: "closed", merged: true, head: "", base: "" }
          : { number: 11, title: "feat: still open", url: "u", state: "open", merged: false, head: "", base: "" };
      },
    };

    const { entries, fetched, errors } = await releaseChangelogEntries(db, r.id, git as any);
    expect(fetched).toBe(true);
    expect(errors).toEqual([]);
    expect(entries).toHaveLength(1);
    expect(entries[0].issueId).toBe(merged.id);
    expect(entries[0].type).toBe("feat");
    expect(entries[0].prNumber).toBe(10);
  });

  it("skips issues with no PR back-link", async () => {
    const db = seedDb();
    const r = createRelease(db, { name: "v1" });
    const a = createIssue(db, { title: "no pr" });
    setIssueRelease(db, a.id, r.id);
    const { entries, fetched, errors } = await releaseChangelogEntries(db, r.id, null);
    expect(entries).toEqual([]);
    expect(fetched).toBe(false);
    expect(errors).toEqual([]);
  });

  it("reports unfetchable PRs as errors, never fatal", async () => {
    const db = seedDb();
    const r = createRelease(db, { name: "v1" });
    const a = createIssue(db, { title: "x" });
    setIssueRelease(db, a.id, r.id);
    setPr(db, a.id, 5, "thecollective/horse-tinder");
    const { entries, errors } = await releaseChangelogEntries(db, r.id, null);
    expect(entries).toEqual([]);
    expect(errors.length).toBe(1);
    expect(errors[0]).toContain("no git host");
  });
});
