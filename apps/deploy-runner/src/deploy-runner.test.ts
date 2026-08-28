import { describe, it, expect } from "bun:test";
import type { IssueDto } from "@collective/contracts";
import { slugify, isPlatformProject, groupDeployIssuesByProject, cloneUrl, exposedPortOf, envArgs } from "./deploy-runner.js";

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

describe("cloneUrl", () => {
  it("builds a .git clone URL from repo + git host base", () => {
    expect(cloneUrl("thecollective/horse-tinder", "http://forgejo.schell.io:3001")).toBe("http://forgejo.schell.io:3001/thecollective/horse-tinder.git");
  });

  it("strips trailing slashes from the base", () => {
    expect(cloneUrl("thecollective/aircade", "http://forgejo.schell.io:3001/")).toBe("http://forgejo.schell.io:3001/thecollective/aircade.git");
  });
});

describe("exposedPortOf", () => {
  it("parses a docker ExposedPorts JSON blob", () => {
    expect(exposedPortOf('{"80/tcp":{}}')).toBe(80);
    expect(exposedPortOf('{"8086/tcp":{}}')).toBe(8086);
  });

  it("falls back to 80 for null / empty / malformed input", () => {
    expect(exposedPortOf(null)).toBe(80);
    expect(exposedPortOf(undefined)).toBe(80);
    expect(exposedPortOf("")).toBe(80);
    expect(exposedPortOf("not json")).toBe(80);
    expect(exposedPortOf("{}")).toBe(80);
  });
});

describe("envArgs", () => {
  it("flattens an env map into docker run -e KEY=VALUE flags", () => {
    expect(envArgs({ FOO: "bar", API_KEY: "secret" })).toEqual(["-e", "FOO=bar", "-e", "API_KEY=secret"]);
  });

  it("returns an empty array for null / undefined / empty env", () => {
    expect(envArgs(null)).toEqual([]);
    expect(envArgs(undefined)).toEqual([]);
    expect(envArgs({})).toEqual([]);
  });

  it("skips empty keys", () => {
    expect(envArgs({ "": "x", A: "1" })).toEqual(["-e", "A=1"]);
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
