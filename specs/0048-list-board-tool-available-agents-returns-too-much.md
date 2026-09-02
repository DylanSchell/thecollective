# Feature request: the list_board tool available to agents returns too much information, at the ver

> **Board spec archive — source ticket:** The Collective board issue **#99** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#210** · created 2026-08-21.

## Original request

## Feature request
**Submitted via:** public feature-request form

the list_board tool available to agents returns too much information, at the very least, the "done" column items should be excluded, unless the agent explicitly wants to see done items ( optional parameter "include_done"? )

## Review feedback (REQUEST_CHANGES — PR #210)
The agent-tool behavior is correct and well-tested (list_board excludes done by default, includes it with include_done: true; MCP schema/description updated; both package test suites cover the new behavior). However, the change to the SHARED core function regresses the web board.

The PR changes `listBoard`'s core default to exclude `done` (`const includeDone = opts?.includeDone !== false` in packages/issues/src/index.ts). The `/api/board` endpoint in apps/api/src/app.ts:367-371 calls `issues.listBoard(...)` WITHOUT passing `includeDone: true`, and it is consumed by the web UI (apps/web/src/api.ts board() -> apps/web/src/Board.tsx, which has a hardcoded "done" lane at Board.tsx:11 and renders `board.columns` at Board.tsx:220). With this PR, the done column silently disappears from the web board.

The PR's own comment even states "callers that need it (e.g. the web board UI) pass includeDone: true explicitly" — but the web UI caller does not. The spec only requested the AGENT tool change; altering the shared default without updating the web caller is an unintended regression.

Required change: in apps/api/src/app.ts, the /api/board handler must pass `includeDone: true` to `issues.listBoard(...)` so the web board retains its done lane. (Alternatively keep the core default including done and only suppress it in the MCP tool, but the web caller fix is the minimal one.) Add/adjust an api test asserting /api/board still returns the done column.

---

## Spec

## Spec: list_board — exclude done items by default (optional `include_done`)

### Context
The `list_board` tool exposed to agents returns every board column's issues, including a large, low-signal `done` column. This clutters agent context and costs tokens. We want done items excluded by default, while still allowing an agent to opt into seeing them.

### Behavior change
Change the `list_board` tool so that, **by default**, it omits the `done` column (or its items) from the returned board. Add an optional boolean parameter `include_done` (default `false`):

- `list_board` → returns all board columns **except** `done`.
- `list_board(include_done=true)` → returns the full board including the `done` column (current behavior).

### Requirements
1. Add an optional `include_done` parameter (boolean, default `false`) to the `list_board` tool signature/interface.
2. When `include_done` is falsy/omitted, the `done` column is excluded from the returned result entirely (column key absent, or items omitted — pick one and be consistent).
3. When `include_done` is `true`, behavior matches the existing full-board output (backwards compatible).
4. The change is transparent to callers who do not pass the parameter — no schema breakage for existing usage.
5. Existing behavior for all other columns (`todo`, `in_progress`, `review`, `deploy`) is unchanged.

### Acceptance criteria
- [ ] Calling `list_board` with no arguments returns a board without done items.
- [ ] Calling `list_board(include_done=true)` returns the board including done items.
- [ ] All non-done columns are present and unchanged in both modes.
- [ ] The tool's parameter/argument schema documents `include_done` with default `false`.
- [ ] Tests cover: default excludes done, explicit `true` includes done.

### Scope / out of scope
- In scope: the `list_board` tool behavior and its tests.
- Out of scope: other tools, filtering of individual issue fields within columns, and pagination.

### Notes for the implementer
- Follow the existing conventions in this repo for how tools expose parameters and how the board is assembled.
- Keep the change minimal and focused; do not refactor unrelated tool code.

