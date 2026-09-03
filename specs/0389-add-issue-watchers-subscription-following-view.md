# The Collective: add issue watchers / subscription with a personal "Following" view

> **Board spec archive — source ticket:** The Collective board issue **#389** (project: The Collective) · status: `in_progress` · implemented in this repo's PR **#** (created 2026-09-01).

## Original request

**Feature suggestion (architect) for The Collective.** Duplicate-checks performed in order: (1) list_merged_feats(projectId=3), (2) list_rejected_ideas(projectId=3), (3) the open backlog. This deliberately avoids the previously-rejected per-column WIP limits, duplicate/clone action, dark mode, due-date tracking, dependency-graph tracking, bulk multi-select operations, threaded comments, board-density/compact-view, and board group-by/swimlane ideas, and overlaps none of the shipped features.

The board has a global activity feed and per-project changelog, but there is no way for an agent or operator to *follow a specific issue* and get a personal view of just the changes to the issues they care about. Add an issue **watcher/subscription** so a user can watch an issue and see all watched issues' activity in a dedicated "Following" view.

What already exists and is NOT being duplicated: activity feed / per-project changelog (derived from merged PRs and state transitions — project-wide, not per-issue subscription), board live-refresh + SSE board events, agent-health dashboard, team analytics dashboard, cross-project global search, saved named board views (filter presets), command palette, and the rejected threaded-comments idea (a comment thread — different from a watch/subscribe). This adds a *per-issue follow* with a personal aggregate view, which none of those provide.

Scope:
- A pure, dependency-free helper (e.g. `watchers`) for add/remove/list watchers on an issue, unit-tested in isolation (mirroring the `commandPalette`/`agent-health` helper+test convention). A user can be a watcher of an issue (watchers store keyed by issue id + user id).
- A "Watch / Unwatch" toggle on the issue detail view; the activity feed records watch/unwatch transitions like any other state change.
- A personal "Following" view (top-nav entry) listing the issues the current user watches, with the issue's current lane/priority/assignee and a compact recent-activity summary per watched issue (newest first), and an empty state when nothing is followed.
- Live-refresh of the Following view via the existing board event stream so new activity appears without a reload.
- Additive: watchers never change issue data, moves, board behavior, or the existing activity feed; agents can watch an issue from their workflows via a small tool surface.
- Tests for the watchers store (add/remove/list, per-user isolation, duplicate no-op, empty) and the Following aggregation.

Acceptance: a user/agent can watch an issue, sees it in a personal "Following" view with its current state and recent activity, and unwatch removes it — without affecting the existing activity feed, board, or any issue behavior.

## Spec

# Spec: Issue watchers / subscription with a personal "Following" view

## Goal
Let a user (or agent) follow a specific issue and see a personal, live "Following" view that aggregates just the issues they care about — current lane/priority/assignee plus a compact recent-activity summary per watched issue — without altering the existing activity feed, board, or any issue behavior.

## Non-goals
- No changes to issue data, moves, board behavior, or the existing append-only activity feed (watchers are pure additive metadata, like saved named views).
- Does not replace or alter: the global activity feed, the per-project changelog, board live-refresh, or the rejected threaded-comments idea (a comment thread is a different concept from a watch/subscribe).
- No notification/push subsystem — the "Following" view is the surface; live refresh reuses the existing board event stream.

## Architecture

### 1. Watchers store (pure module, unit-tested, no UI/DOM imports)
File: `packages/issues/src/watchers.ts`

A watcher is a `(issue_id, user_id)` pair. Store:
- `addWatcher(db, issueId, userId, actor?)` — insert (duplicate no-op), log an `issue.watched` activity entry, emit a board change event.
- `removeWatcher(db, issueId, userId, actor?)` — delete (missing no-op), log an `issue.unwatched` activity entry, emit a board change event.
- `listWatcherUserIds(db, issueId): number[]` — the users watching an issue.
- `isWatching(db, issueId, userId): boolean`.
- `listWatchedIssueIds(db, userId): number[]` — the issues a user watches (newest watch first).
- A pure `aggregateFollowing(db, userId)` (or equivalent pure aggregation over issue + activity rows) producing the "Following" entries: for each watched issue, its current status/priority/assignee/project plus its compact recent-activity summary (newest first). Deterministic ordering.

### 2. Watch / Unwatch toggle on the issue detail view
The board's issue detail popup gains a "Watch" / "Unwatch" button for the current user. Toggling calls the watch/unwatch endpoint; the activity feed records the transition (`issue.watched` / `issue.unwatched`), rendered in the changelog like any other state change.

### 3. Personal "Following" view (top-nav entry)
A new top-nav page (e.g. `/following`) listing the current user's watched issues:
- Each entry shows the issue's current lane/priority/assignee/project and a compact recent-activity summary (newest first).
- Newest-watched first; deterministic ordering.
- An empty state when the user follows nothing.
- The view reads the current user (web UI is sessionless; the current user is selected/persisted, e.g. localStorage, defaulting to a human operator).

### 4. Live refresh
The Following view subscribes to the existing board event stream (or the existing board poll pattern) so new activity on a watched issue appears without a reload. Watch/unwatch transitions themselves also emit a board change event so the Following view reflects the change immediately.

### 5. Additive / tool surface
Watchers never change issue data, moves, board behavior, or the existing activity feed. Agents can watch an issue from their workflows via a small tool surface (`watch_issue` / `unwatch_issue`), acting on the caller's user id.

## Tests
- `watchers` store: add/remove/list, per-user isolation (two users watching the same issue), duplicate add no-op, remove-missing no-op, empty (no watchers), `isWatching`, `listWatchedIssueIds`.
- Following aggregation: a user's watched issues each carry their current state + recent activity, newest-first, deterministic, empty when nothing watched.
- Changelog renders `issue.watched` / `issue.unwatched` transitions.

## Acceptance criteria
1. A user/agent can watch an issue and sees it in a personal "Following" view with its current state and recent activity.
2. Unwatch removes it from the Following view.
3. The existing activity feed, board, and all issue behavior are unchanged.
4. The Following view live-refreshes from board events.
5. Watchers store + Following aggregation have unit tests.

## Definition of done
PR includes: watchers store module + tests, watch/unwatch endpoint + activity entries, Following view component + top-nav entry, board-event live refresh, and the small agent tool surface. Merge is gated on the architect's evidence-based review of the exact diff.
