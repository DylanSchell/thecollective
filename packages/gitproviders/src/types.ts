export type GitHostKind = "forgejo" | "github";

export interface GitRepo {
  name: string;
  owner: string;
  fullName: string;
  cloneUrl: string;
  defaultBranch: string;
  createdAt: string;
}

export interface PullRequest {
  number: number;
  title: string;
  body?: string;
  url: string;
  state: string;
  /** True when the PR has been merged. Hosts differ on `state` after a merge
   * (github: "merged"; forgejo: "closed" + merged=true), so callers MUST
   * check this flag, never `state === "merged"`. */
  merged?: boolean;
  /** False when the PR head conflicts with the target branch (host-computed).
   * Only a definitive false blocks; unknown/stale (null/undefined/true) never
   * does — the merge attempt stays the ground truth for those. */
  mergeable?: boolean;
  head: string;
  base: string;
  headSha?: string;
  draft?: boolean;
}

/** A single commit on a repo's default/main branch (for the architect's
 * git-log duplicate check before it suggests a new feature). */
export interface GitCommit {
  sha: string;
  message: string;
  /** Committer/author display name. */
  author: string;
  /** Commit date in ms-since-epoch. */
  date: number;
  url?: string;
}

/** Combined CI status of a commit (aggregates individual check/status runs). */
export interface CommitStatus {
  state: "success" | "failure" | "pending" | "error" | "unknown";
  statuses: Array<{ context: string; state: string; targetUrl?: string; description?: string }>;
  /** Formal pull-request review state (approval gate for merge). */
  reviewState?: "approved" | "changes_requested" | "none";
  /** Reviewers who formally approved, by username. */
  approvedBy?: string[];
}

/** A formal pull-request review (verdict + written feedback). */
export interface PrReview {
  id: number;
  /** APPROVED | REQUEST_CHANGES | COMMENT */
  state: string;
  /** The reviewer's written feedback (why changes were / were not requested). */
  body: string;
  /** Reviewer username/login. */
  user: string;
  /** ISO timestamp of the review submission. */
  submittedAt: string;
  /** Commit the review targeted (stale when != the PR head sha). */
  commitId?: string;
}

/** Canonical Forgejo/Gitea issue shape consumed by the Spec-07 mirror. */
export interface ForgejoIssue {
  /** Issue index (number) within the repo. */
  number: number;
  title: string;
  body: string;
  state: "open" | "closed";
  /** Label names (priority/labels live here). */
  labels: string[];
  /** Assignee logins. */
  assignees: string[];
  /** Due date in ms since epoch, or null when unset. */
  dueDate: number | null;
  milestoneId: number | null;
  milestoneTitle: string | null;
  comments: number;
  htmlUrl: string;
  createdAt: number;
  updatedAt: number;
}

export interface IssueCreateOptions {
  title: string;
  body?: string;
  labels?: string[];
  assignees?: string[];
  dueDate?: number | null;
}

export interface IssueEditOptions {
  title?: string;
  body?: string;
  state?: "open" | "closed";
}

export interface OpenPrOptions {
  head: string;      // source branch
  base: string;      // target branch (e.g. "main")
  title: string;
  body?: string;
  draft?: boolean;
}

export interface GitHostProvider {
  readonly kind: GitHostKind;
  /** Default owner (org/user) for repos referenced without an explicit owner. */
  readonly defaultOwner?: string;
  /** Create an empty repository and return its metadata. */
  createRepo(opts: { owner?: string; name: string; description?: string; private?: boolean }): Promise<GitRepo>;
  /**
   * Authenticated git push/clone URL for a repo (token embedded). Used by the
   * deterministic repo seed (README commit to main) — never exposed to agents.
   */
  pushUrl(owner: string, repo: string): string;
  listRepos(opts?: { owner?: string }): Promise<GitRepo[]>;
  getRepo(owner: string, name: string): Promise<GitRepo | undefined>;
  /** Open a pull request from head onto base. */
  openPr(owner: string, repo: string, opts: OpenPrOptions): Promise<PullRequest>;
  /** List pull requests for a repo, optionally filtered by state. */
  listPrs(owner: string, repo: string, opts?: { state?: "open" | "closed" | "all" }): Promise<PullRequest[]>;
  /** Fetch a single pull request (state + merged flag). */
  getPr(owner: string, repo: string, prNumber: number): Promise<PullRequest>;
  /** Combined CI status for the head commit of a pull request. */
  getPrStatus(owner: string, repo: string, prNumber: number): Promise<CommitStatus>;
  /**
   * List formal reviews on a pull request, newest first. Each carries the
   * verdict (APPROVED / REQUEST_CHANGES) and the reviewer's written feedback.
   * A rework worker reads this to see exactly why changes were requested.
   */
  getPrReviews(owner: string, repo: string, prNumber: number): Promise<PrReview[]>;
  /** Merge an open pull request (returns the merged PR). */
  mergePr(owner: string, repo: string, prNumber: number): Promise<PullRequest>;
  /** Close an open pull request without merging (e.g. a stray/phantom PR). */
  closePr(owner: string, repo: string, prNumber: number): Promise<PullRequest>;
  /**
   * List recent commits on a repo's default branch (the project's git log).
   * Used by the architect to check what the project has ALREADY built/shipped
   * before suggesting a new feature, so it does not propose something that
   * already exists in the codebase.
   */
  listCommits(owner: string, repo: string, opts?: { limit?: number }): Promise<GitCommit[]>;
  /**
   * Read a single file's UTF-8 text content from the repo's default branch.
   * Returns null when the file does not exist (404) or is binary/unreadable.
   * Used to derive a deployable app's expected env vars from its repo.
   */
  getFileContent(owner: string, repo: string, path: string): Promise<string | null>;
  /**
   * List tracked file paths on the repo's default branch (recursive). Returns
   * an empty array when the tree cannot be listed. Used for the source-scan
   * fallback of env-var derivation.
   */
  listRepoFiles(owner: string, repo: string, opts?: { limit?: number }): Promise<string[]>;
  /**
   * Submit a formal review on a pull request (approval gate). Event is one of
   * "APPROVED" | "REQUEST_CHANGES" | "COMMENT". Returns the created review.
   */
  reviewPr(owner: string, repo: string, prNumber: number, event: "APPROVED" | "REQUEST_CHANGES" | "COMMENT", body?: string): Promise<{ id: number; state: string; user: string }>;
}

export interface GitHostConfig {
  kind: GitHostKind;
  /** Base URL for self-hosted hosts (e.g. https://git.example.com). GitHub ignores this. */
  baseUrl?: string;
  /** API token / personal access token. */
  token: string;
  /** Default org/user owner for created repos. */
  defaultOwner?: string;
}
