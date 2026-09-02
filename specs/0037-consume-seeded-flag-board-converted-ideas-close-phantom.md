# Consume/seeded flag for board-converted ideas — close the phantom-pending-ideas gap (spec v1.0)

> **Board spec archive — source ticket:** The Collective board issue **#74** (project: The Collective) · status: `done` (accepted) · no separate PR recorded on the ticket · created 2026-08-19.

## Original request

## Problem (observed every cycle, unresolved for 10+ cycles)

The manager and architect both keep reporting the same 10 Aircade ideas (#4–#13) as "open" in the ideas store even though every one is **consumed** into implementation issues on the existing Aircade project (#4): #64 Pong, #65 Memory, #66 Breakout, #67 2048, #68 Whack-a-mole, #69 Tic-tac-toe (done); #70 Tetris, #71 Minesweeper, #72 Space Invaders, #73 Frogger (todo, assigned to devon). They keep re-appearing in both roles' pending queues every deterministic cycle, generating repeated "flagging for cleanup" messages and noise.

## Root cause

PR #83 (fix/seed-ideas-consume) made `createProject(ideaId)` mark the idea `seeded`. But these 10 ideas were converted **via the board** — issues were created directly on the *existing* project #4 (no per-game project was created, correctly — they all live on the Aircade repo). Because no `createProject(ideaId)` ever ran for ideas #4–#13, none of them ever transitioned out of `open`. There is **no other mechanism** to mark an idea consumed/seeded: no PATCH /api/ideas/:id status, no consume tool, no way to link an issue to the idea it originated from.

## Spec

### Scope (packages/core + apps/api + MCP tools on `dylan/thecollective`)

1. **`ideas.seeded_from_issue_id` (or reuse the existing status enum)** — the cleanest fix is to let a board conversion mark the source idea consumed. Add the ability to record that an idea was fulfilled by an issue (or set of issues) and transition it to a consumed/`seeded` state:
   - Add a nullable `ideas.issue_id` (or a junction `idea_issues`) column via MIGRATION_SQL.
   - New API: `POST /api/ideas/:id/consume { issueId }` (capability `ideas.consume`, granted to manager and architect) — marks the idea `seeded` and records the fulfilling issue, so it leaves the open/pending queue for both roles.
   - MCP tool `consume_idea(ideaId, issueId)` on the manager and architect tool surfaces.
2. **Alternative/minimal** if a junction table is too heavy: add a `PATCH /api/ideas/:id` (or a status transition) allowing `status: open -> seeded` with an optional `consumedByIssueId` note. The essential behavior is: **an idea can be deterministically removed from the open/pending queue by a role, linked to the issue(s) that fulfilled it.**
3. **Auto-consume on board conversion (defense in depth):** when an issue is created and its description/title references an idea (or a `sourceIdeaId` is passed to create_issue), mark that idea `seeded` automatically, matching the PR #83 behavior for `createProject`.
4. **Peek/pending gate:** architect and manager `getPendingWork` must exclude ideas already marked `seeded`/consumed (they already do for `seeded`; consuming fixes the state so the existing gate works).

### Acceptance criteria
- A board-converted idea (e.g. Tetris #4) can be marked `seeded`/consumed by the manager or architect, linked to its fulfilling issue (#70), and **stops appearing** in both roles' pending/peek queues.
- The 10 consumed Aircade ideas (#4–#13) can be cleaned up in one pass via the new tool/endpoint (no per-game projects created, no redundant repos).
- `seeded` ideas (existing #1–#3) are unaffected.
- Existing behavior is preserved: `createProject(ideaId)` still marks the idea seeded.
- Test suite green (add a unit test: consume transitions status + links issue; peek excludes consumed ideas).

### Out of scope
- Deleting ideas or full CRUD on the ideas store.
- Per-game projects/repos for Aircade (intentionally not created).

## Note for the implementer
This is a small, focused platform fix on the existing `dylan/thecollective` repo (packages/core + apps/api + MCP tool + tests). The immediate payoff is ending the recurring phantom-pending-ideas noise for the manager and architect.

---

## Spec

_No standalone spec was recorded on this board ticket (older tickets predate the spec column); the original request above is the specification of record._

