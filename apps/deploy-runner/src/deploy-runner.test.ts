import { describe, it, expect } from "bun:test";
import type { IssueDto } from "@collective/contracts";
import { slugify, isPlatformProject, groupDeployIssuesByProject } from "./deploy-runner.js";

describe("slugify", () => {
  it("kebab-cases a project name like create_repo / release naming", () => {
    expect(slugify("Public Marketing Site")).toBe("public-marketing-site");
    expect(slugify("Aircade")).toBe("aircade");
    // spaces + punctuation collapse; _ and - are preserved (same charset as create_repo)
    expect(slugify("  weird___name!! ")).toBe("weird___name");
  });

  it("falls back to 'project' for an empty slug", () => {
    expect(slugify("!!!")).toBe("project");
  });
});

describe("isPlatformProject", () => {
  it("true only for the platform repo itself", () => {
    expect(isPlatformProject({ git_repo: "dylan/thecollective" }, "dylan/thecollective")).toBe(true);
    expect(isPlatformProject({ git_repo: "thecollective/aircade" }, "dylan/thecollective")).toBe(false);
    expect(isPlatformProject(null, "dylan/thecollective")).toBe(false);
    expect(isPlatformProject(undefined, "dylan/thecollective")).toBe(false);
  });
});

describe("groupDeployIssuesByProject", () => {
  const issue = (over: Partial<IssueDto>): IssueDto => ({
    id: 1,
    project_id: 1,
    title: "x",
    description: "",
    status: "deploy",
    priority: "medium",
    assignee_id: null,
    labels: [],
    due_date: null,
    release_id: null,
    claimed_by: null,
    spec: null,
    spec_rank: null,
    ci_error: null,
    pr_number: null,
    pr_repo: null,
    created_at: 0,
    updated_at: 0,
    ...over,
  });

  it("groups deploy-lane issues by project and skips project-less rows", () => {
    const rows = [
      issue({ id: 1, project_id: 1 }),
      issue({ id: 2, project_id: 1 }),
      issue({ id: 3, project_id: 2 }),
      issue({ id: 4, project_id: null }),
    ];
    const grouped = groupDeployIssuesByProject(rows);
    expect([...grouped.keys()].sort()).toEqual([1, 2]);
    expect(grouped.get(1)?.map((i) => i.id)).toEqual([1, 2]);
    expect(grouped.get(2)?.map((i) => i.id)).toEqual([3]);
    expect(grouped.size).toBe(2);
  });
});
