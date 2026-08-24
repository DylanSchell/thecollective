import { describe, it, expect } from "bun:test";
import {
  repoNameFromRemote, matchProject, boardIssues, scopedIssues, workSummary,
  type CollectiveIssue, type CollectiveProject, type BoardResponse,
} from "./workspace-scope.js";

const projects: CollectiveProject[] = [
  { id: 1, name: "Public marketing site", git_repo: "thecollective/public-marketing-site" },
  { id: 2, name: "A CLI for the Collective", git_repo: "thecollective/a-cli-for-the-collective" },
  { id: 3, name: "No repo yet", git_repo: null },
];

const issue = (id: number, status: string, assigneeId: number | null): CollectiveIssue => ({
  id, title: "issue " + id, status, project_id: 1, assignee_id: assigneeId,
});

describe("workspace-scope", () => {
  it("extracts the repo name from git remote URLs", () => {
    expect(repoNameFromRemote("http://forgejo.schell.io:3001/thecollective/public-marketing-site.git")).toBe("public-marketing-site");
    expect(repoNameFromRemote("git@host:thecollective/a-cli-for-the-collective.git")).toBe("a-cli-for-the-collective");
  });

  it("matches a project by its git repo name", () => {
    expect(matchProject(projects, "public-marketing-site")?.id).toBe(1);
    expect(matchProject(projects, "a-cli-for-the-collective")?.id).toBe(2);
    expect(matchProject(projects, "nope")).toBeUndefined();
  });

  it("flattens a board into issues", () => {
    const board: BoardResponse = {
      columns: [
        { status: "todo", issues: [issue(1, "todo", 3)] },
        { status: "done", issues: [issue(2, "done", 3)] },
      ],
    };
    expect(boardIssues(board)).toHaveLength(2);
  });

  it("prioritizes issues assigned to the agent over the project's other open issues", () => {
    const scope = {
      project: projects[0],
      issues: [
        issue(18, "todo", 3),      // mine
        issue(4, "in_progress", 2), // Archi's
        issue(9, "todo", 2),        // Archi's
        issue(20, "done", 3),       // mine but done
      ],
      myUserId: 3,
    };
    const pick = scopedIssues(scope);
    expect(pick.map((i) => i.id)).toEqual([18]);
  });

  it("falls back to all open project issues when the agent has none assigned", () => {
    const scope = {
      project: projects[0],
      issues: [issue(4, "in_progress", 2), issue(9, "todo", 2), issue(20, "done", 3)],
      myUserId: 3,
    };
    const pick = scopedIssues(scope);
    expect(pick.map((i) => i.id)).toEqual([4, 9]);
  });

  it("builds a scoped work summary naming the project", () => {
    const scope = {
      project: projects[0],
      issues: [issue(18, "todo", 3)],
      myUserId: 3,
    };
    const s = workSummary(scope, []);
    expect(s).toContain("Public marketing site");
    expect(s).toContain("id 1");
    expect(s).toContain("18");
    expect(s).toContain("Work ONLY on this project's issues");
  });
});
