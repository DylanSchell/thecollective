/**
 * Team analytics metric builders (issue #223).
 *
 * Pure, DOM-free functions so the cycle-time / throughput / workload derivation
 * can be unit-tested in isolation (see analytics.test.ts). The API route
 * collects issue + activity rows from the store and hands them here.
 *
 * This is the HISTORICAL analytics layer — deliberately distinct from the live
 * agent-roster health view (issue #215), which is a real-time status snapshot
 * (busy/idle/offline + heartbeat + per-endpoint concurrency). Here we derive
 * rolling metrics from the issue/activity store:
 *   - cycleTime  — time-to-complete for issues moved to done, as a median/p95
 *                  distribution plus a recent-issues table. The "done" instant
 *                  is read from the issue state transition in the activity feed
 *                  ("issue.moved … to done"), falling back to the issue's
 *                  updated_at when no transition row exists.
 *   - throughputSeries — rolling count of issues completed per bucket (day)
 *                  over the window, for the trend chart.
 *   - agentWorkload — open/in-progress issues claimed per agent over the
 *                  window plus each agent's share of completed issues — the
 *                  complement to (not a replacement for) the roster health dots.
 */
export interface IssueMetric {
  id: number;
  title: string;
  projectId: number | null;
  status: string;
  assigneeId: number | null;
  claimedBy: string | null;
  claimedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface ActivityMetric {
  issueId: number | null;
  action: string;
  summary: string;
  createdAt: number;
  actorEmail: string | null;
}

export interface AgentMetric {
  id: number;
  name: string;
  email: string | null;
}

export interface AnalyticsWindow {
  /** "now" for the snapshot — injected so tests can pin time. */
  now: number;
  /** Rolling window start (ms epoch); only activity after this is counted. */
  windowStartMs: number;
  /** Bucket width for the throughput trend (ms). */
  bucketMs: number;
}

export interface CycleTimeEntry {
  issueId: number;
  title: string;
  /** ms from creation to done. */
  cycleMs: number;
  createdAt: number;
  doneAt: number;
}

export interface ThroughputPoint {
  bucketStart: number;
  count: number;
}

export interface AgentWorkloadEntry {
  agentId: number;
  name: string;
  email: string | null;
  /** Open / in-progress issues claimed by this agent (current load). */
  open: number;
  /** Issues completed by this agent within the window. */
  completed: number;
  /** Share of all in-window completions attributable to this agent (0..1). */
  share: number;
}

export interface AnalyticsPayload {
  cycleTime: {
    count: number;
    medianMs: number | null;
    p95Ms: number | null;
    recent: CycleTimeEntry[];
  };
  throughput: {
    windowStart: number;
    bucketMs: number;
    series: ThroughputPoint[];
    total: number;
  };
  workload: AgentWorkloadEntry[];
  generatedAt: number;
}

const OPEN_STATUSES = new Set(["backlog", "todo", "in_progress"]);

/** The instant an issue was moved to done, derived from the activity transition. */
function doneAt(issue: IssueMetric, activity: ActivityMetric[]): number | null {
  if (issue.status !== "done") return null;
  const moves = activity
    .filter((a) => a.issueId === issue.id && a.action === "issue.moved" && /to done\s*$/i.test(a.summary.trim()))
    .map((a) => a.createdAt);
  if (moves.length > 0) return Math.max(...moves);
  // Fallback when the transition row is missing (e.g. a seeded DB): the issue's
  // updated_at reflects the last change, which is when it was marked done.
  return issue.updatedAt;
}

/** p-th percentile of an ascending-sorted array. */
function percentile(sortedAsc: number[], p: number): number {
  if (sortedAsc.length === 0) return 0;
  const idx = Math.min(sortedAsc.length - 1, Math.max(0, Math.ceil(p * sortedAsc.length) - 1));
  return sortedAsc[idx];
}

/**
 * Cycle-time metrics: issues completed within the window, as a median/p95
 * distribution plus the most recent completions (for the recent-issues table).
 */
export function cycleTime(issues: IssueMetric[], activity: ActivityMetric[], w: AnalyticsWindow) {
  const entries: CycleTimeEntry[] = [];
  for (const issue of issues) {
    const done = doneAt(issue, activity);
    if (done == null || done < w.windowStartMs || done > w.now) continue;
    // A malformed row could have done < created (clock skew); clamp to 0.
    const cycleMs = Math.max(0, done - issue.createdAt);
    entries.push({ issueId: issue.id, title: issue.title, cycleMs, createdAt: issue.createdAt, doneAt: done });
  }
  const asc = [...entries].map((e) => e.cycleMs).sort((a, b) => a - b);
  // Recent-issues table: newest completions first.
  const recent = [...entries].sort((a, b) => b.doneAt - a.doneAt).slice(0, 20);
  return {
    count: entries.length,
    medianMs: entries.length > 0 ? percentile(asc, 0.5) : null,
    p95Ms: entries.length > 0 ? percentile(asc, 0.95) : null,
    recent,
  };
}

/**
 * Throughput trend: rolling count of issues completed per bucket (day) over the
 * window. Buckets run from windowStartMs up to (not including) `now`.
 */
export function throughputSeries(issues: IssueMetric[], activity: ActivityMetric[], w: AnalyticsWindow) {
  const series: ThroughputPoint[] = [];
  for (let t = w.windowStartMs; t < w.now; t += w.bucketMs) {
    series.push({ bucketStart: t, count: 0 });
  }
  let total = 0;
  for (const issue of issues) {
    const done = doneAt(issue, activity);
    if (done == null || done < w.windowStartMs || done > w.now) continue;
    const idx = Math.floor((done - w.windowStartMs) / w.bucketMs);
    if (idx >= 0 && idx < series.length) {
      series[idx].count++;
      total++;
    }
  }
  return { windowStart: w.windowStartMs, bucketMs: w.bucketMs, series, total };
}

/**
 * Agent workload: open/in-progress issues claimed per agent (current load) plus
 * each agent's share of in-window completions. Matches an issue to an agent by
 * assignee id OR claimed_by email, so a claimed-but-unassigned in_progress issue
 * still counts toward the agent doing the work.
 */
export function agentWorkload(issues: IssueMetric[], agents: AgentMetric[], activity: ActivityMetric[], w: AnalyticsWindow) {
  let totalCompleted = 0;
  const completedBy = new Map<number, number>(); // agentId -> completed
  const openBy = new Map<number, number>(); // agentId -> open
  for (const issue of issues) {
    const done = issue.status === "done" ? doneAt(issue, activity) : null;
    for (const agent of agents) {
      const matches =
        (issue.assigneeId != null && issue.assigneeId === agent.id) ||
        (issue.claimedBy != null && agent.email != null && issue.claimedBy === agent.email);
      if (!matches) continue;
      if (OPEN_STATUSES.has(issue.status)) {
        openBy.set(agent.id, (openBy.get(agent.id) ?? 0) + 1);
      } else if (done != null && done >= w.windowStartMs && done <= w.now) {
        completedBy.set(agent.id, (completedBy.get(agent.id) ?? 0) + 1);
        totalCompleted++;
      }
    }
  }
  return agents.map((a) => {
    const completed = completedBy.get(a.id) ?? 0;
    return {
      agentId: a.id,
      name: a.name,
      email: a.email,
      open: openBy.get(a.id) ?? 0,
      completed,
      share: totalCompleted > 0 ? completed / totalCompleted : 0,
    };
  });
}

/** Assemble the full analytics payload from the store rows + roster agents. */
export function buildAnalytics(input: {
  issues: IssueMetric[];
  activity: ActivityMetric[];
  agents: AgentMetric[];
  window: AnalyticsWindow;
}): AnalyticsPayload {
  const { issues, activity, agents, window } = input;
  return {
    cycleTime: cycleTime(issues, activity, window),
    throughput: throughputSeries(issues, activity, window),
    workload: agentWorkload(issues, agents, activity, window),
    generatedAt: window.now,
  };
}
