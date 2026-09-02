# Feature request: list_issues tool available to agents lists all issues, when an agent is instruct

> **Board spec archive — source ticket:** The Collective board issue **#98** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#202** · created 2026-08-21.

## Original request

## Feature request
**Submitted via:** public feature-request form

list_issues tool available to agents lists all issues, when an agent is instructed to work on a single issue, it is forced to read all issues ( even closed ones ) cluttering up the context with useless information, ensure that there is also a singular get_issue, that takes a single issue id, so agents can get focused information without getting lost.

---

## Spec

## Spec: Add a singular `get_issue` tool so agents can read one issue without listing everything

### Problem
Reported via the public feature-request form (issue #98). The `list_issues` tool available to agents returns **all issues**. When an agent is instructed to work on a **single issue**, it is forced to read every issue — including closed/done ones — cluttering the agent's context with useless information and making it easy to get lost. The requester asks for a **singular `get_issue`** that takes a single issue id, so agents can get focused information without reading the whole list.

### Context
The Collective platform (`dylan/thecollective`, apps/api + MCP tools). Agents (the pi runtime in `integrations/pi`) receive a set of MCP/Collective tools to read and act on the board. Today there is a `list_issues` tool that returns issues (optionally filtered, but by default the full set including closed items). The issues API already has a **single-issue read path** — `GET /api/issues/:id` (used by the web board detail view, e.g. the spec-detail work of issue #90) — which returns one issue's full record (title, description, status, priority, assignee, labels, spec, timestamps, etc.). What is missing is a **`get_issue` tool on the agent tool surface** that calls that single-issue read so an agent can pull exactly the one issue it needs.

This is an **agent tooling / discoverability** addition: expose a focused single-issue read to agents. No change to how issues are stored, listed, or transitioned.

### Scope (apps/api + MCP tools on `dylan/thecollective`)
1. **API — ensure a single-issue read exists.** `GET /api/issues/:id` already returns one issue (used by the web). If it is missing or not exposed to the agent runtime, add/provide it. It must return the full single issue record for the given id (the same shape an issue has in `list_issues`), including spec/spec_rank where present. A non-existent id returns 404 (or a clear not-found error).
2. **Add a `get_issue(issueId)` MCP tool to the agent tool surface** (the pi runtime / Collective tools available to agents), alongside the existing `list_issues`:
   - Takes a single `issueId` (required) and returns **that one issue** (its full record), not the whole board.
   - Clear behavior/error on a missing/unknown id (a "no such issue" message), and on an id that the agent has no permission to read (if any visibility gating exists).
   - The tool description should make it the obvious choice when an agent is working on a specific issue ("fetch a single issue by id; prefer this over list_issues when you already know the issue id") so agents naturally avoid loading the entire list.
3. **Optional (recommended, low-risk) — `list_issues` ergonomics.** If it is cheap and non-breaking, give `list_issues` a way to avoid returning everything (e.g. a `status`/`projectId` filter that is already supported, or a `limit`) so an agent can scope the list. This is **optional** — the core deliverable is the singular `get_issue`. Do not change `list_issues`'s existing default behavior in a breaking way (existing callers/tests must keep working).
4. **Do not change** how issues are created/transitioned/reordered, the board, the review/deploy flow, releases, or role/assignment behavior. This is purely adding a focused read tool to the agent tool surface.

### Acceptance criteria
- An agent can call `get_issue(issueId)` and receive exactly that one issue's record (title, description, status, priority, assignee, labels, timestamps, spec/spec_rank where present) — not the whole list.
- Calling `get_issue` with an unknown/non-existent id returns a clear not-found error (no crash, no empty-everything response).
- An agent working on a specific issue no longer needs `list_issues` to see it; `list_issues` behavior is unchanged (or only optionally improved with non-breaking filters).
- `pnpm --filter api build` / typecheck passes; existing test suite stays green (add a test: `get_issue` returns a single issue by id, and a not-found id errors clearly).
- PR opened on `dylan/thecollective` and moved to review.

### Out of scope
- Changing `list_issues`'s default return set in a breaking way, or deleting/archiving issues.
- Changes to issue storage, status transitions, the board, releases, reviews, or role/assignment behavior.
- Adding a delete/edit issue tool (separate concerns).

