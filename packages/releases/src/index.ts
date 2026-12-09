import type { Db, Release, ReleaseReadiness, ReleaseStatus, ActivityActor } from "@collective/core";
import { logActivity, SYSTEM_ACTOR } from "@collective/core";
import { getIssue, listIssues, updateIssue } from "@collective/issues";
import type { PullRequest } from "@collective/gitproviders";
import { parseCommitType, type ChangelogEntry } from "./changelog.js";

export * from "./changelog.js";

/**
 * Releases (Spec 06): a named group of issues that ship together, with a
 * lifecycle (draft -> ready -> deploying -> deployed / rolled_back) and
 * COMPUTABLE readiness — a release is ready when every issue in it is done.
 *
 * Deployment is a deterministic deploy-runner (no LLM in the critical path);
 * this package owns the release data + readiness state machine and exposes the
 * guarded transitions the API / release role call.
 */

const RELEASE_STATUSES: ReleaseStatus[] = ["draft", "ready", "deploying", "deployed", "rolled_back"];

interface ReleaseRow {
  id: number; project_id: number | null; name: string; description: string;
  status: string; created_at: number; deployed_at: number | null;
}

function rowToRelease(row: ReleaseRow): Release {
  return {
    id: row.id, project_id: row.project_id, name: row.name, description: row.description,
    status: normalizeStatus(row.status),
    created_at: row.created_at, deployed_at: row.deployed_at ?? null,
  };
}

function normalizeStatus(s: string): ReleaseStatus {
  return (RELEASE_STATUSES as string[]).includes(s) ? s as ReleaseStatus : "draft";
}

export function listReleases(db: Db, opts: { projectId?: number; status?: ReleaseStatus } = {}): Release[] {
  const where: string[] = [];
  const params: unknown[] = [];
  if (opts.projectId != null) { where.push("project_id = ?"); params.push(opts.projectId); }
  if (opts.status != null) { where.push("status = ?"); params.push(opts.status); }
  const sql = "SELECT * FROM releases" + (where.length ? " WHERE " + where.join(" AND ") : "") + " ORDER BY created_at DESC";
  return db.query<ReleaseRow>(sql, ...params).map(rowToRelease);
}

export function getRelease(db: Db, id: number): Release | undefined {
  const row = db.get<ReleaseRow>("SELECT * FROM releases WHERE id = ?", id);
  return row ? rowToRelease(row) : undefined;
}

export function createRelease(
  db: Db,
  opts: { projectId?: number; name: string; description?: string },
  actor?: ActivityActor,
): Release {
  const { lastInsertRowid } = db.run(
    "INSERT INTO releases (project_id, name, description, status, created_at) VALUES (?, ?, ?, 'draft', ?)",
    opts.projectId ?? null, opts.name, opts.description ?? "", Date.now(),
  );
  const release = getRelease(db, lastInsertRowid)!;
  logActivity(db, {
    ...(actor ?? SYSTEM_ACTOR), action: "release.created",
    summary: `created release "${release.name}"`,
    projectId: release.project_id,
  });
  return release;
}

/**
 * Generic release update (name/description/status). Only the provided fields
 * change. Status changes are validated against the lifecycle below.
 */
export function updateRelease(
  db: Db,
  id: number,
  patch: { name?: string; description?: string; status?: ReleaseStatus },
  actor?: ActivityActor,
): Release | undefined {
  const cur = getRelease(db, id);
  if (!cur) return undefined;
  const nextStatus = patch.status ?? cur.status;
  const sets: string[] = [];
  const params: unknown[] = [];
  if (patch.name !== undefined) { sets.push("name = ?"); params.push(patch.name); }
  if (patch.description !== undefined) { sets.push("description = ?"); params.push(patch.description); }
  if (patch.status !== undefined) {
    assertTransition(cur.status, nextStatus);
    sets.push("status = ?");
    params.push(nextStatus);
    if (nextStatus === "deployed") { sets.push("deployed_at = ?"); params.push(Date.now()); }
  }
  if (sets.length === 0) return cur;
  params.push(id);
  db.run("UPDATE releases SET " + sets.join(", ") + " WHERE id = ?", ...params);
  const release = getRelease(db, id)!;
  // Release lifecycle transition (draft -> ready -> deploying -> deployed / rolled_back).
  if (patch.status !== undefined && patch.status !== cur.status) {
    logActivity(db, {
      ...(actor ?? SYSTEM_ACTOR), action: "release.stage_changed",
      summary: `release "${cur.name}" moved ${cur.status} -> ${patch.status}`,
      projectId: release.project_id,
    });
  }
  return release;
}

/**
 * Assign an issue to a release (release_id). Passing null removes it. An issue
 * can belong to at most one release.
 */
export function setIssueRelease(db: Db, issueId: number, releaseId: number | null): ReturnType<typeof updateIssue> {
  return updateIssue(db, issueId, { releaseId });
}

/** Minimal git-host PR reader the changelog fetch depends on. */
export interface GitPrClient {
  getPr(input: { owner?: string; repo?: string; prNumber: number }): Promise<PullRequest>;
}

export interface ChangelogResult {
  /** Merged-PR entries for the release's issues (deterministic order). */
  entries: ChangelogEntry[];
  /** True when at least one issue's PR was actually fetched from the git host. */
  fetched: boolean;
  /** Best-effort diagnostics (unfetched issues / failed lookups). Never fatal. */
  errors: string[];
}

/**
 * Compile the merged PRs that implemented the release's issues (issue #190).
 * For every issue in the release with a PR back-link, fetch the PR from the git
 * host and keep it only if it was actually merged. Deterministic: derived purely
 * from merged-PR data, no manual entry. `git` may be null when no host is
 * configured — issues with PRs are then reported as errors and skipped.
 */
export async function releaseChangelogEntries(
  db: Db,
  releaseId: number,
  git: GitPrClient | null,
): Promise<ChangelogResult> {
  const issues = releaseIssues(db, releaseId);
  const entries: ChangelogEntry[] = [];
  const errors: string[] = [];
  let fetched = false;
  for (const issue of issues) {
    if (issue.pr_number == null) continue; // no merged PR for this issue
    if (!git) {
      errors.push(`issue #${issue.id} has PR #${issue.pr_number} but no git host is configured`);
      continue;
    }
    const repo = issue.pr_repo;
    if (!repo) {
      errors.push(`issue #${issue.id} has PR #${issue.pr_number} but no repo back-link`);
      continue;
    }
    const [owner, name] = repo.split("/", 2);
    if (!owner || !name) {
      errors.push(`issue #${issue.id}: invalid pr_repo "${repo}"`);
      continue;
    }
    try {
      const pr = await git.getPr({ owner, repo: name, prNumber: issue.pr_number });
      fetched = true;
      if (!pr.merged) continue; // only merged PRs land in the changelog
      const parsed = parseCommitType(pr.title);
      entries.push({
        type: parsed.type,
        cleanTitle: parsed.cleanTitle,
        title: pr.title,
        issueId: issue.id,
        prNumber: pr.number,
        prUrl: pr.url,
        body: pr.body,
      });
    } catch (e) {
      errors.push(`issue #${issue.id}: failed to fetch PR #${issue.pr_number}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  entries.sort((a, b) => a.issueId - b.issueId);
  return { entries, fetched, errors };
}

/** Issues grouped into a release. */
export function releaseIssues(db: Db, id: number): ReturnType<typeof listIssues> {
  // Query the release's rows directly (release_id index) instead of selecting
  // every issue and filtering in JS. Readiness runs per release from the
  // dashboard's pending-work sweep, so the old all-issues filter was O(releases
  // × issues) and blocked the API for ~70s on the production board.
  return listIssues(db, { releaseId: id });
}

export interface ReadinessOpts {
  /** External CI signal (default branch green). Defaults to true when unknown. */
  ciGreen?: boolean;
}

/**
 * Computed (never stored) readiness: a release is ready when every issue in it
 * is done AND the default-branch CI is green. The caller (API) supplies the CI
 * signal via git; the pure-DB default assumes CI is green so the state machine
 * is testable without a git host.
 */
export function releaseReadiness(db: Db, id: number, opts: ReadinessOpts = {}): ReleaseReadiness {
  const release = getRelease(db, id);
  const issues = releaseIssues(db, id);
  // 'done' OR 'deploy' counts as ready-to-ship: the deploy lane holds merged
  // work awaiting deployment, so a release whose issues are all merged (or
  // already done) is shippable.
  const done = issues.filter((i) => i.status === "done" || i.status === "deploy").length;
  const total = issues.length;
  const allDone = total > 0 && done === total;
  const ciGreen = opts.ciGreen !== false;
  return {
    releaseId: id,
    status: release?.status ?? "draft",
    issues,
    done,
    total,
    allDone,
    ciGreen,
    ready: allDone && ciGreen,
  };
}

/**
 * Guarded transition matrix for the release lifecycle. Deploying is the only
 * terminal-ish entry guarded by readiness (see triggerDeploy).
 */
function assertTransition(from: ReleaseStatus, to: ReleaseStatus): void {
  const allowed: Record<ReleaseStatus, ReleaseStatus[]> = {
    draft: ["ready", "deploying", "deployed", "rolled_back"],
    ready: ["deploying", "deployed", "rolled_back", "draft"],
    deploying: ["deployed", "rolled_back"],
    deployed: ["rolled_back"],
    rolled_back: ["ready", "draft"],
  };
  if (!allowed[from].includes(to)) {
    throw new Error(`invalid release transition: ${from} -> ${to}`);
  }
}

/**
 * Mark a draft release ready (all issues merged/done + CI green). No-op unless ready.
 * Returns the release, or undefined if it is not ready yet.
 */
export function markReady(db: Db, id: number, opts: ReadinessOpts = {}): Release | undefined {
  const r = releaseReadiness(db, id, opts);
  if (!r.ready) return undefined;
  return updateRelease(db, id, { status: "ready" });
}

/**
 * Trigger the deploy: validates readiness, moves the release to 'deploying'
 * (the deterministic deploy-runner picks it up from there). Throws when the
 * release is not ready.
 */
export function triggerDeploy(db: Db, id: number, opts: ReadinessOpts = {}): Release {
  const r = releaseReadiness(db, id, opts);
  if (!r.ready) {
    throw new Error(
      `release #${id} is not ready to deploy: ${r.done}/${r.total} issues done` +
      (r.total === 0 ? " (no issues in the release)" : "") +
      (r.ciGreen ? "" : " and default-branch CI is not green"),
    );
  }
  const cur = getRelease(db, id);
  if (cur?.status === "deploying" || cur?.status === "deployed") {
    throw new Error(`release #${id} is already ${cur.status}`);
  }
  return updateRelease(db, id, { status: "deploying" })!;
}
