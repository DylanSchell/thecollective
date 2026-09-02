# Team analytics dashboard: cycle time, throughput, and agent workload metrics

> **Board spec archive — source ticket:** The Collective board issue **#223** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#262** · created 2026-08-29.

## Original request

The Collective already ships a live agent-roster HEALTH view (GET /api/agents/health showing current busy/idle/offline status, last-seen heartbeat, claimed task, and per-endpoint concurrency) and an activity feed + per-project changelog. Those are real-time status and event streams — there is no historical analytics layer. This suggestion is a distinct, non-duplicating analytics dashboard.

Feature: a team analytics dashboard with cycle-time, throughput, and workload metrics.
- Cycle time: derive from issue state transitions (todo/in_progress -> done) to compute time-to-complete per issue, surfaced as a distribution (e.g. median/p95) and a recent-issues table.
- Throughput: rolling count of issues completed per day/week, charted as a trend over a configurable window.
- Agent workload: open/in-progress issues claimed per agent over the window, plus share of completed issues, shown as per-agent bars — complementary to (not replacing) the live roster health dots.
- New GET /api/analytics endpoint with pure, unit-tested metric builders (cycleTime, throughputSeries, agentWorkload) computed from the existing issue/activity store; a web Analytics view reusing the existing live-refresh cadence and chart primitives.
- Empty/insufficient-data states degrade gracefully with a clear "not enough data yet" message.

Not present in the git log (roster health is status-only; no historical metrics) and not duplicated in the backlog.

---

## Spec

# Team Analytics Dashboard — Cycle Time, Throughput, Agent Workload

## Goal
Add a historical analytics layer to The Collective web UI — distinct from the existing live agent-roster health view (`GET /api/agents/health`, status dots only) and the activity feed/changelog (event streams). This ships three pure metric builders, a `GET /api/analytics` endpoint, and an Analytics web view that reuses the existing live-refresh cadence and chart primitives. It must NOT duplicate or replace the roster health dashboard.

## Scope / deliverables

### 1. Core metric builders (pure, unit-tested) — `packages/analytics` (new) or alongside existing issue/activity store
Three pure functions computed from the existing issue/activity store, each taking already-loaded data (no new persistence):

- `cycleTime(issues)` — for each issue with a `done` transition, compute time-to-complete from the `todo`/`in_progress` state entry to `done`. Return:
  - `median` and `p95` (ms), computed over completed issues in the window;
  - `recentIssues`: a table of the N most recently completed issues (id, title, project, assigned agent, cycle-time ms, completedAt).
  - Only issues that have actually transitioned to done are counted; open/in-progress issues are excluded from the distribution.
- `throughputSeries(issues, {bucket, window})` — rolling count of issues completed per time bucket (day or week) over a configurable window, returned as an ordered series of `{bucketStart, count}`.
- `agentWorkload(issues, {window})` — per-agent aggregation over the window: `{agent, openCount, inProgressCount, completedCount, completedShare}`. `completedShare` is that agent's share of the window's total completed issues. Open/in-progress counts are claimed (assigned) issues currently not done. This is complementary to the live roster health dots, not a replacement.

All three must be pure (no I/O, no side effects) and unit-tested (edge cases: empty input, no completed issues, single issue, agents with zero completed).

### 2. API — `GET /api/analytics`
- Accept query params: `window` (days, default e.g. 30) and `bucket` (`day`|`week`, default `day`).
- Returns `{ cycleTime: { median, p95, recentIssues[] }, throughputSeries: [{bucketStart,count}], agentWorkload: [{agent, openCount, inProgressCount, completedCount, completedShare}], window, bucket }`.
- Backed entirely by the pure builders in (1); no business logic in the route.
- `recentIssues` capped to a bounded list (e.g. 20) to keep the payload small.

### 3. Web — Analytics view
- New nav entry and route ("Analytics"), reusing the existing top-nav + internal-scroll app-shell pattern and the board live-refresh polling cadence.
- Sections:
  - **Cycle time** — median/p95 headline numbers plus a distribution/recent-issues table.
  - **Throughput** — line/bar chart of the throughput series over the window, with a day/week toggle and window control.
  - **Agent workload** — per-agent bars for open/in-progress/completed counts and completed share.
- Reuse existing chart primitives/components where present (do not introduce a second charting dependency).
- Poll on the existing live-refresh cadence like other live views.
- **Empty / insufficient-data states degrade gracefully**: when there are no completed issues (or no data at all), render a clear "Not enough data yet" message instead of an empty/crashing chart. Zero-data must not produce NaN/divide-by-zero (completedShare with zero completed must be 0, not NaN).

### 4. Tests
- Unit tests for the three metric builders (pure).
- API route test: happy path, empty-data path, invalid `bucket`/`window` handling.
- Web: render test for the empty-data state (and any chart component added).

## Out of scope
- No changes to the live roster health endpoint or the Agents view.
- No new persistence/schema migrations for analytics (compute from the existing issue/activity store).
- No per-project analytics filtering (whole-board analytics only) unless trivially supported by existing data.

## Acceptance criteria
1. `GET /api/analytics` returns the full payload shape above from existing stored issues, with window/bucket honored.
2. All three builders are pure and unit-tested, including empty and zero-completed-data edge cases (no NaN completedShare).
3. Analytics web view shows cycle-time stats, throughput chart with day/week toggle + window control, and per-agent workload bars.
4. Empty/insufficient data renders the "Not enough data yet" state — no crash, no broken chart.
5. Reuses the existing live-refresh cadence and chart primitives; no second charting dependency.
6. Existing roster health view and endpoint are untouched.

