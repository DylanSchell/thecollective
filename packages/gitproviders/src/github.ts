import { request, GitHostError } from "./http.js";
import type { CommitStatus, GitCommit, GitHostConfig, GitRepo, GitHostProvider, OpenPrOptions, PrReview, PullRequest } from "./types.js";

const BASE = "https://api.github.com";

/** Base64-decode a UTF-8 string (GitHub's contents API returns base64 content). */
function decodeBase64(b64: string): string {
  if (typeof Buffer !== "undefined") return Buffer.from(b64, "base64").toString("utf8");
  return decodeURIComponent(Array.from(atob(b64)).map((c) => "%" + ("00" + c.charCodeAt(0).toString(16)).slice(-2)).join(""));
}

/** Encode each path segment so subdirectories stay as slashes. */
function encodePath(p: string): string {
  return p.split("/").map(encodeURIComponent).join("/");
}

export class GitHubProvider implements GitHostProvider {
  readonly kind = "github" as const;
  readonly defaultOwner?: string;
  private cfg: GitHostConfig;

  constructor(cfg: GitHostConfig) {
    this.cfg = cfg;
    this.defaultOwner = cfg.defaultOwner;
  }

  private owner() {
    return this.cfg.defaultOwner ?? "user";
  }

  async getPr(owner: string, repo: string, prNumber: number): Promise<PullRequest> {
    const data = await request(`${BASE}/repos/${owner}/${repo}/pulls/${prNumber}`, this.cfg.token);
    return {
      number: data.number, title: data.title, body: data.body,
      url: data.html_url, state: data.state, merged: data.merged === true,
      head: data.head?.ref ?? "", base: data.base?.ref ?? "",
      headSha: data.head?.sha, draft: data.draft,
      mergeable: data.mergeable === false ? false : undefined,
    };
  }

  async createRepo(opts: { name: string; description?: string; private?: boolean }): Promise<GitRepo> {
    const data = await request(`${BASE}/user/repos`, this.cfg.token, {
      method: "POST",
      body: JSON.stringify({ name: opts.name, description: opts.description, private: opts.private ?? false }),
    });
    return this.map(data);
  }

  /**
   * Authenticated push URL for the deterministic repo seed: GitHub requires a
   * username, so the fine-grained/app token rides as the conventional
   * "x-access-token" user with the token as password.
   */
  pushUrl(owner: string, repo: string): string {
    const host = this.cfg.baseUrl ?? "https://github.com";
    return host.replace("://", "://x-access-token:" + encodeURIComponent(this.cfg.token) + "@") + "/" + owner + "/" + repo + ".git";
  }

  async listRepos(opts?: { owner?: string }): Promise<GitRepo[]> {
    const owner = opts?.owner ?? this.owner();
    const data = await request(`${BASE}/users/${owner}/repos?per_page=100`, this.cfg.token);
    return (data as any[]).map((r) => this.map(r));
  }

  async getRepo(owner: string, name: string): Promise<GitRepo | undefined> {
    const data = await request(`${BASE}/repos/${owner}/${name}`, this.cfg.token);
    return this.map(data);
  }

  private map(r: any): GitRepo {
    return {
      name: r.name, owner: r.owner?.login ?? this.owner(), fullName: r.full_name,
      cloneUrl: r.clone_url, defaultBranch: r.default_branch ?? "main", createdAt: r.created_at,
    };
  }

  async openPr(owner: string, repo: string, opts: OpenPrOptions): Promise<PullRequest> {
    const data = await request(`${BASE}/repos/${owner}/${repo}/pulls`, this.cfg.token, {
      method: "POST",
      body: JSON.stringify({ head: opts.head, base: opts.base, title: opts.title, body: opts.body ?? "", draft: opts.draft ?? false }),
    });
    return {
      number: data.number, title: data.title, body: data.body,
      url: data.html_url, state: data.state,
      head: data.head?.ref ?? opts.head, base: data.base?.ref ?? opts.base,
      headSha: data.head?.sha, draft: data.draft,
    };
  }

  async listPrs(owner: string, repo: string, opts?: { state?: "open" | "closed" | "all" }): Promise<PullRequest[]> {
    const state = opts?.state ?? "open";
    const data = await request(`${BASE}/repos/${owner}/${repo}/pulls?state=${state}&per_page=50`, this.cfg.token);
    return (Array.isArray(data) ? data : []).map((p: any) => ({
      number: p.number, title: p.title, body: p.body,
      url: p.html_url, state: p.state,
      head: p.head?.ref ?? "", base: p.base?.ref ?? "",
      headSha: p.head?.sha, draft: p.draft,
    }));
  }

  async mergePr(owner: string, repo: string, prNumber: number): Promise<PullRequest> {
    const data = await request(`${BASE}/repos/${owner}/${repo}/pulls/${prNumber}/merge`, this.cfg.token, {
      method: "PUT",
      body: JSON.stringify({ merge_method: "merge" }),
    });
    return {
      number: data.number ?? prNumber, title: data.title ?? "", body: data.body,
      url: data.html_url ?? "", state: "merged", merged: true,
      head: data.head?.ref ?? "", base: data.base?.ref ?? "",
      headSha: data.head?.sha ?? data.sha,
    };
  }

  /** List recent commits on the repo's default branch (git log for the architect's duplicate check). */
  async listCommits(owner: string, repo: string, opts: { limit?: number } = {}): Promise<GitCommit[]> {
    const limit = opts.limit ?? 50;
    // GET /repos/{owner}/{repo}/commits returns commits on the default branch,
    // newest first, each with .sha and .commit.{message,author,committer}.
    const data = await request(`${BASE}/repos/${owner}/${repo}/commits?per_page=${limit}`, this.cfg.token);
    return (Array.isArray(data) ? data : []).map((c: any) => ({
      sha: c.sha ?? "",
      message: c.commit?.message ?? "",
      author: c.commit?.author?.name ?? c.author?.login ?? "",
      date: c.commit?.author?.date ? Date.parse(c.commit.author.date) : Date.now(),
      url: c.html_url,
    }));
  }

  /** Read a file from the default branch via the contents API (base64). */
  async getFileContent(owner: string, repo: string, path: string): Promise<string | null> {
    try {
      const data = await request(`${BASE}/repos/${owner}/${repo}/contents/${encodePath(path)}`, this.cfg.token);
      if (data && typeof data.content === "string" && data.encoding === "base64") {
        return decodeBase64(data.content);
      }
      return null;
    } catch (e) {
      if (e instanceof GitHostError && /^404/.test(e.message)) return null;
      throw e;
    }
  }

  /** List tracked file paths on the default branch via the recursive tree API. */
  async listRepoFiles(owner: string, repo: string, opts: { limit?: number } = {}): Promise<string[]> {
    const limit = opts.limit ?? 500;
    try {
      const data = await request(`${BASE}/repos/${owner}/${repo}/git/trees/main?recursive=1`, this.cfg.token);
      if (!data || !Array.isArray(data.tree)) return [];
      return (data.tree as Array<{ type?: string; path?: string }>)
        .filter((e) => e.type === "blob" && typeof e.path === "string")
        .map((e) => e.path!)
        .slice(0, limit);
    } catch (e) {
      if (e instanceof GitHostError && /^404/.test(e.message)) return [];
      throw e;
    }
  }

  async closePr(owner: string, repo: string, prNumber: number): Promise<PullRequest> {
    const data = await request(`${BASE}/repos/${owner}/${repo}/pulls/${prNumber}`, this.cfg.token, {
      method: "PATCH",
      body: JSON.stringify({ state: "closed" }),
    });
    return {
      number: data.number ?? prNumber, title: data.title ?? "", body: data.body,
      url: data.html_url ?? "", state: data.state ?? "closed",
      head: data.head?.ref ?? "", base: data.base?.ref ?? "",
      headSha: data.head?.sha ?? data.sha,
    };
  }

  async getPrStatus(owner: string, repo: string, prNumber: number): Promise<CommitStatus> {
    const pr = await request(`${BASE}/repos/${owner}/${repo}/pulls/${prNumber}`, this.cfg.token);
    const sha = pr.head?.sha;
    if (!sha) return { state: "unknown", statuses: [] };
    const data = await request(`${BASE}/repos/${owner}/${repo}/commits/${sha}/status`, this.cfg.token);
    const statuses = (data.statuses ?? []).map((s: any) => ({
      context: s.context ?? "", state: s.state ?? "unknown",
      targetUrl: s.target_url, description: s.description,
    }));
    const state: CommitStatus["state"] = data.state === "success" ? "success"
      : data.state === "failure" ? "failure"
      : data.state === "error" ? "error"
      : data.state === "pending" ? "pending"
      : "unknown";
    return { state, statuses };
  }

  /** List formal reviews on a pull request, newest first (verdict + feedback). */
  async getPrReviews(owner: string, repo: string, prNumber: number): Promise<PrReview[]> {
    const data = await request(`${BASE}/repos/${owner}/${repo}/pulls/${prNumber}/reviews`, this.cfg.token);
    return (Array.isArray(data) ? data : []).map((r: any) => ({
      id: r.id ?? 0,
      state: r.state ?? "COMMENT",
      body: r.body ?? "",
      user: r.user?.login ?? r.user?.username ?? "",
      submittedAt: r.submitted_at ?? "",
      commitId: r.commit_id ?? undefined,
    })).sort((a: PrReview, b: PrReview) => (a.submittedAt < b.submittedAt ? 1 : a.submittedAt > b.submittedAt ? -1 : 0));
  }

  async reviewPr(owner: string, repo: string, prNumber: number, event: "APPROVED" | "REQUEST_CHANGES" | "COMMENT", body?: string): Promise<{ id: number; state: string; user: string }> {
    const reviewBody = body && body.trim() ? body : event === "APPROVED" ? "Approved." : event === "REQUEST_CHANGES" ? "Requested changes." : "Review comment.";
    const data = await request(`${BASE}/repos/${owner}/${repo}/pulls/${prNumber}/reviews`, this.cfg.token, {
      method: "POST",
      body: JSON.stringify({ event, body: reviewBody }),
    });
    return {
      id: data.id ?? 0,
      state: data.state ?? event,
      user: data.user?.login ?? "",
    };
  }
}