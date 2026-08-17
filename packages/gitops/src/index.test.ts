import { describe, it, expect } from "vitest";
import { GitWorkspace, resolveRepoRoot } from "./index.js";
import type { GitHostProvider } from "@collective/gitproviders";

function fakeProvider(): GitHostProvider {
  const calls: any[] = [];
  return {
    kind: "forgejo",
    defaultOwner: "dylan",
    createRepo: async () => ({ name: "r", owner: "dylan", fullName: "dylan/r", cloneUrl: "u", defaultBranch: "main", createdAt: "t" }),
    listRepos: async () => [],
    getRepo: async () => undefined,
    openPr: async (owner: string, repo: string, opts: any) => {
      calls.push({ owner, repo, opts });
      return { number: 1, title: opts.title, url: "http://g/pr/1", state: "open", head: opts.head, base: opts.base };
    },
    listPrs: async () => [],
    getPrStatus: async () => ({ state: "success", statuses: [] }),
    _calls: calls,
  } as any;
}

describe("GitWorkspace", () => {
  it("resolveRepoRoot finds the repo root", () => {
    expect(resolveRepoRoot(process.cwd()).endsWith("thecollective")).toBe(true);
  });

  it("derives a conventional-commit branch name", async () => {
    const ws = new GitWorkspace(process.cwd(), fakeProvider());
    const name = await (ws as any).branchNameFromCommit("feat: add git tool surface");
    expect(name).toMatch(/^feat\//);
  });
});
