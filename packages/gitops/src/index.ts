import { execFile } from "node:child_process";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createGitHostProvider, type GitHostProvider, type PullRequest, type GitRepo } from "@collective/gitproviders";

/**
 * gitops: run local git operations against a working tree and turn them into
 * pull requests on the configured git host. This is how agents submit code
 * changes for review instead of writing directly to main.
 */

export interface SubmitChangeInput {
  /** Conventional commit message, e.g. "feat: add git tool surface". */
  commitMessage: string;
  /** PR title (defaults to the commit message). */
  title?: string;
  /** PR body / description. */
  body?: string;
  /** Base branch to branch from and target in the PR (default "main"). */
  base?: string;
  /** Explicit branch name. Defaults to a slug derived from the commit message. */
  branch?: string;
  /** Repo owner (defaults to provider defaultOwner or git remote owner). */
  owner?: string;
  /** Repo name (defaults to the git remote repo name). */
  repo?: string;
  /** Optional issue number(s) to reference in the PR body. */
  issues?: number[];
  /** Committer identity used for the commit (name/email). Defaults to "Collective Agent". */
  author?: { name: string; email: string };
}

export interface SubmitChangeResult {
  branch: string;
  commit: string;
  pr: PullRequest;
}

export interface ListPrsInput {
  owner?: string;
  repo?: string;
  state?: "open" | "closed" | "all";
}

export interface OpenPrInput {
  /** Source branch (already pushed to the remote). */
  head: string;
  /** Target branch (default "main"). */
  base?: string;
  title: string;
  body?: string;
  draft?: boolean;
  /** Repo owner (defaults to provider defaultOwner or git remote owner). */
  owner?: string;
  /** Repo name (defaults to the git remote repo name). */
  repo?: string;
}

export interface PrStatusInput {
  owner?: string;
  repo?: string;
  prNumber: number;
}

/**
 * Build the seed README for a freshly provisioned repo: the project's display
 * name as the H1 and the initial project description underneath. Pure, so it
 * can be unit tested.
 */
export function buildSeedReadme(title: string, description?: string): string {
  const desc = description?.trim();
  return desc ? `# ${title.trim()}\n\n${desc}\n` : `# ${title.trim()}\n`;
}

/**
 * Deterministic repo seed (no LLM): give a newly created EMPTY repo a `main`
 * branch with an initial commit containing a README.md (project name + initial
 * description). Without this, a fresh repo has no base branch at all — the
 * PR discipline forbids agents pushing to main, so the first dev agent cannot
 * open a PR against a non-existent main (observed on the AIPedia seed: the dev
 * committed on a feature branch but could not establish the base branch).
 *
 * Runs in its own throwaway temp dir (never the agent workspace), so the
 * workspace's pre-push hook (which blocks refs/heads/main) does not apply —
 * this is deterministic infrastructure, the same class as the deploy-runner.
 * Uses the provider's authenticated push URL (token embedded).
 */
export function seedEmptyRepo(
  repo: Pick<GitRepo, "owner" | "name">,
  pushUrl: string,
  opts: { title: string; description?: string; author?: { name: string; email: string } },
): void {
  const dir = mkdtempSync(join(tmpdir(), "collective-seed-"));
  const author = opts.author ?? { name: "The Collective", email: "thecollective@thecollective.local" };
  try {
    const run = (args: string[], cwd = dir) =>
      execFileSync("git", args, { cwd, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" });
    run(["init", "-q"]);
    run(["checkout", "-q", "-b", "main"]);
    writeFileSync(join(dir, "README.md"), buildSeedReadme(opts.title, opts.description));
    run(["add", "README.md"]);
    run(["-c", "user.name=" + author.name, "-c", "user.email=" + author.email, "commit", "-q", "-m", "chore: seed repository with initial project README"]);
    run(["remote", "add", "origin", pushUrl]);
    run(["push", "-q", "-u", "origin", "main"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
/** A git working directory plus the remote host used to open PRs. */
export class GitWorkspace {
  constructor(
    private readonly workdir: string,
    private readonly provider: GitHostProvider,
    private readonly defaultRepo?: string,
  ) {}

  /** Git host kind (forgejo | github). */
  get kind(): string { return this.provider.kind; }

  /** Run a git command, returning stdout trimmed. Throws with stderr on failure. */
  private git(args: string[]): Promise<string> {
    return new Promise((resolve, reject) => {
      execFile("git", args, { cwd: this.workdir }, (err, stdout, stderr) => {
        if (err) {
          reject(new Error((stderr || err.message).trim()));
        } else {
          resolve(stdout.trim());
        }
      });
    });
  }

  /** Owner/repo pair resolved from provider default, then the git remote. */
  private async resolveOwnerRepo(owner?: string, repo?: string): Promise<{ owner: string; repo: string }> {
    const remote = await this.git(["remote", "get-url", "origin"]).catch(() => "");
    // remote: http(s)://host[:port]/owner/repo(.git) or git@host:owner/repo.git
    const match = remote.match(/(?:^|[^\w\d])([^\/:.]+)\/([^\/]+?)(?:\.git)?$/);
    const remoteOwner = match?.[1] || undefined;
    const remoteRepo = match?.[2] || undefined;
    const defaultOwner = this.provider.defaultOwner;
    // Session-level default repo ("owner/name"): the API container has no git
    // remote, so a per-session default derived from the agent's claimed issue or
    // its review-lane item lets every PR tool resolve the right repo without the
    // model guessing (observed: archi's list_prs failed with 'could not
    // determine repo owner/name' because no owner/repo reached the provider).
    const [defOwner, defRepo] = this.defaultRepo ? this.defaultRepo.split("/", 2) : [undefined, undefined];
    const resolvedOwner = owner || remoteOwner || defOwner || defaultOwner || "";
    const resolvedRepo = repo || remoteRepo || defRepo || "";
    return {
      // For the current repo the git remote is authoritative; defaultOwner is
      // only a fallback for repos that don't exist locally yet.
      owner: resolvedOwner,
      repo: resolvedRepo,
    };
  }

  /** Slugify the conventional-commit type+subject into a branch name. */
  private branchNameFromCommit(message: string): string {
    const type = message.match(/^([a-z]+)(?:\([^)]+\))?:/)?.[1] ?? "change";
    const subject = (message.split(":")[1] ?? message)
      .toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
    const suffix = Date.now().toString(36);
    return `${type}/${subject || "change"}-${suffix}`;
  }

  /** Current branch name. */
  async currentBranch(): Promise<string> {
    return this.git(["branch", "--show-current"]);
  }

  /** True when the working tree is clean. */
  async isClean(): Promise<boolean> {
    return (await this.git(["status", "--porcelain"])) === "";
  }

  /**
   * Create a branch from base, commit all current changes, push, and open a PR.
   * Throws if there is nothing to commit.
   */
  async submitChange(input: SubmitChangeInput): Promise<SubmitChangeResult> {
    // submit_change commits the SERVER's working tree, which can sweep unrelated
    // local changes. It is only enabled explicitly (ENABLE_SERVER_SUBMIT=1); the
    // preferred path for agents is their own workspace + open_pr.
    if (process.env.ENABLE_SERVER_SUBMIT !== "1") {
      throw new Error(
        "submit_change is disabled: it commits the server's working tree. " +
        "Set ENABLE_SERVER_SUBMIT=1 to enable, or work in your own clone and use open_pr.",
      );
    }
    const base = input.base ?? "main";
    const branch = input.branch ?? this.branchNameFromCommit(input.commitMessage);
    const { owner, repo } = await this.resolveOwnerRepo(input.owner, input.repo);
    if (!owner || !repo) {
      throw new Error("could not determine repo owner/name from provider or git remote origin");
    }

    // Ensure we start from the base branch and have the latest.
    await this.git(["fetch", "origin"]);
    await this.git(["checkout", base]).catch(async () => {
      // local base may not exist yet (e.g. first run) — fall back to origin/base
      await this.git(["checkout", "-b", base, `origin/${base}`]);
    });
    // Create/reset the feature branch from base.
    await this.git(["checkout", "-B", branch, `origin/${base}`]);

    const dirty = (await this.git(["status", "--porcelain"])) !== "";
    if (!dirty) {
      // Nothing to commit on top of base — clean up the empty branch.
      await this.git(["checkout", base]).catch(() => undefined);
      throw new Error("no changes to submit — working tree is identical to " + base);
    }

    await this.git(["add", "-A"]);
    const author = input.author ?? { name: "Collective Agent", email: "agent@thecollective.local" };
    await this.git([
      "-c", "user.name=" + author.name,
      "-c", "user.email=" + author.email,
      "commit", "-m", input.commitMessage,
    ]);
    await this.git(["push", "-u", "origin", branch]);

    const body = input.body ?? "";
    const issueRefs = input.issues && input.issues.length > 0
      ? body + (body ? "\n\n" : "") + "Closes " + input.issues.map((n) => "#" + n).join(", ") + "."
      : body;

    const pr = await this.provider.openPr(owner, repo, {
      head: branch,
      base,
      title: input.title ?? input.commitMessage,
      body: issueRefs,
    });

    return { branch, commit: "", pr };
  }

  /**
   * Open a PR for an already-pushed branch — no checkout needed, purely the
   * git-host API. This is the tool an agent uses from its own workspace after
   * it cloned a repo, made changes, and pushed them locally.
   */
  async openPr(input: OpenPrInput): Promise<PullRequest> {
    const { owner, repo } = await this.resolveOwnerRepo(input.owner, input.repo);
    if (!owner || !repo) throw new Error("could not determine repo owner/name");
    return this.provider.openPr(owner, repo, {
      head: input.head,
      base: input.base ?? "main",
      title: input.title,
      body: input.body,
      draft: input.draft,
    });
  }

  async listPrs(input: ListPrsInput = {}): Promise<PullRequest[]> {
    const { owner, repo } = await this.resolveOwnerRepo(input.owner, input.repo);
    if (!owner || !repo) throw new Error("could not determine repo owner/name");
    return this.provider.listPrs(owner, repo, { state: input.state });
  }

  /** Recent commits on a repo's default branch (project git log) — lets the
   *  architect check what the project has already built before suggesting a
   *  new feature, so it avoids proposing an existing feature as a duplicate. */
  async listGitLog(input: { owner?: string; repo?: string; limit?: number }): Promise<import("@collective/gitproviders").GitCommit[]> {
    const { owner, repo } = await this.resolveOwnerRepo(input.owner, input.repo);
    if (!owner || !repo) throw new Error("could not determine repo owner/name");
    return this.provider.listCommits(owner, repo, { limit: input.limit });
  }

  async getPrStatus(input: PrStatusInput): Promise<import("@collective/gitproviders").CommitStatus> {
    const { owner, repo } = await this.resolveOwnerRepo(input.owner, input.repo);
    if (!owner || !repo) throw new Error("could not determine repo owner/name");
    return this.provider.getPrStatus(owner, repo, input.prNumber);
  }

  async getPr(input: { owner?: string; repo?: string; prNumber: number }): Promise<import("@collective/gitproviders").PullRequest> {
    const { owner, repo } = await this.resolveOwnerRepo(input.owner, input.repo);
    if (!owner || !repo) throw new Error("could not determine repo owner/name");
    return this.provider.getPr(owner, repo, input.prNumber);
  }

  /** Formal reviews on a PR, newest first (verdict + written feedback). The
   *  rework worker reads these to see exactly why REQUEST_CHANGES was issued. */
  async getPrReviews(input: { owner?: string; repo?: string; prNumber: number }): Promise<import("@collective/gitproviders").PrReview[]> {
    const { owner, repo } = await this.resolveOwnerRepo(input.owner, input.repo);
    if (!owner || !repo) throw new Error("could not determine repo owner/name");
    return this.provider.getPrReviews(owner, repo, input.prNumber);
  }

  async mergePr(input: { owner?: string; repo?: string; prNumber: number }): Promise<import("@collective/gitproviders").PullRequest> {
    const { owner, repo } = await this.resolveOwnerRepo(input.owner, input.repo);
    if (!owner || !repo) throw new Error("could not determine repo owner/name");
    return this.provider.mergePr(owner, repo, input.prNumber);
  }

  async closePr(input: { owner?: string; repo?: string; prNumber: number }): Promise<import("@collective/gitproviders").PullRequest> {
    const { owner, repo } = await this.resolveOwnerRepo(input.owner, input.repo);
    if (!owner || !repo) throw new Error("could not determine repo owner/name");
    return this.provider.closePr(owner, repo, input.prNumber);
  }

  /**
   * Stray-PR sweep (deterministic, no LLM): Forgejo auto-creates a PR for a
   * push landing on refs/pull/<n>/head (a phantom PR whose head ref IS the pull
   * ref — it has no backing feature branch and never registers a board
   * back-link; observed in the #90 rework loop: pebble's rework worker pushed
   * to pull refs, Forgejo opened phantom PRs #196/#197, and the real PR's head
   * never moved). Close every OPEN PR whose head ref is a pull ref, so the
   * pipeline never tracks a PR that cannot be pushed to. Real PRs (head = a
   * branch name) are never touched.
   */
  async closeStrayPrs(input: { owner?: string; repo?: string } = {}): Promise<number[]> {
    const { owner, repo } = await this.resolveOwnerRepo(input.owner, input.repo);
    if (!owner || !repo) throw new Error("could not determine repo owner/name");
    const prs = await this.provider.listPrs(owner, repo, { state: "open" });
    const strays = prs.filter((p) => p.head.startsWith("refs/pull/") || /^pull\/\d+\/head$/.test(p.head));
    const closed: number[] = [];
    for (const p of strays) {
      await this.provider.closePr(owner, repo, p.number);
      closed.push(p.number);
    }
    return closed;
  }

  async reviewPr(input: { owner?: string; repo?: string; prNumber: number; event: "APPROVED" | "REQUEST_CHANGES" | "COMMENT"; body?: string }): Promise<{ id: number; state: string; user: string }> {
    const { owner, repo } = await this.resolveOwnerRepo(input.owner, input.repo);
    if (!owner || !repo) throw new Error("could not determine repo owner/name");
    return this.provider.reviewPr(owner, repo, input.prNumber, input.event, input.body);
  }

  /** Provision a new repository on the git host (manager: project setup). */
  async createRepo(input: { name: string; description?: string; private?: boolean; owner?: string; readme?: { title?: string; description?: string } }): Promise<GitRepo> {
    const repo = await this.provider.createRepo({
      name: input.name,
      description: input.description,
      private: input.private ?? false,
      owner: input.owner,
    });
    // Deterministic seed: a freshly provisioned repo must have a main branch with
    // the initial README (project name + description) BEFORE any agent touches it
    // — otherwise the first dev cannot open a PR against a non-existent main.
    seedEmptyRepo(repo, this.provider.pushUrl(repo.owner, repo.name), {
      title: input.readme?.title ?? input.name,
      description: input.readme?.description ?? input.description,
    });
    return repo;
  }
}

/** Resolve the git repository root by walking up from a starting directory. */
export function resolveRepoRoot(start: string = process.cwd()): string {
  // stdio piped so a missing .git (e.g. the API container, which has no repo)
  // doesn't spam the parent's console with git's "fatal: not a git repository"
  // on every failed resolution — the caller catches the throw and falls back.
  return execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: start, stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
}

/**
 * Build a GitWorkspace from GIT_HOST_* environment variables, operating on the
 * repository root (or COLLECTIVE_REPO_DIR when set). Returns null when no git
 * host is configured.
 */
export function gitOpsFromEnv(env: NodeJS.ProcessEnv = process.env, opts: { token?: string; defaultRepo?: string } = {}): GitWorkspace | null {
  const kind = (env.GIT_HOST_KIND ?? "") as "forgejo" | "github";
  if (kind !== "forgejo" && kind !== "github") return null;
  const token = opts.token ?? env.GIT_HOST_TOKEN;
  if (!token) return null;
  const provider = createGitHostProvider({
    kind,
    baseUrl: env.GIT_HOST_BASE_URL,
    token,
    defaultOwner: env.GIT_HOST_DEFAULT_OWNER,
  });
  const repoDir = env.COLLECTIVE_REPO_DIR ?? (() => { try { return resolveRepoRoot(); } catch { return process.cwd(); } })();
  return new GitWorkspace(repoDir, provider, opts.defaultRepo);
}

/**
 * Build a GitWorkspace whose token comes from a per-identity tokens file
 * (FORGEJO_TOKENS_FILE — the mounted json map of identity -> token) instead of
 * GIT_HOST_TOKEN. This is the platform's deterministic fallback for its own
 * git ops: the tokens file is mounted via a BAKED default path in compose, so
 * it survives the runner's workspace-compose self-apply, while GIT_HOST_TOKEN
 * (interpolated from the host .env, which is gitignored and absent from the
 * workspace checkout) silently becomes empty on every runner-driven recreate.
 * Returns null when the file is missing/unparseable or the identity has no
 * token, or when GIT_HOST_KIND is not configured (mirrors gitOpsFromEnv).
 */
export function gitOpsFromTokensFile(tokensFile: string | undefined, env: NodeJS.ProcessEnv = process.env, identity = "devon"): GitWorkspace | null {
  if (!tokensFile) return null;
  try {
    const tokens = JSON.parse(readFileSync(tokensFile, "utf8")) as Record<string, string>;
    const token = tokens[identity];
    if (!token) return null;
    return gitOpsFromEnv(env, { token });
  } catch {
    return null;
  }
}
