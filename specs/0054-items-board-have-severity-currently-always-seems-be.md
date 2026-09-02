# Feature request: Items on the board have a severity? currently it always seems to be "medium" I s

> **Board spec archive — source ticket:** The Collective board issue **#106** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#222** · created 2026-08-21.

## Original request

## Feature request
**Submitted via:** public feature-request form

Items on the board have a severity? currently it always seems to be "medium" I see no way of updating this.

---

## Spec

## Spec: Board — allow setting/updating an item's severity (priority)

### Problem
Reported via the public feature-request form (issue #106). Every item on the Board appears to have a **severity** of "medium" and the requester sees **no way to update it**. The requester asks whether items have a severity and wants a way to change it.

### Context
The Collective platform (`dylan/thecollective`, apps/web + apps/api + packages/core). Issues carry a **priority** field with the allowed values `low | medium | high | urgent` (default `medium`). The Board view (`apps/web/src/.../Board`) renders each issue card and surfaces the priority/severity (it currently reads as "medium" because that is the default). The issue-update API path already exists (e.g. `PATCH /api/issues/:id`, which `update_issue` exposes for title/description/status/priority/assignee, etc.). What is missing is a **discoverable write path in the Board UI** to change an item's severity — the data model and API already support it, but there is no visible control to set it.

This is a **board data-entry** change: give users a way to change the severity/priority of a board item so the field is actually editable. No change to how lanes group, how work flows, or how priorities are stored at rest.

### Scope (apps/web + apps/api on `dylan/thecollective`)
1. **API — set severity/priority on an issue.** Confirm the existing issue-update path accepts `priority` (values `low | medium | high | urgent`). If it already does, no API change is required beyond ensuring the board uses it. If it does not, extend the update endpoint to accept an optional `priority` field and validate it against the allowed enum (reject anything else cleanly). Capability-gate it consistently with existing issue-edit permissions (whoever can edit an issue's title/description/status can edit its priority).
2. **Web — severity control on the board.** Add a visible, discoverable control on each board card so a user can change that item's severity:
   - Show the current severity on the card (it already renders — make it look like a selectable/pill badge, not just static text).
   - Add a small control (a select dropdown, a pill menu, or a cycle button) on the card offering the four values **Low / Medium / High / Urgent**, defaulted to the item's current priority.
   - On change, call the issue-update API with the new `priority` and update the card in place (no full-page reload). On failure, show a clear error and keep the previous value.
   - Visually distinguish the severity levels (e.g. color-coded badge: low/green, medium/amber, high/orange, urgent/red) so different severities are easily readable at a glance.
3. **Agent tooling (optional but recommended).** If there is an existing `update_issue` MCP tool available to agents, ensure it can set `priority` (matching the API). This is **optional**; the core deliverable is the board + API path. Do not expand agent permissions beyond the existing edit capability.
4. **Do not change** lane grouping/ordering (which is status-based), status transitions, drag/reorder, the deploy/review/release flow, or the priority values themselves.

### Acceptance criteria
- A user can change a board item's severity to any of Low / Medium / High / Urgent from the board UI, and the card updates in place to show the new value.
- The chosen severity is persisted (survives reload) and is returned by the issues/board API in the existing `priority` field.
- The four severity levels are visually distinguishable on the card.
- The priority write path is capability-gated consistently with existing issue editing; invalid values (anything outside the four enums) are rejected cleanly.
- `pnpm --filter api build` / typecheck and `pnpm --filter web build` / typecheck pass; existing test suite stays green (add tests: set priority via API round-trip, board severity change updates the card, invalid priority rejected).
- PR opened on `dylan/thecollective` and moved to review.

### Out of scope
- Adding new priority values or a custom severity model (stick to the existing `low | medium | high | urgent` enum).
- Priority-based sorting/grouping of the board or auto-prioritization rules.
- Changing the default priority of newly-created issues.
- Changes to status transitions, the deploy/review/release flow, or agent roles.

