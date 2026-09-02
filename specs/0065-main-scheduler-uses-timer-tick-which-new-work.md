# Feature request: the main scheduler uses a timer tick on which new work is potentially scheduled.

> **Board spec archive — source ticket:** The Collective board issue **#167** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#243** · created 2026-08-28.

## Original request

## Feature request
**Submitted via:** public feature-request form

the main scheduler uses a timer tick on which new work is potentially scheduled. when a new feature request comes in, when a new idea is seeded, or when a ticket changes state, there should be no need to wait for a timer tick, and the scheduler should immediately take action. when the scheduler action resulted in one of these steps, it can also immediately run again

---

## Spec

# Spec — Event-driven scheduler wakeup

## Goal
Today the main scheduler (in `dylan/thecollective`) runs on a fixed timer tick and only looks for new work when that tick fires. This means there is latency between an event happening (a new feature request arrives, an idea is seeded, a ticket changes state) and the scheduler acting on it. Make the scheduler event-driven: it must wake immediately when relevant state changes occur, and after it performs an action that itself produces new work it may immediately run again rather than waiting for the next tick.

## Context / background
- The scheduler owns the loop that decides what work to pick up next across the Collective (issues, ideas, feature requests).
- Currently the loop wakes on a timer tick (poll). This spec keeps the timer tick as a safety-net fallback but adds event-based wakeups as the primary trigger.
- Reentrancy matters: the scheduler must not recursively run overlapping iterations in a way that double-picks the same work.

## Requirements
1. **Immediate wake on state change.** When any of the following happen, the scheduler must be notified and run a scheduling pass without waiting for the next timer tick:
   - a new feature request is submitted (feature-request form),
   - a new idea is seeded (create_idea / idea ingested),
   - a ticket/issue changes board state (todo / in_progress / review / done transitions),
   - a project lifecycle stage changes (idea → spec → in_progress → shipped).
2. **Trigger points.** The wake must be issued at the actual mutation points in the code that perform the above actions (not by polling the DB for diffs). Where the mutation already returns/emits an event, hook the wake into that path; otherwise add a notification call at the point of mutation.
3. **Re-run immediately after a productive action.** When a scheduler pass took an action that itself can produce new work (e.g. it moved a ticket or claimed new work such that another scheduling decision is now relevant), the scheduler may run again immediately instead of waiting for the next tick. Guard against busy-looping: only re-run immediately when the previous pass actually changed state; if a pass makes no change, fall back to waiting for the next tick or event.
4. **No polling latency regression.** The timer tick must remain as a fallback so that, in the absence of any event, scheduling still happens at the previous cadence. Do not remove the tick; make events fire before (or in addition to) it.
5. **Correctness / reentrancy.** Ensure the wake/run path is safe against concurrent or overlapping scheduler passes:
   - A wake arriving while a scheduler pass is already running must coalesce (result in at most one additional pass), not spawn overlapping iterations that could double-pick work.
   - Picking/claiming work must remain idempotent and mutually exclusive.
6. **Tests.** Add tests covering at least:
   - a new feature request causes a scheduler pass without waiting for the tick (e.g. the wake is delivered and a pass runs),
   - a ticket state change wakes the scheduler,
   - a productive pass re-runs immediately while a non-productive pass does not busy-loop,
   - overlapping wakes coalesce into a single additional pass (no double-processing).

## Out of scope
- Changing which work the scheduler picks or the ordering/priority logic — only the wake/timing mechanism changes.
- Live board UI refresh (that is issue #168).

## Acceptance criteria
- The scheduler performs a pass promptly when any listed event fires, with the timer tick remaining only as a fallback.
- A productive pass can immediately trigger another pass; a no-op pass waits for the next tick/event.
- No overlapping scheduler iterations can double-pick the same work.
- The automated tests above pass, and existing behavior (tick fallback cadence, work picking) is unchanged.

