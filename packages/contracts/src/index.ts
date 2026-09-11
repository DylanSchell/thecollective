import { z } from "zod";

// ---------- Chat ----------
export const ChannelSchema = z.object({
  id: z.number(), name: z.string(), kind: z.enum(["team", "direct"]), created_at: z.number(),
});
export const MessageSchema = z.object({
  id: z.number(), channel_id: z.number(), author_id: z.number(),
  body: z.string(), thread_root_id: z.number().nullable(),
  mentions: z.array(z.string()), created_at: z.number(),
});
export const CreateChannelInput = z.object({ name: z.string().min(1), kind: z.enum(["team", "direct"]).default("team") });
export const CreateMessageInput = z.object({
  channelId: z.number(), body: z.string().min(1), threadRootId: z.number().optional(),
});

// ---------- Ideas ----------
export const IdeaSchema = z.object({
  id: z.number(), title: z.string(), description: z.string(),
  submitted_by: z.number().nullable(), status: z.string(), created_at: z.number(),
});
export const CreateIdeaInput = z.object({ title: z.string().min(1), description: z.string().optional(), submittedBy: z.number().optional() });

// ---------- Projects ----------
export const ProjectSchema = z.object({
  id: z.number(), name: z.string(), description: z.string(),
  status: z.string(), owner_id: z.number().nullable(), idea_id: z.number().nullable(),
  git_host: z.string().nullable(), git_repo: z.string().nullable(),
  repo_url: z.string().nullable().optional(),
  deployable: z.boolean(),
  deploy_port: z.number().nullable(),
  env_vars: z.record(z.string(), z.string()),
  created_at: z.number(), updated_at: z.number(),
});
export const IssueSchema = z.object({
  id: z.number(), project_id: z.number().nullable(), title: z.string(), description: z.string(),
  status: z.enum(["backlog", "todo", "in_progress", "review", "deploy", "done"]), priority: z.enum(["low", "medium", "high", "urgent"]),
  assignee_id: z.number().nullable(), labels: z.array(z.string()), due_date: z.number().nullable(),
  release_id: z.number().nullable(),
  claimed_by: z.string().nullable(),
  spec: z.string().nullable(),
  spec_rank: z.enum(["junior", "senior"]).nullable(),
  // Issue #517: architect-authored spec-file handoff (branch + committed file
  // path). Null/absent ⇒ no architect branch ⇒ the developer writes the spec.
  spec_branch: z.string().nullable().optional(),
  spec_file: z.string().nullable().optional(),
  ci_error: z.string().nullable(),
  pr_number: z.number().nullable(),
  pr_repo: z.string().nullable(),
  prUrl: z.string().nullable().optional(),
  created_at: z.number(), updated_at: z.number(),
});
// Issue #338 — a soft-deleted issue as shown in the Deleted view: the issue
// row plus its prior lane (status preserved by soft delete) and when/who
// deleted it.
export const DeletedIssueSchema = IssueSchema.extend({
  deleted_at: z.number().nullable(),
  deleted_by: z.string().nullable(),
  priorLane: z.enum(["backlog", "todo", "in_progress", "review", "deploy", "done"]),
  deletedAt: z.number(),
});
export type DeletedIssueDto = z.infer<typeof DeletedIssueSchema>;

export const CreateIssueInput = z.object({
  projectId: z.number().optional(), title: z.string().min(1), description: z.string().optional(),
  priority: z.enum(["low", "medium", "high", "urgent"]).optional(),
  assigneeId: z.number().optional(),
  labels: z.array(z.string()).optional(), dueDate: z.number().optional(),
});
export const UpdateIssueInput = z.object({
  title: z.string().min(1).optional(),
  description: z.string().optional(),
  status: z.enum(["backlog", "todo", "in_progress", "review", "deploy", "done"]).optional(),
  priority: z.enum(["low", "medium", "high", "urgent"]).optional(),
  assigneeId: z.number().optional(),
  labels: z.array(z.string()).optional(), dueDate: z.number().nullable().optional(),
  releaseId: z.number().nullable().optional(),
  // Issue #517: architect spec-file handoff fields (record the branch + file).
  specBranch: z.string().nullable().optional(),
  specFile: z.string().nullable().optional(),
});
export const ReorderIssuesInput = z.object({
  status: z.enum(["backlog", "todo", "in_progress", "review", "deploy", "done"]),
  orderedIds: z.array(z.number()).min(1),
});
// Guarded import of issues from CSV/JSON (architect feature #367). The client
// sends the raw document text + its format; the server parses/validates it via
// the pure parseImport, then creates each valid row. projectId is the
// operator-chosen target project every imported issue lands in.
export const ImportIssuesInput = z.object({
  format: z.enum(["csv", "json"]),
  content: z.string(),
  projectId: z.number().optional(),
});
export const ImportIssueResultSchema = z.object({
  rowIndex: z.number(),
  title: z.string(),
  ok: z.boolean(),
  issueId: z.number().optional(),
  error: z.string().optional(),
});
export const ImportIssuesResultSchema = z.object({
  total: z.number(),
  created: z.number(),
  invalid: z.number(),
  results: z.array(ImportIssueResultSchema),
});
export type ImportIssuesResult = z.infer<typeof ImportIssuesResultSchema>;
// Issue #202: deleting a board item from any lane. The server refuses (ok:false)
// with a guard code when the issue has an open PR, is actively claimed, or sits
// in a not-yet-done release; not_found for a missing/already-deleted id. force
// is an authorized-operator escape hatch for exceptional cleanup. Kept a plain
// object (not a discriminated union) because the guard variants share the
// `ok: false` discriminator.
export const DeleteIssueResultSchema = z.object({
  ok: z.boolean(),
  id: z.number().optional(),
  title: z.string().optional(),
  code: z.enum(["not_found", "open_pr", "in_progress", "in_release"]).optional(),
  prNumber: z.number().optional(),
  claimedBy: z.string().optional(),
  releaseId: z.number().optional(),
  releaseStatus: z.string().optional(),
  error: z.string().optional(),
});
export type DeleteIssueResult = z.infer<typeof DeleteIssueResultSchema>;
export const EnvConfigSchema = z.object({
  configured: z.record(z.string(), z.string()),
  expected: z.array(z.object({
    key: z.string(),
    required: z.boolean(),
    description: z.string(),
    default: z.string(),
    source: z.string(),
    configured: z.boolean(),
    missing: z.boolean(),
  })),
  source: z.string().nullable(),
  emptyState: z.enum(["none", "scan-empty", "no-repo"]),
});

export const CreateProjectInput = z.object({
  name: z.string().min(1), description: z.string().optional(),
  ownerId: z.number().optional(), ideaId: z.number().optional(),
  gitHost: z.string().optional(), gitRepo: z.string().optional(),
  deployable: z.boolean().optional(),
  deployPort: z.number().optional(),
  envVars: z.record(z.string(), z.string()).optional(),
});
export const UpdateProjectInput = z.object({
  name: z.string().min(1).optional(), description: z.string().optional(),
  ownerId: z.number().nullable().optional(), ideaId: z.number().nullable().optional(),
  gitHost: z.string().nullable().optional(), gitRepo: z.string().nullable().optional(),
  deployable: z.boolean().optional(),
  deployPort: z.number().nullable().optional(),
  envVars: z.record(z.string(), z.string()).optional(),
  status: z.enum(["idea", "spec", "in_progress", "shipped"]).optional(),
});

export type ChannelDto = z.infer<typeof ChannelSchema>;
export type MessageDto = z.infer<typeof MessageSchema>;
export type IdeaDto = z.infer<typeof IdeaSchema>;
export type ProjectDto = z.infer<typeof ProjectSchema>;
export type EnvConfigDto = z.infer<typeof EnvConfigSchema>;
export type IssueDto = z.infer<typeof IssueSchema>;

// ---------- Releases (Spec 06) ----------
export const ReleaseSchema = z.object({
  id: z.number(), project_id: z.number().nullable(), name: z.string(), description: z.string(),
  status: z.enum(["draft", "ready", "deploying", "deployed", "rolled_back"]),
  created_at: z.number(), deployed_at: z.number().nullable(),
});
export const ReleaseReadinessSchema = z.object({
  releaseId: z.number(), status: z.enum(["draft", "ready", "deploying", "deployed", "rolled_back"]),
  issues: z.array(IssueSchema),
  done: z.number(), total: z.number(), allDone: z.boolean(),
  ciGreen: z.boolean(), ready: z.boolean(),
});
export const CreateReleaseInput = z.object({
  name: z.string().min(1), description: z.string().optional(), projectId: z.number().optional(),
});
export const UpdateReleaseInput = z.object({
  name: z.string().min(1).optional(),
  description: z.string().optional(),
  status: z.enum(["draft", "ready", "deploying", "deployed", "rolled_back"]).optional(),
});
export const AssignIssueToReleaseInput = z.object({
  issueId: z.number(), releaseId: z.number().nullable(),
});

// Auto-generated release changelog (issue #190): merged-PR entries for a
// release's issues plus the compiled markdown, surfaced in the release view and
// downloadable as CHANGELOG.md.
export const ReleaseChangelogEntrySchema = z.object({
  type: z.string(), cleanTitle: z.string(), title: z.string(),
  issueId: z.number(), prNumber: z.number().nullable(), prUrl: z.string().optional(),
  body: z.string().optional(),
});
export const ReleaseChangelogSchema = z.object({
  release: ReleaseSchema,
  entries: z.array(ReleaseChangelogEntrySchema),
  markdown: z.string(),
  fetched: z.boolean(),
  errors: z.array(z.string()),
});

export type ReleaseDto = z.infer<typeof ReleaseSchema>;
export type ReleaseReadinessDto = z.infer<typeof ReleaseReadinessSchema>;
export type ReleaseChangelogEntryDto = z.infer<typeof ReleaseChangelogEntrySchema>;
export type ReleaseChangelogDto = z.infer<typeof ReleaseChangelogSchema>;

// ---------- Agent dispatch (consumed by the dispatcher + deploy-runner) ----------
export const DispatchPendingRowSchema = z.object({
  identity: z.string(),
  role: z.string(),
  endpoint: z.string().nullable(),
  endpointBusy: z.boolean(),
  identityBusy: z.boolean(),
  stalled: z.boolean(),
  killed: z.boolean(),
  work: z.number(),
  repo: z.string().nullable(),
  issueId: z.number().nullable(),
  reviewPr: z.number().nullable(),
  reworkPr: z.number().nullable(),
  reworkPrBranch: z.string().nullable(),
});
export const DispatchPendingResponseSchema = z.object({
  reviewBacklog: z.number(),
  maxPerEndpoint: z.number(),
  pending: z.array(DispatchPendingRowSchema),
});
// GET /api/releases/:id — the deploy-runner consumes { release, issues, readiness }.
export const ReleaseDetailSchema = z.object({
  release: ReleaseSchema,
  issues: z.array(IssueSchema),
  readiness: ReleaseReadinessSchema,
});
export type DispatchPendingRow = z.infer<typeof DispatchPendingRowSchema>;
export type DispatchPendingResponse = z.infer<typeof DispatchPendingResponseSchema>;
export type ReleaseDetailDto = z.infer<typeof ReleaseDetailSchema>;

// ---------- Activity feed / per-project changelog (issue #197) ----------
export const ActivitySchema = z.object({
  id: z.number(),
  actor_id: z.number(),
  actor_email: z.string().nullable(),
  actor_role: z.string().nullable(),
  action: z.string(),
  summary: z.string(),
  project_id: z.number().nullable(),
  issue_id: z.number().nullable(),
  project_name: z.string().nullable().optional(),
  issue_title: z.string().nullable().optional(),
  created_at: z.number(),
});
export const ProjectActivitySchema = z.object({
  projectId: z.number(),
  project: z.string(),
  entries: z.array(ActivitySchema),
});
export type ActivityDto = z.infer<typeof ActivitySchema>;
export type ProjectActivityDto = z.infer<typeof ProjectActivitySchema>;

// ---------- Issue watchers / Following view (issue #389) ----------
// A watched issue's current state plus its compact recent activity, as shown in
// the personal "Following" view. The issue is the standard IssueSchema (with
// its lane/priority/assignee); project_name and activity are the per-entry
// context.
export const FollowingEntrySchema = z.object({
  issue: IssueSchema,
  project_id: z.number().nullable(),
  project_name: z.string().nullable(),
  activity: z.array(z.object({
    id: z.number(),
    action: z.string(),
    summary: z.string(),
    actor_role: z.string().nullable(),
    actor_email: z.string().nullable(),
    created_at: z.number(),
  })),
});
export const FollowingSchema = z.object({
  userId: z.number(),
  entries: z.array(FollowingEntrySchema),
});
export type FollowingEntryDto = z.infer<typeof FollowingEntrySchema>;
export type FollowingDto = z.infer<typeof FollowingSchema>;

export const WatchInput = z.object({ userId: z.number().int().min(1) });

// Issue schema carries release_id so the board/API can show release grouping.
export const ReleaseIdPatchSchema = z.object({ releaseId: z.number().nullable() });

export const ChatEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("message.created"), message: MessageSchema, author: z.string() }),
  z.object({ type: z.literal("channel.created"), channel: ChannelSchema }),
]);
export type ChatEventDto = z.infer<typeof ChatEventSchema>;
// ---------- Recurring scheduled issues (issue #321) ----------
export const RecurrenceSchema = z.object({
  id: z.number(),
  project_id: z.number().nullable(),
  template_id: z.string(),
  cadence: z.enum(["daily", "weekly", "monthly"]),
  next_run_at: z.number(),
  enabled: z.number(),
  created_at: z.number(),
  updated_at: z.number(),
});
export const CreateRecurrenceInput = z.object({
  projectId: z.number().optional(),
  templateId: z.string().min(1),
  cadence: z.enum(["daily", "weekly", "monthly"]),
  nextRunAt: z.number().optional(),
});
export const UpdateRecurrenceInput = z.object({
  cadence: z.enum(["daily", "weekly", "monthly"]).optional(),
  nextRunAt: z.number().optional(),
  enabled: z.number().int().min(0).max(1).optional(),
});
export type RecurrenceDto = z.infer<typeof RecurrenceSchema>;
// ---------- Saved named board views (issue #344) ----------
export const ViewSchema = z.object({
  id: z.number(),
  project_id: z.number().nullable(),
  name: z.string(),
  view_spec: z.string(),
  created_at: z.number(),
  updated_at: z.number(),
});
export const CreateViewInput = z.object({
  projectId: z.number().optional(),
  name: z.string().min(1),
  viewSpec: z.string().min(1),
});
export const UpdateViewInput = z.object({
  name: z.string().min(1).optional(),
});
export type ViewDto = z.infer<typeof ViewSchema>;
