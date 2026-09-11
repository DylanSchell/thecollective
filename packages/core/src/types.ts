export interface User {
  id: number; name: string; email: string | null; role: string; kind: "human" | "agent"; created_at: number;
}
export interface Channel {
  id: number; name: string; kind: "team" | "direct"; created_at: number;
}
export interface Message {
  id: number; channel_id: number; author_id: number; body: string;
  thread_root_id: number | null; mentions: string[]; created_at: number;
}
export interface Idea {
  id: number; title: string; description: string; submitted_by: number | null;
  status: string; created_at: number;
}
/** A previously-rejected idea (recorded when its describing issue was deleted) so
 * the architect does not re-suggest it. See the rejected_ideas table. */
export interface RejectedIdea {
  id: number;
  project_id: number | null;
  title: string;
  description: string | null;
  source_issue_id: number | null;
  reason: string | null;
  rejected_by: string | null;
  created_at: number;
}
export interface Project {
  id: number; name: string; description: string; status: string;
  owner_id: number | null; idea_id: number | null;
  git_host: string | null; git_repo: string | null;
  deployable: boolean;
  deploy_port: number | null;
  /** Environment variables passed to the deployed container's docker run (key -> value). */
  env_vars: Record<string, string>;
  created_at: number; updated_at: number;
}
export interface Issue {
  id: number; project_id: number | null; title: string; description: string;
  status: string; priority: string; assignee_id: number | null;
  labels: string[]; due_date: number | null;
  position: number;
  release_id: number | null;
  spec: string | null;
  spec_rank: "junior" | "senior" | null;
  // Issue #517: architect-authored spec-file handoff. When the architect writes
  // the ticket's spec FILE into specs/ on a feature branch and pushes it, it
  // records that branch (spec_branch) and the committed file path (spec_file) on
  // the issue. The developer is then dispatched against that existing branch and
  // instructed NOT to re-write the spec file (it already exists there) — so its
  // context holds the spec once. Null spec_branch ⇒ no architect branch ⇒ the
  // developer writes the spec itself (legacy behavior, unchanged).
  spec_branch: string | null;
  spec_file: string | null;
  claimed_by: string | null; // identity email of the worker that CLAIMED this item (the live worker, not the assignee)
  ci_error: string | null; // deterministic CI-failure note (set by the merge sweep on a red build; cleared when the PR is green again)
  // Back-link to the open pull request for this issue (set by open_pr / the merge sweep).
  pr_number: number | null;
  pr_repo: string | null; // full repo name e.g. "thecollective/horse-tinder"
  // Derived PR link, computed for review-lane issues by the board API so the
  // web UI can render a clickable "view pull request" link (null when none).
  prUrl?: string | null;
  created_at: number; updated_at: number;
  // Soft-delete marker (issue #202): set when an operator removes the issue.
  // Soft-deleted issues are hidden from all reads/board by default so they can
  // be restored and the activity feed / release history still resolve the id.
  deleted_at: number | null;
  /** Who soft-deleted the issue (identity email), recorded for the Deleted view. */
  deleted_by: string | null;
}
export type IssueStatus = "backlog" | "todo" | "in_progress" | "review" | "deploy" | "done";
export type IssuePriority = "low" | "medium" | "high" | "urgent";
export type Role =
  | "manager" | "architect" | "developer"
  | "marketing" | "documentation" | "support" | "junior"
  | "release";
export type ProjectStatus = "idea" | "spec" | "in_progress" | "shipped";
export type ReleaseStatus = "draft" | "ready" | "deploying" | "deployed" | "rolled_back";
export interface Release {
  id: number; project_id: number | null; name: string; description: string;
  status: ReleaseStatus;
  created_at: number; deployed_at: number | null;
}
export interface ReleaseReadiness {
  releaseId: number;
  status: ReleaseStatus;
  issues: Issue[];
  done: number;
  total: number;
  allDone: boolean;
  ciGreen: boolean;
  ready: boolean;
}
export interface SessionRow {
  id: number; identity: string; role: string; status: "active" | "ended";
  started_at: number; ended_at: number | null;
  last_seen_at?: number | null;
  /** Whether the session has a recorded pi trace available for rendering. */
  has_trace: boolean;
}
export interface Activity {
  id: number; actor_id: number; actor_email: string | null; actor_role: string;
  action: string; summary: string;
  /** Target project (project-scoped entries; resolved from the issue when not set). */
  project_id: number | null;
  /** Target issue (issue-scoped entries). */
  issue_id: number | null;
  created_at: number;
}

/** Who performed an activity-logged transition (a user, an agent, or the system). */
export interface ActivityActor {
  actorId: number;
  actorEmail?: string | null;
  actorRole?: string | null;
}
