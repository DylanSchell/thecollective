import type { ActivityDto, ChannelDto, DeletedIssueDto, EnvConfigDto, IdeaDto, ImportIssuesResult, IssueDto, MessageDto, ProjectActivityDto, ProjectDto, RecurrenceDto, ReleaseChangelogDto, ReleaseDto, ReleaseReadinessDto, ViewDto, FollowingDto } from "@collective/contracts";

export interface BoardDto {
  projectId: number | null;
  columns: { status: string; title: string; issues: IssueDto[] }[];
}

// Live agent-roster health (issue #215): per-agent status + endpoint concurrency.
export type AgentHealthStatus = "busy" | "idle" | "offline" | "cooldown";
export interface AgentHealthEntry {
  id: number; name: string; email: string | null; role: string;
  endpoint: string | null; activeLastSeen: number | null; activeEndpoint: string | null;
  lastActivityAt: number | null; lastEndedAt: number | null; taskIssueId: number | null;
  status: AgentHealthStatus; endpointActive: number; terminated: boolean;
}
export interface AgentHealthDto {
  agents: AgentHealthEntry[];
  summary: Record<AgentHealthStatus, number>;
  endpoints: { key: string; active: number; maxPerEndpoint: number; utilization: number }[];
  maxPerEndpoint: number;
  generatedAt: number;
}

export interface BoardQuery { priority?: string; assigneeId?: number; label?: string; }
export type IssuePatch = Partial<Pick<IssueDto, "status" | "priority" | "assignee_id">> & { labels?: string[]; dueDate?: number | null; assigneeId?: number };

export interface DashboardDto {
  counts: { users: number; agents: number; projects: number; ideas: number; issues: number; openIssues: number; messages: number; messagesToday: number; activeAgents: number };
  activeSessions: { id: number; identity: string; role: string; status: string; started_at: number; ended_at: number | null }[];
  recentActivity: { id: number; actor_id: number; actor_email: string | null; actor_role: string; action: string; summary: string; created_at: number }[];
  recentMessages: { id: number; channel: string; author: string; body: string; created_at: number }[];
  pendingWork: { role: string; count: number }[];
  liveWork: {
    identity: string; role: string; startedAt: number;
    lastAction: string | null; lastSummary: string | null; lastActivityAt: number | null;
    idle: boolean; secondsSinceActivity: number;
  }[];
}

const BASE = "/api";

async function j<T>(res: Response): Promise<T> {
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
  return res.json() as Promise<T>;
}

export interface AgentConfigRow {
  role: string; provider: string | null; model: string | null; base_url: string | null; api_key: string | null;
  request_timeout_ms: number | null;
  enabled: number; updated_at: number;
}

export interface EffectiveConfig {
  role: string; provider: string; model: string; base_url: string; api_key: string | null; enabled: boolean;
  request_timeout_ms: number;
  source: { provider: string; model: string; base_url: string; api_key: string; request_timeout_ms: string; enabled: string };
}

export interface ReleaseDetailDto {
  release: ReleaseDto;
  issues: IssueDto[];
  readiness: ReleaseReadinessDto;
}

// Team analytics (issue #223): historical cycle-time / throughput / workload
// metrics, complementary to the live roster health view.
export interface CycleTimeEntry { issueId: number; title: string; cycleMs: number; createdAt: number; doneAt: number; }
export interface ThroughputPoint { bucketStart: number; count: number; }
export interface AgentWorkloadEntry { agentId: number; name: string; email: string | null; open: number; completed: number; share: number; }
export interface AnalyticsDto {
  cycleTime: { count: number; medianMs: number | null; p95Ms: number | null; recent: CycleTimeEntry[] };
  throughput: { windowStart: number; bucketMs: number; series: ThroughputPoint[]; total: number };
  workload: AgentWorkloadEntry[];
  generatedAt: number;
}

export interface AgentConfigDto {
  rows: AgentConfigRow[];
  env: { provider?: string; model?: string; base_url?: string; api_key?: string; request_timeout_ms?: number };
  builtin: { provider: string; model: string; base_url: string; api_key: string | null; request_timeout_ms: number };
  effective: EffectiveConfig[];
}

export interface AgentConfigPatchRow {
  role: string; provider?: string | null; model?: string | null; base_url?: string | null; api_key?: string | null;
  request_timeout_ms?: number | null; enabled?: boolean | number;
}

// Issue #278: cross-project global search. Mirrors the /api/search payload from
// the @collective/search package: grouped, deterministic, ranked results.
export type SearchEntityKind = "issue" | "project" | "release" | "pr";
export interface SearchResultDto {
  kind: SearchEntityKind;
  id: number;
  title: string;
  description: string;
  projectId: number | null;
  projectName: string | null;
  url: string;
  prNumber?: number | null;
  status?: string | null;
  match: "title" | "id" | "description";
  score: number;
}
export interface SearchResultsDto {
  query: string;
  results: Record<SearchEntityKind, SearchResultDto[]>;
  counts: Record<SearchEntityKind, number>;
}

export interface FeatureRequestInput {
  projectId: number;
  description: string;
  requesterName?: string;
  requesterEmail?: string;
  // honeypot: hidden field that must stay empty — bots fill it, humans never see it
  company?: string;
}

export interface FeatureRequestResult {
  id: number;
  projectId: number;
  title: string;
  url: string;
}

export const api = {
  channels: (): Promise<ChannelDto[]> => fetch(`${BASE}/channels`).then((r) => j<ChannelDto[]>(r)),
  messages: (id: number): Promise<(MessageDto & { author: string })[]> => fetch(`${BASE}/channels/${id}/messages`).then((r) => j(r)),
  postMessage: (body: { channelId: number; body: string; threadRootId?: number }): Promise<MessageDto> =>
    fetch(`${BASE}/messages`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((r) => j<MessageDto>(r)),
  projects: (): Promise<ProjectDto[]> => fetch(`${BASE}/projects`).then((r) => j<ProjectDto[]>(r)),
  // Issue #278: cross-project global search. The top-nav search box calls this
  // on the debounced query; the server returns a deterministic grouped payload.
  search: (q: string): Promise<SearchResultsDto> =>
    fetch(`${BASE}/search?q=${encodeURIComponent(q)}`).then((r) => j<SearchResultsDto>(r)),
  // Issue #185: deployment configuration — set the host deploy port and the
  // environment variables passed to the project's container at docker run.
  updateProject: (id: number, patch: { deployPort?: number | null; envVars?: Record<string, string> }): Promise<ProjectDto> =>
    fetch(`${BASE}/projects/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch) }).then((r) => j<ProjectDto>(r)),
  envConfig: (id: number): Promise<EnvConfigDto> => fetch(`${BASE}/projects/${id}/env-config`).then((r) => j<EnvConfigDto>(r)),
  ideas: (): Promise<IdeaDto[]> => fetch(`${BASE}/ideas`).then((r) => j<IdeaDto[]>(r)),
  issues: (q?: BoardQuery): Promise<IssueDto[]> => {
    const qs = new URLSearchParams();
    if (q?.priority) qs.set("priority", q.priority);
    if (q?.assigneeId != null) qs.set("assigneeId", String(q.assigneeId));
    if (q?.label) qs.set("label", q.label);
    const s = qs.toString();
    return fetch(`${BASE}/issues${s ? "?" + s : ""}`).then((r) => j<IssueDto[]>(r));
  },
  board: (q?: BoardQuery): Promise<BoardDto> => {
    const qs = new URLSearchParams();
    if (q?.priority) qs.set("priority", q.priority);
    if (q?.assigneeId != null) qs.set("assigneeId", String(q.assigneeId));
    if (q?.label) qs.set("label", q.label);
    const s = qs.toString();
    return fetch(`${BASE}/board${s ? "?" + s : ""}`).then((r) => j<BoardDto>(r));
  },
  // Issue #243: keyboard shortcut "n" opens the board's new-issue form, which
  // POSTs here (the same create route the agent intake uses).
  createIssue: (body: { title: string; description?: string; priority?: IssueDto["priority"]; projectId?: number }): Promise<IssueDto> =>
    fetch(`${BASE}/issues`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((r) => j<IssueDto>(r)),
  // Guarded import of issues from CSV/JSON (issue #367): the server parses and
  // validates the document (pure parseImport), then creates each valid row via
  // the normal create path, reporting per-issue outcomes. Invalid/empty rows
  // are skipped, never aborting the batch.
  importIssues: (body: { format: "csv" | "json"; content: string; projectId?: number }): Promise<ImportIssuesResult> =>
    fetch(`${BASE}/issues/import`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((r) => j<ImportIssuesResult>(r)),
  updateIssue: (id: number, patch: IssuePatch): Promise<IssueDto> =>
    fetch(`${BASE}/issues/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch) }).then((r) => j<IssueDto>(r)),
  reorderIssues: (status: string, orderedIds: number[]): Promise<{ reordered: number }> =>
    fetch(BASE + "/issues/reorder", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status, orderedIds }) }).then((r) => j(r)),
  // Issue #202: delete a board item from any lane. The server refuses (409)
  // while the item has an open PR, is actively claimed, or sits in a not-yet-
  // done release, and enforces authorization (operator/manager, or the
  // assignee). Parses the server's error so the board can show a clear message.
  // Issue #313: an optional rejection reason is passed as ?reason= so the
  // server's recordRejectedIdea persists WHY the idea was rejected (architect
  // feature #227). Omitted => the reason stays null (non-breaking).
  // Issue #485: `force` is the guarded force-delete path used for an
  // in_progress + claimed ticket — the server routes it through the agent-kill
  // path (terminates the attached session, releases the claim) before deleting.
  deleteIssue: async (id: number, reason?: string, force = false): Promise<{ deleted: boolean; id: number }> => {
    const params: string[] = [];
    if (reason) params.push(`reason=${encodeURIComponent(reason)}`);
    if (force) params.push(`force=1`);
    const qs = params.length ? `?${params.join("&")}` : "";
    const res = await fetch(`${BASE}/issues/${id}${qs}`, { method: "DELETE" });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(((data as { error?: string }).error) ?? `${res.status} ${res.statusText}`);
    return data as { deleted: boolean; id: number };
  },
  // Issue #202/#338: restore a soft-deleted issue (operator/manager only). An
  // optional status re-lanes it (default: its prior lane).
  restoreIssue: (id: number, status?: string): Promise<{ restored: boolean; id: number }> =>
    fetch(`${BASE}/issues/${id}/restore${status ? `?status=${encodeURIComponent(status)}` : ""}`, { method: "POST" }).then((r) => j<{ restored: boolean; id: number }>(r)),
  // Issue #338: Deleted view — list soft-deleted issues (newest first), scoped
  // to a project when projectId is given.
  deletedIssues: (projectId?: number): Promise<DeletedIssueDto[]> =>
    fetch(`${BASE}/issues/deleted${projectId != null ? `?projectId=${projectId}` : ""}`).then((r) => j<DeletedIssueDto[]>(r)),
  agents: (): Promise<{ id: number; name: string; email: string | null; role: string; kind: string }[]> => fetch(`${BASE}/agents`).then((r) => j(r)),
  // Live agent-roster health (issue #215): polled on the board live-refresh cadence.
  agentsHealth: (): Promise<AgentHealthDto> => fetch(`${BASE}/agents/health`).then((r) => j<AgentHealthDto>(r)),
  // Issue #485: kill a running agent from the live roster (by roster id) — ends
  // its session(s) AND records a kill tombstone so the dispatcher does not
  // immediately respawn it mid-task. Parses the server's error message so the
  // roster can surface a clear reason when the kill is refused.
  killAgent: async (id: number, reason?: string): Promise<{ killed: boolean; id: number; identity: string; liveSessionsEnded: number; persistedSessionsEnded: number }> => {
    const res = await fetch(`${BASE}/agents/${id}/kill`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(((data as { error?: string }).error) ?? `${res.status} ${res.statusText}`);
    return data as { killed: boolean; id: number; identity: string; liveSessionsEnded: number; persistedSessionsEnded: number };
  },
  // Team analytics (issue #223): historical cycle-time / throughput / workload
  // metrics over a rolling window (`days`), polled on the board live-refresh cadence.
  analytics: (days = 30): Promise<AnalyticsDto> => fetch(`${BASE}/analytics?days=${days}`).then((r) => j<AnalyticsDto>(r)),
  // Activity feed (issue #197): global feed + per-project changelog, both read-only.
  activity: (limit = 50): Promise<ActivityDto[]> =>
    fetch(`${BASE}/activity?limit=${limit}`).then((r) => j<ActivityDto[]>(r)),
  projectActivity: (projectId: number): Promise<ProjectActivityDto> =>
    fetch(`${BASE}/projects/${projectId}/activity`).then((r) => j<ProjectActivityDto>(r)),
  // Issue #389: issue watchers / Following view. A user can follow a specific
  // issue; `following` aggregates the user's watched issues with their current
  // state + recent activity for the personal Following view.
  following: (userId: number): Promise<FollowingDto> =>
    fetch(`${BASE}/following?userId=${userId}`).then((r) => j<FollowingDto>(r)),
  issueWatchers: (issueId: number): Promise<number[]> =>
    fetch(`${BASE}/issues/${issueId}/watchers`).then((r) => j<number[]>(r)),
  isWatching: (issueId: number, userId: number): Promise<{ watching: boolean }> =>
    fetch(`${BASE}/issues/${issueId}/watching?userId=${userId}`).then((r) => j<{ watching: boolean }>(r)),
  watch: (issueId: number, userId: number): Promise<{ watching: boolean }> =>
    fetch(`${BASE}/issues/${issueId}/watch`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ userId }) }).then((r) => j<{ watching: boolean }>(r)),
  unwatch: (issueId: number, userId: number): Promise<{ watching: boolean }> =>
    fetch(`${BASE}/issues/${issueId}/unwatch`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ userId }) }).then((r) => j<{ watching: boolean }>(r)),
  sessions: (limit?: number, active?: boolean): Promise<{ id: number; identity: string; role: string; status: string; started_at: number; ended_at: number | null; last_seen_at: number | null; has_trace: boolean }[]> =>
    fetch(`${BASE}/sessions?limit=${limit ?? 30}${active ? "&active=1" : ""}`).then((r) => j(r)),
  sessionTrace: (id: number): Promise<{ sessionId: number; identity: string; role: string; status: string; startedAt: number; endedAt: number | null; hasTrace: boolean; trace: string | null }> =>
    fetch(`${BASE}/sessions/${id}/trace`).then((r) => j(r)),
  createIdea: (body: { title: string; description?: string }): Promise<IdeaDto> =>
    fetch(`${BASE}/ideas`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((r) => j<IdeaDto>(r)),
  // Issue #171: the top-bar "Architect features" button — iterates over every
  // project and enqueues a feature-suggestion request (a backlog item) for the
  // architect to fill in. Parses the server's error message when it fails.
  architectFeatures: async (): Promise<{ created: { projectId: number; projectName: string; issueId: number; title: string }[]; skipped: { projectId: number; projectName: string; reason: string }[]; errors: { projectId: number; projectName: string; error: string }[] }> => {
    const res = await fetch(`${BASE}/architect-features`, { method: "POST" });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(((data as { error?: string }).error) ?? `${res.status} ${res.statusText}`);
    return data as { created: { projectId: number; projectName: string; issueId: number; title: string }[]; skipped: { projectId: number; projectName: string; reason: string }[]; errors: { projectId: number; projectName: string; error: string }[] };
  },
  dashboard: (): Promise<DashboardDto> => fetch(`${BASE}/dashboard`).then((r) => j<DashboardDto>(r)),

  // Releases (Spec 06)
  releases: (): Promise<ReleaseDto[]> => fetch(`${BASE}/releases`).then((r) => j<ReleaseDto[]>(r)),
  release: (id: number): Promise<ReleaseDetailDto> => fetch(`${BASE}/releases/${id}`).then((r) => j<ReleaseDetailDto>(r)),
  createRelease: (body: { name: string; description?: string; projectId?: number }): Promise<ReleaseDto> =>
    fetch(`${BASE}/releases`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((r) => j<ReleaseDto>(r)),
  updateRelease: (id: number, patch: { name?: string; description?: string; status?: string }): Promise<ReleaseDto> =>
    fetch(`${BASE}/releases/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch) }).then((r) => j<ReleaseDto>(r)),
  assignIssueToRelease: (issueId: number, releaseId: number | null): Promise<IssueDto> =>
    fetch(`${BASE}/issues/${issueId}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ releaseId }) }).then((r) => j<IssueDto>(r)),
  triggerDeploy: (id: number): Promise<ReleaseDto> =>
    fetch(`${BASE}/releases/${id}/deploy`, { method: "POST" }).then((r) => j<ReleaseDto>(r)),
  // Auto-generated release changelog (issue #190): merged PRs of the release's
  // issues compiled into markdown. The .md endpoint streams CHANGELOG.md as an
  // attachment download.
  changelog: (id: number): Promise<ReleaseChangelogDto> =>
    fetch(`${BASE}/releases/${id}/changelog`).then((r) => j<ReleaseChangelogDto>(r)),
  downloadChangelog: (id: number): void => {
    window.open(`${BASE}/releases/${id}/changelog.md`, "_blank");
  },

  // Agent runtime configuration (Spec 03)
  configAgents: (): Promise<AgentConfigDto> => fetch(`${BASE}/config/agents`).then((r) => j<AgentConfigDto>(r)),
  updateAgentConfig: (rows: AgentConfigPatchRow[], resetRoles: string[] = []): Promise<{ rows: AgentConfigRow[]; effective: EffectiveConfig[] }> =>
    fetch(`${BASE}/config/agents`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ rows, resetRoles }),
    }).then((r) => j(r)),

  // Recurring scheduled issues (issue #321): manage templates that auto-create
  // a new issue on a cadence. Pausing/deleting never removes created issues.
  recurrences: (): Promise<RecurrenceDto[]> => fetch(`${BASE}/recurrences`).then((r) => j<RecurrenceDto[]>(r)),
  createRecurrence: (body: { templateId: string; cadence: string; projectId?: number; nextRunAt?: number }): Promise<RecurrenceDto> =>
    fetch(`${BASE}/recurrences`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((r) => j<RecurrenceDto>(r)),
  pauseRecurrence: (id: number): Promise<RecurrenceDto> =>
    fetch(`${BASE}/recurrences/${id}/pause`, { method: "POST" }).then((r) => j<RecurrenceDto>(r)),
  resumeRecurrence: (id: number): Promise<RecurrenceDto> =>
    fetch(`${BASE}/recurrences/${id}/resume`, { method: "POST" }).then((r) => j<RecurrenceDto>(r)),
  deleteRecurrence: (id: number): Promise<{ deleted: boolean; id: number }> =>
    fetch(`${BASE}/recurrences/${id}`, { method: "DELETE" }).then((r) => j<{ deleted: boolean; id: number }>(r)),

  // Saved named board views (issue #344): persist a board filter combination
  // as a named, per-project preset. Additive metadata only — saving/applying/
  // renaming/deleting a view never mutates issues or board state.
  views: (projectId?: number): Promise<ViewDto[]> =>
    fetch(`${BASE}/views${projectId != null ? `?projectId=${projectId}` : ""}`).then((r) => j<ViewDto[]>(r)),
  createView: (body: { name: string; viewSpec: string; projectId?: number }): Promise<ViewDto> =>
    fetch(`${BASE}/views`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((r) => j<ViewDto>(r)),
  renameView: (id: number, name: string): Promise<ViewDto> =>
    fetch(`${BASE}/views/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name }) }).then((r) => j<ViewDto>(r)),
  deleteView: (id: number): Promise<{ deleted: boolean; id: number }> =>
    fetch(`${BASE}/views/${id}`, { method: "DELETE" }).then((r) => j<{ deleted: boolean; id: number }>(r)),

  // Public feature-request form (issue #63). Parses the server's error message so
  // the form can show a friendly validation message instead of a raw status text.
  submitFeatureRequest: async (body: FeatureRequestInput): Promise<FeatureRequestResult> => {
    const res = await fetch(`${BASE}/feature-requests`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(((data as { error?: string }).error) ?? `${res.status} ${res.statusText}`);
    return data as FeatureRequestResult;
  },
};