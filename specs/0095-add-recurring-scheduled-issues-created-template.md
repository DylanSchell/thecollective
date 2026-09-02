# The Collective: add recurring scheduled issues created from a template

> **Board spec archive — source ticket:** The Collective board issue **#321** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#275** · created 2026-08-31.

## Original request

**Feature suggestion (architect) for The Collective.**

Reusable issue templates already let the operator create a well-formed issue quickly, but there is no way to have a templated issue (e.g. weekly review, daily standup, recurring deployment check) re-created automatically on a schedule. Add recurring scheduled issues: a template configured with a cadence that the board materializes into new issues on that schedule.

What already exists and is NOT being duplicated: reusable issue templates, board lanes/search/filters/keyboard shortcuts, CSV/JSON export, soft-delete, color-coded labels + catalog + filter, cross-project global search, team analytics dashboard (cycle-time/throughput/workload), activity feed + per-project changelog, releases, and deployment config. None of these schedule issue creation from a template. It deliberately does NOT propose any of the previously-rejected ideas (dark mode toggle, issue due-date tracking, issue dependency graph, bulk multi-select operations, or threaded comments).

Scope:
- A template can be marked "recurring" with a cadence (daily / weekly / monthly) and a next-run date; a scheduler (reusing the existing release/scheduler infrastructure) creates a new issue from the template when due and schedules the next occurrence.
- A pure, dependency-free helper (e.g. `nextOccurrence(cadence, from)`) computing the next run, unit-tested (daily/weekly/monthly, timezone handling, DST-safe).
- Recurring templates are listed with their schedule and a next-run preview; the operator can pause/resume or delete a recurrence without deleting already-created issues.
- Created issues carry a small "recurring" label and link back to the template; no duplicate creation if a run is missed (only one issue per interval).
- Tests for the schedule computation and the create-on-due logic.

Acceptance: the operator marks a template as recurring with a cadence, and the board automatically materializes a new issue from it on each due date (pausable), with no duplicate runs and no change to existing template/issue flows.

---

## Spec

# Spec: Recurring Scheduled Issues Created from a Template

## Overview
Reusable issue templates already exist (`issue_templates.json` + `applyTemplate`), letting the operator create a well-formed issue quickly. There is no way to have a templated issue re-created automatically on a schedule (weekly review, daily standup, recurring deployment check). This spec adds **recurring scheduled issues**: a template can be marked recurring with a cadence, and the board's scheduler materializes a new issue from that template on each due date. This is additive — the existing single-shot template flow is unchanged.

## Non-goals / explicit avoids
- NOT an email/notification digest, NOT a cron for arbitrary jobs.
- NOT issue due-date tracking, dependency graphs, bulk multi-select, or threaded comments (all previously rejected for this project).
- Does not change how existing non-recurring templates or the new-issue form behave.

## Data model
Extend the template store (`issue_templates.json` currently holds `{ id, title, body, priority, labels }`). Add a separate, additive metadata store `recurring_templates.json` (or a `recurring` block within each template entry) with schema + migration. Each recurrence record:

- `templateId`: id of the source template (the one `applyTemplate` already resolves).
- `cadence`: `"daily" | "weekly" | "monthly"`.
- `nextRunAt`: ISO-8601 UTC timestamp of the next materialization.
- `active`: boolean (pause/resume).
- `createdAt` / `updatedAt`.
- `timezone`: IANA timezone name (e.g. `"America/New_York"`) for cadence anchoring; defaults to UTC. DST-safe next-run computation happens in this timezone.
- `lastRunAt` / `lastCreatedIssueId` (optional; for the recurrence list preview and to guarantee one-issue-per-interval).

Created issues reference back to the template: store `recurringTemplateId` in the issue record (additive JSON column) and tag the issue with a `recurring` label (reuse the existing shared label catalog in `packages/issues/src/labels.ts` — add a stable `recurring` key there so API and web render the same chip, following the label-catalog migration pattern already shipped).

## Pure, dependency-free helper
`nextOccurrence(cadence, from, timezone)` — unit-tested, no I/O:

- `daily`: same local time, next calendar day.
- `weekly`: same weekday, +7 days.
- `monthly`: same day-of-month in the next month, clamped to the last valid day when the target month is shorter (e.g. Jan 31 → Feb 28/29). DST-safe: compute in the given IANA timezone (use a timezone-aware date lib already present, or Intl-backed arithmetic), then convert to UTC for storage.
- Deterministic: given the same inputs it returns the same output; handles a `from` already on a run boundary correctly (returns strictly the next occurrence after `from`).

Also a small `dueRecurrences(records, now)` filter (pure) that returns active recurrences whose `nextRunAt <= now`, and `materializeIssue(record, template, now)` glue that produces the issue fields by calling the existing `applyTemplate` (so placeholder interpolation, priority, and default labels are identical to the single-shot flow) and then sets `nextRunAt = nextOccurrence(cadence, nextRunAt, timezone)`.

## Scheduler
Reuse the existing scheduler/release infrastructure already used to run recurring work. On each scheduler tick:

1. Load `recurring_templates.json`.
2. `dueRecurrences(records, now)` → for each due, active record:
   - Guard against duplicates: skip if `lastRunAt` already falls within the current interval (i.e. `lastRunAt >= intervalStart`) so a missed/missed-then-caught-up run still produces **only one issue per interval**, not a burst.
   - Create the issue from the template (via `materializeIssue`), persist `lastRunAt = now`, `lastCreatedIssueId`, and advance `nextRunAt`.
   - Created issue gets the `recurring` label and the `recurringTemplateId` back-link.
3. Idempotent: re-running the same tick (crash/restart) does not duplicate creation.

## UI
- **Template picker / new-issue form**: when a template is chosen, show an optional "Repeat" toggle (None / Daily / Weekly / Monthly) + next-run date/time + timezone. Saving with a cadence creates/updates the recurrence record instead of (or in addition to) a one-off issue — the operator picks whether to also create the first instance immediately.
- **Recurring templates list**: a view (e.g. on the existing settings/templates surface) listing every recurrence: template title, cadence, timezone, `nextRunAt` preview (in the operator's local time), active state. Per-row controls: **Pause/Resume**, **Delete recurrence** (deletes only the schedule; does NOT delete already-created issues), and **Run now** (optional, materializes immediately and advances the schedule).
- **Created issues**: carry the `recurring` label chip and a small "from recurring template: <name>" link back to the template/recorder, so the origin is visible on the board.

## Acceptance criteria
1. Marking a template as recurring (daily/weekly/monthly) with a next-run date causes the scheduler to create a new issue from that template on each due date, each carrying the `recurring` label and a back-link to the template.
2. Missed runs produce only one issue per interval (no burst), and scheduler ticks are idempotent (no duplicates on restart).
3. The operator can pause/resume and delete a recurrence without deleting already-created issues.
4. `nextOccurrence` is DST-safe, monthly-clamped, and deterministic; unit tests cover daily/weekly/monthly, timezone handling, month-clamping, and the one-issue-per-interval guard.
5. Existing single-shot template flow and issue storage/board behavior are unchanged.

## Test plan
- `nextOccurrence` unit tests: daily/weekly/monthly boundaries, month-length clamping (Jan 31), DST spring-forward/fall-back in a chosen timezone, `from` exactly on a boundary.
- `dueRecurrences` filter: empty list, inactive records ignored, due vs not-yet-due.
- `materializeIssue` / duplicate guard: create-on-due, skip when a run already exists in the interval, idempotent tick (same tick twice → one issue).
- Label-catalog: `recurring` key is stable and validates (migration idempotency), consistent with the existing label tests.
- API/web: recurrence list rendering, pause/resume/delete, created-issue back-link.

