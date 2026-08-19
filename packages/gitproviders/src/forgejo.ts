import { request } from "./http.js";
import type { CommitStatus, GitHostConfig, GitRepo, GitHostProvider, OpenPrOptions, PullRequest } from "./types.js";

/** Forgejo and Gitea share the same REST API. */
export class ForgejoProvider implements GitHostProvider {
  readonly kind = "forgejo" as const;
  readonly defaultOwner?: string;
  private base: string;
  private cfg: GitHostConfig;

  constructor(cfg: GitHostConfig) {
    this.cfg = cfg;
    this.defaultOwner = cfg.defaultOwner;
    this.base = (cfg.baseUrl ?? "https://git.example.com").replace(/\/$/, "");
  }

  private owner() {
    return this.cfg.defaultOwner ?? this.cfg.token.split(":").pop() ?? "user";
  }
  /** Base API path for a repo: {base}/api/v1/repos/{owner}/{repo}. */
  private repoPath(owner: string, repo: string): string {
    return this.base + "/api/v1/repos/" + owner + "/" + repo;
  }


  async createRepo(opts: { name: string; description?: string; private?: boolean }): Promise<GitRepo> {
    // Honor the configured default owner: create under an org when set, else the
    // authenticated user's own namespace.
    const path = this.cfg.defaultOwner
      ? `${this.base}/api/v1/orgs/${encodeURIComponent(this.cfg.defaultOwner)}/repos`
      : `${this.base}/api/v1/user/repos`;
    const data = await request(path, this.cfg.token, {
      method: "POST",
      body: JSON.stringify({ name: opts.name, description: opts.description, private: opts.private ?? false }),
    });
    return {
      name: data.name, owner: data.owner.login, fullName: data.full_name,
      cloneUrl: data.clone_url, defaultBranch: data.default_branch ?? "main",
      createdAt: data.created_at,
    };
  }

  async listRepos(opts?: { owner?: string }): Promise<GitRepo[]> {
    const owner = opts?.owner ?? this.owner();
    const data = await request(`${this.base}/api/v1/repos/search?q=&uid=0`, this.cfg.token);
    return (data.data ?? []).map((r: any) => ({
      name: r.name, owner: r.owner?.login ?? owner, fullName: r.full_name,
      cloneUrl: r.clone_url, defaultBranch: r.default_branch ?? "main", createdAt: r.created_at,
    }));
  }

  async getRepo(owner: string, name: string): Promise<GitRepo | undefined> {
    const data = await request(`${this.base}/api/v1/repos/${owner}/${name}`, this.cfg.token);
    return {
      name: data.name, owner: data.owner.login, fullName: data.full_name,
      cloneUrl: data.clone_url, defaultBranch: data.default_branch ?? "main", createdAt: data.created_at,
    };
  }

  async openPr(owner: string, repo: string, opts: OpenPrOptions): Promise<PullRequest> {
    const data = await request(`${this.base}/api/v1/repos/${owner}/${repo}/pulls`, this.cfg.token, {
      method: "POST",
      body: JSON.stringify({
        head: opts.head, base: opts.base, title: opts.title, body: opts.body ?? "",
        draft: opts.draft ?? false,
      }),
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
    const data = await request(`${this.base}/api/v1/repos/${owner}/${repo}/pulls?state=${state}&limit=50`, this.cfg.token);
    return (Array.isArray(data) ? data : []).map((p: any) => ({
      number: p.number, title: p.title, body: p.body,
      url: p.html_url, state: p.state,
      head: p.head?.ref ?? "", base: p.base?.ref ?? "",
      headSha: p.head?.sha, draft: p.draft,
    }));
  }

  async mergePr(owner: string, repo: string, prNumber: number): Promise<PullRequest> {
    // Forgejo returns 200 with an empty body (or 204) on merge — tolerate both.
    try {
      await request(`${this.base}/api/v1/repos/${owner}/${repo}/pulls/${prNumber}/merge`, this.cfg.token, {
        method: "POST",
        body: JSON.stringify({ Do: "merge" }),
      });
    } catch (e) {
      // a non-JSON/empty body should not be treated as a merge failure
      if (!(e instanceof Error && e.message.includes("JSON"))) throw e;
    }
    return this.getPr(owner, repo, prNumber);
  }

  async getPr(owner: string, repo: string, prNumber: number): Promise<PullRequest> {
    const data = await request(`${this.base}/api/v1/repos/${owner}/${repo}/pulls/${prNumber}`, this.cfg.token);
    return {
      number: data.number, title: data.title, body: data.body,
      url: data.html_url, state: data.state, merged: data.merged === true,
      head: data.head?.ref ?? "", base: data.base?.ref ?? "",
      headSha: data.head?.sha, draft: data.draft,
    };
  }

  async getPrStatus(owner: string, repo: string, prNumber: number): Promise<CommitStatus> {
    // Resolve the PR's head SHA, then query the combined commit status.
    const pr = await request(this.repoPath(owner, repo) + "/pulls/" + prNumber, this.cfg.token);
    const sha = pr.head?.sha;
    if (!sha) return { state: "unknown", statuses: [], reviewState: "none", approvedBy: [] };
    const data = await request(this.repoPath(owner, repo) + "/commits/" + sha + "/status", this.cfg.token);
    const statuses = (data.statuses ?? []).map((s: any) => ({
      context: s.context ?? "", state: s.state ?? "unknown",
      targetUrl: s.target_url, description: s.description,
    }));
    const state: CommitStatus["state"] = data.state === "success" ? "success"
      : data.state === "failure" ? "failure"
      : data.state === "error" ? "error"
      : data.state === "pending" ? "pending"
      : "unknown";
    // Formal review state: the approval gate the manager checks before merging.
    // Latest review per reviewer wins (Forgejo returns reviews newest-first).
    let reviewState: CommitStatus["reviewState"] = "none";
    const approvedBy: string[] = [];
    try {
      const reviews = await request(this.repoPath(owner, repo) + "/pulls/" + prNumber + "/reviews", this.cfg.token);
      const latest = new Map<string, any>();
      for (const rv of Array.isArray(reviews) ? reviews : []) {
        const user = rv.user?.login ?? rv.user?.username;
        if (!user) continue;
        latest.set(user, rv); // keep the newest review per reviewer
      }
      for (const rv of latest.values()) {
        if (rv.state === "APPROVED") { reviewState = "approved"; approvedBy.push(rv.user?.login ?? rv.user?.username); }
        else if (rv.state === "REQUEST_CHANGES" && reviewState !== "approved") reviewState = "changes_requested";
      }
    } catch { /* review API may be unavailable; report none */ }
    return { state, statuses, reviewState, approvedBy };
  }

  async reviewPr(owner: string, repo: string, prNumber: number, event: "APPROVED" | "REQUEST_CHANGES" | "COMMENT", body?: string): Promise<{ id: number; state: string; user: string }> {
    const data = await request(this.repoPath(owner, repo) + "/pulls/" + prNumber + "/reviews", this.cfg.token, {
      method: "POST",
      body: JSON.stringify({ event, body: body ?? "" }),
    });
    return {
      id: data.id ?? 0,
      state: data.state ?? event,
      user: data.user?.login ?? data.user?.username ?? "",
    };
  }
}