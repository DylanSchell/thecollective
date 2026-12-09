import { describe, it, expect } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  GitWorkspace, gitOpsFromEnv, resolveRepoRoot, buildSeedReadme,
  buildAppRepoFiles, buildGitopsAppFiles, appendGitopsAppToKustomization,
  gitopsRepoFromEnv, repoSlug,
} from "./index.js";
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
    GIT_HOST_BASE_URL: "https://forgejo.schell.io",
    GIT_HOST_DEFAULT_OWNER: "thecollective",
    GIT_HOST_TOKEN: "",
    COLLECTIVE_REPO_DIR: "/tmp/collective-gitops-test",
  };

  it("gitOpsFromEnv returns null when GIT_HOST_TOKEN is empty (the regression)", () => {
    expect(gitOpsFromEnv(env as any)).toBeNull();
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

describe("provisioned app repo files", () => {
  const files = buildAppRepoFiles({
    title: "AIPedia",
    description: "AI-generated wiki-like search.",
    slug: "aipedia",
    imageRepo: "forgejo.schell.io/thecollective/aipedia",
  });

  it("carries the project README and a development section", () => {
    expect(files["README.md"]).toContain("# AIPedia");
    expect(files["README.md"]).toContain("AI-generated wiki-like search.");
    expect(files["README.md"]).toContain("bun run server.ts");
  });

  it("ships a stand-in Bun hello-world Dockerfile and server", () => {
    expect(files["Dockerfile"]).toContain("FROM oven/bun:1.4");
    expect(files["Dockerfile"]).toContain("EXPOSE 3000");
    expect(files["server.ts"]).toContain("Bun.serve");
    expect(files["server.ts"]).toContain("process.env.PORT ?? 3000");
  });

  it("ships the Forgejo build/push workflow for the new image", () => {
    const wf = files[".forgejo/workflows/docker.yml"];
    expect(wf).toContain("IMAGE: forgejo.schell.io/thecollective/aipedia");
    expect(wf).toContain("${{ env.BUILDKIT_HOST }}");
    expect(wf).toContain("${{ env.IMAGE }}:main");
  });
});

describe("provisioned gitops app files", () => {
  const files = buildGitopsAppFiles({ slug: "aipedia", imageRepo: "forgejo.schell.io/thecollective/aipedia" });

  it("writes the full app directory", () => {
    for (const name of ["namespace", "externalsecret", "deployment", "service", "ingress", "imagerepository", "imagepolicy", "imageupdateautomation", "kustomization"]) {
      expect(files[`apps/aipedia/${name}.yaml`]).toBeTruthy();
    }
  });

  it("uses the tag + imagepolicy setter until Flux pins the digest", () => {
    const dep = files["apps/aipedia/deployment.yaml"];
    expect(dep).toContain('image: forgejo.schell.io/thecollective/aipedia:main # {"$imagepolicy": "aipedia:aipedia-main"}');
    expect(dep).toContain("containerPort: 3000");
  });

  it("exposes the new hostname and default service port", () => {
    expect(files["apps/aipedia/ingress.yaml"]).toContain("host: aipedia.schell.io");
    expect(files["apps/aipedia/service.yaml"]).toContain("port: 3000");
  });
});

describe("appendGitopsAppToKustomization", () => {
  const root = "apiVersion: kustomize.config.k8s.io/v1beta1\nkind: Kustomization\nresources:\n  - apps/thecollective\n";

  it("adds the app once", () => {
    const once = appendGitopsAppToKustomization(root, "aipedia");
    expect(once).toContain("  - apps/aipedia\n  - apps/thecollective");
    expect(appendGitopsAppToKustomization(once, "aipedia")).toBe(once);
  });

  it("rejects a root file without a resources block", () => {
    expect(() => appendGitopsAppToKustomization("kind: Kustomization\n", "aipedia")).toThrow(/resources/);
  });
});

describe("provisioning helpers", () => {
  it("repoSlug produces a DNS-safe repo/namespace name", () => {
    expect(repoSlug("Horse Tinder")).toBe("horse-tinder");
    expect(repoSlug("  A CLI  ")).toBe("a-cli");
    expect(repoSlug("!!!")).toBe("app");
  });

  it("gitopsRepoFromEnv defaults to thecollective/thecollective-gitops", () => {
    expect(gitopsRepoFromEnv({})).toEqual({ owner: "thecollective", repo: "thecollective-gitops" });
    expect(gitopsRepoFromEnv({ GITOPS_REPO: "dylan/gitops" } as any)).toEqual({ owner: "dylan", repo: "gitops" });
  });
});
