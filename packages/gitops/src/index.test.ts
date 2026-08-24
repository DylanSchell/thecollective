import { describe, it, expect } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GitWorkspace, gitOpsFromEnv, gitOpsFromTokensFile, resolveRepoRoot, buildSeedReadme } from "./index.js";
import type { GitHostProvider } from "@collective/gitproviders";

function fakeProvider(): GitHostProvider {
  const calls: any[] = [];
  return {
    kind: "forgejo",
    defaultOwner: "dylan",
    pushUrl: () => "http://g/dylan/r.git",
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

  it("resolveOwnerRepo falls back to the session default repo when there is no git remote", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nows-"));
    try {
      const ws = new GitWorkspace(dir, fakeProvider(), "thecollective/aircade");
      const { owner, repo } = await (ws as any).resolveOwnerRepo();
      expect(owner).toBe("thecollective");
      expect(repo).toBe("aircade");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("derives a conventional-commit branch name", async () => {
    const ws = new GitWorkspace(process.cwd(), fakeProvider());
    const name = await (ws as any).branchNameFromCommit("feat: add git tool surface");
    expect(name).toMatch(/^feat\//);
  });

  it("closeStrayPrs closes ONLY pull-ref-head PRs (phantom PRs), never real ones", async () => {
    const closed: number[] = [];
    const provider = fakeProvider();
    provider.listPrs = async () => [
      { number: 196, title: "phantom", url: "u", state: "open", head: "refs/pull/196/head", base: "main" },
      { number: 197, title: "phantom2", url: "u", state: "open", head: "pull/197/head", base: "main" },
      { number: 200, title: "real", url: "u", state: "open", head: "feat/issue-delete", base: "main" },
    ];
    provider.closePr = async (_o: string, _r: string, n: number) => { closed.push(n); return { number: n, title: "", url: "", state: "closed", head: "", base: "" }; };
    const ws = new GitWorkspace(process.cwd(), provider as any, "thecollective/aircade");
    const out = await ws.closeStrayPrs({ owner: "dylan", repo: "thecollective" });
    expect(closed).toEqual([196, 197]);
    expect(out).toEqual([196, 197]);
  });
});

describe("git host resolution resilience (issue #109: .env is gitignored, so the runner's workspace-compose apply leaves GIT_HOST_TOKEN empty)", () => {
  const env = {
    GIT_HOST_KIND: "forgejo",
    GIT_HOST_BASE_URL: "http://forgejo.schell.io:3001",
    GIT_HOST_DEFAULT_OWNER: "thecollective",
    GIT_HOST_TOKEN: "",
    COLLECTIVE_REPO_DIR: "/tmp/collective-gitops-test",
  };

  it("gitOpsFromEnv returns null when GIT_HOST_TOKEN is empty (the regression)", () => {
    expect(gitOpsFromEnv(env as any)).toBeNull();
  });

  it("gitOpsFromTokensFile builds a workspace from the mounted per-identity tokens file", () => {
    const dir = mkdtempSync(join(tmpdir(), "gitops-tokens-"));
    try {
      const file = join(dir, "tokens.json");
      writeFileSync(file, JSON.stringify({ devon: "d", archi: "a", juniorbot: "9c78..." }));
      const ws = gitOpsFromTokensFile(file, env as any, "juniorbot");
      expect(ws).not.toBeNull();
      expect(ws!.kind).toBe("forgejo");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("gitOpsFromTokensFile returns null without GIT_HOST_KIND (mirrors gitOpsFromEnv)", () => {
    const dir = mkdtempSync(join(tmpdir(), "gitops-tokens-"));
    try {
      const file = join(dir, "tokens.json");
      writeFileSync(file, JSON.stringify({ juniorbot: "t" }));
      expect(gitOpsFromTokensFile(file, { ...env, GIT_HOST_KIND: "" } as any)).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("gitOpsFromTokensFile returns null for a missing file or an unknown identity", () => {
    const dir = mkdtempSync(join(tmpdir(), "gitops-tokens-"));
    try {
      const file = join(dir, "tokens.json");
      writeFileSync(file, JSON.stringify({ juniorbot: "t" }));
      expect(gitOpsFromTokensFile(join(dir, "nope.json"), env as any)).toBeNull();
      expect(gitOpsFromTokensFile(file, env as any, "ghost")).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("buildSeedReadme", () => {
  it("headings the display name and carries the initial description verbatim", () => {
    expect(buildSeedReadme("AIPedia", "AI-generated wiki-like search.")).toBe("# AIPedia\n\nAI-generated wiki-like search.\n");
  });

  it("omits the description block when there is none", () => {
    expect(buildSeedReadme("Plain", "")).toBe("# Plain\n");
    expect(buildSeedReadme("Plain")).toBe("# Plain\n");
  });
});
