import { request, GitHostError } from "./http.js";
import type { CommitStatus, ForgejoIssue, GitCommit, GitHostConfig, GitRepo, GitHostProvider, IssueCreateOptions, IssueEditOptions, OpenPrOptions, PrReview, PullRequest } from "./types.js";

/** Base64-decode a UTF-8 string (Forgejo's contents API returns base64 content). */
function decodeBase64(b64: string): string {
  if (typeof Buffer !== "undefined") return Buffer.from(b64, "base64").toString("utf8");
  // Bun/edge fallback.
  return decodeURIComponent(Array.from(atob(b64)).map((c) => "%" + ("00" + c.charCodeAt(0).toString(16)).slice(-2)).join(""));
}

/** Encode each path segment so subdirectories stay as slashes. */
function encodePath(p: string): string {
  return p.split("/").map(encodeURIComponent).join("/");
}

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

  /**
   * Authenticated push URL (token as username — accepted by Forgejo/Gitea over
   * HTTP). Forgejo accepts the token alone as the basic-auth username with an
   * empty password, so no token-owner lookup is needed; the token is the secret
   * either way and is only used by the deterministic repo seed.
   */
  pushUrl(owner: string, repo: string): string {
    return this.base.replace("://", "://" + encodeURIComponent(this.cfg.token) + "@") + "/" + owner + "/" + repo + ".git";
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
      mergeable: data.mergeable === false ? false : undefined,
    };
  }

  /** List recent commits on the repo's default branch (git log for the architect's duplicate check). */
  async listCommits(owner: string, repo: string, opts: { limit?: number } = {}): Promise<GitCommit[]> {
    const limit = opts.limit ?? 50;
    // GET /api/v1/repos/{owner}/{repo}/commits returns commits on the default
    // branch, newest first, each with .sha and .commit.{message,author,committer}.
    const data = await request(this.repoPath(owner, repo) + `/commits?limit=${limit}`, this.cfg.token);
    return (Array.isArray(data) ? data : []).map((c: any) => ({
      sha: c.sha ?? c.node_id ?? "",
      message: c.commit?.message ?? "",
      author: c.commit?.author?.name ?? c.author?.login ?? "",
      date: c.commit?.author?.date ? Date.parse(c.commit.author.date) : (c.created_at ? Date.parse(c.created_at) : Date.now()),
      url: c.html_url,
    }));
  }

  /** Read a file from the default branch via the contents API (base64). */
  async getFileContent(owner: string, repo: string, path: string): Promise<string | null> {
    try {
      const data = await request(this.repoPath(owner, repo) + "/contents/" + encodePath(path), this.cfg.token);
      if (data && typeof data.content === "string" && data.encoding === "base64") {
        return decodeBase64(data.content);
      }
      return null;
    } catch (e) {
      if (e instanceof GitHostError && /^404/.test(e.message)) return null;
      throw e;
    }
  }

  /** List tracked file paths on the default branch via the recursive git tree API. */
  async listRepoFiles(owner: string, repo: string, opts: { limit?: number } = {}): Promise<string[]> {
    const limit = opts.limit ?? 500;
    for (const ref of ["main", "master"]) {
      try {
        const data = await request(this.repoPath(owner, repo) + "/git/trees/" + encodeURIComponent(ref) + "?recursive=true", this.cfg.token);
        if (!data || !Array.isArray(data.tree)) return [];
        return (data.tree as Array<{ type?: string; path?: string }>)
          .filter((e) => e.type === "blob" && typeof e.path === "string")
          .map((e) => e.path!)
          .slice(0, limit);
      } catch (e) {
        if (!(e instanceof GitHostError && /^404/.test(e.message))) throw e;
        // ref not found → try the next default-branch name
      }
    }
    return [];
  }

  async closePr(owner: string, repo: string, prNumber: number): Promise<PullRequest> {
    const data = await request(`${this.base}/api/v1/repos/${owner}/${repo}/pulls/${prNumber}`, this.cfg.token, {
      method: "PATCH",
      body: JSON.stringify({ state: "closed" }),
    });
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
      const reviews = await this.getPrReviews(owner, repo, prNumber);
      const latest = new Map<string, any>();
      for (const rv of reviews) {
        if (!rv.user) continue;
        // A review on an OLDER head is stale: the approval gate must reflect the
        // CURRENT code. After a rework push the stale APPROVED must not count —
        // the new head needs a fresh review (the reviewer re-verifies, then the
        // merge gate re-checks). Forgejo reviews carry the commit they target.
        if (rv.commitId && rv.commitId !== sha) continue;
        latest.set(rv.user, rv); // keep the newest review per reviewer
      }
      for (const rv of latest.values()) {
        if (rv.state === "APPROVED") { reviewState = "approved"; approvedBy.push(rv.user); }
        else if (rv.state === "REQUEST_CHANGES" && reviewState !== "approved") reviewState = "changes_requested";
      }
    } catch { /* review API may be unavailable; report none */ }
    return { state, statuses, reviewState, approvedBy };
  }

  /** List formal reviews on a pull request, newest first (verdict + feedback). */
  async getPrReviews(owner: string, repo: string, prNumber: number): Promise<PrReview[]> {
    const data = await request(this.repoPath(owner, repo) + "/pulls/" + prNumber + "/reviews", this.cfg.token);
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
    // Forgejo rejects reviews with an EMPTY body ("review event requires a body").
    // Fall back to a non-empty default so a body-less review call still lands.
    const reviewBody = body && body.trim() ? body : event === "APPROVED" ? "Approved." : event === "REQUEST_CHANGES" ? "Requested changes." : "Review comment.";
    const data = await request(this.repoPath(owner, repo) + "/pulls/" + prNumber + "/reviews", this.cfg.token, {
      method: "POST",
      body: JSON.stringify({ event, body: reviewBody }),
    });
    return {
      id: data.id ?? 0,
      state: data.state ?? event,
      user: data.user?.login ?? data.user?.username ?? "",
    };
  }

  // --- Issues (canonical work store, Spec 07) -------------------------------

  /**
   * Map a raw Forgejo/Gitea issue payload to the canonical ForgejoIssue shape
   * the mirror consumes. Forgejo uses ISO-8601 timestamps and a "YYYY-MM-DD"
   * due_date string; we normalize everything to ms-since-epoch (or null).
   */
  private toIssue(raw: any): ForgejoIssue {
    return {
      number: raw.number,
      title: raw.title,
      body: raw.body ?? "",
      state: raw.state === "closed" ? "closed" : "open",
      labels: (raw.labels ?? []).map((l: any) => l.name).filter((x: any): x is string => typeof x === "string"),
      assignees: (raw.assignees ?? []).map((a: any) => a.login ?? a.username).filter((x: any): x is string => typeof x === "string"),
      dueDate: raw.due_date ? Date.parse(raw.due_date + "T00:00:00Z") || null : null,
      milestoneId: raw.milestone?.id ?? null,
      milestoneTitle: raw.milestone?.title ?? null,
      comments: raw.comments ?? 0,
      htmlUrl: raw.html_url ?? "",
      createdAt: raw.created_at ? Date.parse(raw.created_at) : Date.now(),
      updatedAt: raw.updated_at ? Date.parse(raw.updated_at) : Date.now(),
    };
  }

  /** List issues, optionally filtered by state and incrementally since a time. */
  async listIssues(owner: string, repo: string, opts: { state?: "open" | "closed" | "all"; since?: string | number; limit?: number } = {}): Promise<ForgejoIssue[]> {
    const state = opts.state ?? "open";
    const limit = opts.limit ?? 100;
    const params = new URLSearchParams({ state, limit: String(limit), page: "1" });
    if (opts.since != null) {
      // Forgejo accepts an RFC-3339 timestamp for the `since` filter.
      const t = typeof opts.since === "number" ? new Date(opts.since).toISOString() : opts.since;
      params.set("since", t);
    }
    const data = await request(`${this.repoPath(owner, repo)}/issues?${params.toString()}`, this.cfg.token);
    return (Array.isArray(data) ? data : []).map((i: any) => this.toIssue(i));
  }

  /** Fetch a single issue by its index (number) within the repo. */
  async getIssue(owner: string, repo: string, index: number): Promise<ForgejoIssue | undefined> {
    const data = await request(`${this.repoPath(owner, repo)}/issues/${index}`, this.cfg.token);
    return data ? this.toIssue(data) : undefined;
  }

  /** Create a Forgejo issue; sets labels/deadline when provided (write-through). */
  async createIssue(owner: string, repo: string, opts: IssueCreateOptions): Promise<ForgejoIssue> {
    const body: Record<string, unknown> = { title: opts.title, body: opts.body ?? "" };
    if (opts.assignees?.length) body.assignees = opts.assignees;
    if (opts.labels?.length) body.labels = opts.labels;
    const data = await request(`${this.repoPath(owner, repo)}/issues`, this.cfg.token, { method: "POST", body: JSON.stringify(body) });
    const issue = this.toIssue(data);
    if (opts.dueDate != null) {
      await this.setIssueDeadline(owner, repo, issue.number, opts.dueDate);
    }
    return (await this.getIssue(owner, repo, issue.number)) ?? issue;
  }

  /** Edit an issue's title/body/state (write-through). */
  async editIssue(owner: string, repo: string, index: number, opts: IssueEditOptions): Promise<ForgejoIssue> {
    const body: Record<string, unknown> = {};
    if (opts.title !== undefined) body.title = opts.title;
    if (opts.body !== undefined) body.body = opts.body;
    if (opts.state !== undefined) body.state = opts.state;
    await request(`${this.repoPath(owner, repo)}/issues/${index}`, this.cfg.token, { method: "PATCH", body: JSON.stringify(body) });
    return (await this.getIssue(owner, repo, index))!;
  }

  /** Set an issue's labels to the given names (replaces the full set). */
  async setIssueLabels(owner: string, repo: string, index: number, labels: string[]): Promise<ForgejoIssue> {
    await request(`${this.repoPath(owner, repo)}/issues/${index}/labels`, this.cfg.token, {
      method: "PUT",
      body: JSON.stringify({ labels }),
    });
    return (await this.getIssue(owner, repo, index))!;
  }

  /** Set (or clear with null) an issue's due date via the deadline endpoint. */
  async setIssueDeadline(owner: string, repo: string, index: number, dueDate: number | null): Promise<ForgejoIssue> {
    const body = dueDate == null
      ? { due_date: "" }
      : { due_date: new Date(dueDate).toISOString().slice(0, 10) };
    await request(`${this.repoPath(owner, repo)}/issues/${index}/deadline`, this.cfg.token, {
      method: "POST",
      body: JSON.stringify(body),
    });
    return (await this.getIssue(owner, repo, index))!;
  }
}