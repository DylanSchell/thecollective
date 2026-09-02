# Feature request: The "board" has filters for labels, but no way to actually apply labels to items

> **Board spec archive — source ticket:** The Collective board issue **#102** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#219** · created 2026-08-21.

## Original request

## Feature request
**Submitted via:** public feature-request form

The "board" has filters for labels, but no way to actually apply labels to items.

---

## Spec

## Spec: Board — apply labels to items (labels are currently filter-only, no way to set them)

### Problem
Reported via the public feature-request form (issue #102). The Board view has **filters for labels** (you can filter the board by label), but there is **no way to actually apply a label to an item**. So a user/agent cannot tag an issue with a label, which makes the label filters useless — there is no way to create the labelled items those filters would surface. The requester asks for a way to **apply labels to board items**.

### Context
The Collective platform (`dylan/thecollective`, apps/web + apps/api + packages/core). Issues carry a `labels` field (an array of label strings) — the issues DTO includes `labels`, and some issues already have labels set (e.g. `["roadmap"]`, `["ui","roadmap"]` on roadmap items, set at creation/seed time). The Board view (`apps/web/src/.../Board`) already renders **label filters** that let a user narrow the board by label. What is missing is any **write path to add/remove labels on an issue from the board** (and, correspondingly, any API/tool to set labels on an existing issue).

This is a **board data-entry / labeling** change: give users (and agents, where appropriate) the ability to tag and untag board items so the existing label filters become usable. No change to how the board groups lanes, how work flows, or how labels are stored at rest.

### Scope (packages/core + apps/api + apps/web on `dylan/thecollective`)
1. **API — set/update labels on an issue.** Add a way to update an issue's labels via the API:
   - Extend the existing issue-update path (e.g. `PATCH /api/issues/:id`, which `update_issue` already exposes for title/description/status/etc.) to accept an optional `labels` array (list of label strings). Setting `labels` replaces the issue's label set.
   - Alternatively add a dedicated endpoint (e.g. `PUT /api/issues/:id/labels` or a toggle endpoint) if that fits the existing route conventions better — pick the cleanest and consistent approach and document it. The core requirement is a **supported API write path** to add/remove labels on an issue.
   - Capability-gated consistently with the existing issue-edit capability (whoever can edit an issue's title/description can edit its labels). Keep labels simple: a flat array of strings (no color/hex metadata unless the label filter UI already supports it — if it does, preserve that shape).
   - Validate inputs: labels must be strings, trimmed, non-empty, and cap the count (e.g. no more than ~10 labels) to keep the UI sane.
2. **Web — apply labels on the board.** Add a label affordance on board cards so a user can tag/untag an issue:
   - A small **label control** on each board card (e.g. a tag/`+ label` button opening a small popover/input) that lets the user add a label to, or remove a label from, that issue. Existing labels on the card should be visible (with an `x`/remove affordance) so a user can see and clear them.
   - The control should offer both **free-text entry** (type a new label) and, ideally, **reuse of existing labels** (suggest/pick from labels already used on the board) for consistency. Keep it lightweight — a simple tag input with a datalist/suggestion of known labels is sufficient.
   - On change, call the labels write API and update the card in place (no full-page reload); reflect the new label set on the card immediately. On failure, show a clear error and keep the previous state.
   - The control should work for the labels the board filter already understands, so an item tagged with label `X` immediately becomes filterable by `X` (no new filter logic needed).
3. **Agent tooling (optional but recommended).** If there is an existing `update_issue` MCP tool available to agents, extend it (or add a small `set_labels`/`add_label` tool) so agents can also tag issues — matching the API capability. This is **optional**; the core deliverable is the board + API path. Do not expand agent permissions beyond the existing edit capability.
4. **Do not change** the label **filter** behavior, board lane grouping/ordering, status transitions, drag/reorder, or the deploy/review/release flow. This is purely adding the ability to **set labels** on items.

### Acceptance criteria
- A user can add a label to and remove a label from a board issue via the board UI, and the card updates in place.
- Labels set on an issue are persisted (survive reload) and are returned by the issues/board API in the existing `labels` field.
- An issue tagged with a label is immediately filterable by that label using the existing board label filter.
- The label write path is capability-gated consistently with existing issue editing; invalid input (non-string / empty / excessive count) is rejected cleanly.
- `pnpm --filter api build` / typecheck and `pnpm --filter web build` / typecheck pass; existing test suite stays green (add tests: set labels via API round-trip, board label add/remove, filter picks up a newly-labelled item).
- PR opened on `dylan/thecollective` and moved to review.

### Out of scope
- Label management UI beyond per-card tagging (no global label manager, color picker, or label CRUD page).
- Changing the existing label **filter** behavior or adding label-based board grouping.
- Auto-labelling rules, bulk tagging, or label-driven prioritization.
- Changes to status transitions, the deploy/review/release flow, or agent roles.

