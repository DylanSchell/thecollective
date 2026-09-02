# Feature request: add a "spec" label to issues that carry a spec, click on these issues should pop

> **Board spec archive — source ticket:** The Collective board issue **#90** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#179** · created 2026-08-20.

## Original request

## Feature request
**Submitted via:** public feature-request form

add a "spec" label to issues that carry a spec, click on these issues should pop up a detail view showing issue details, including the spec text.

---

## Spec

## Spec: Board — "spec" badge on issues that carry a spec + detail view showing the spec text

### Problem
Reported via the public feature-request form (issue #90). On the board, issues that carry a **spec** (an architect-written plan attached to the issue) are indistinguishable from issues without one — there is no indicator, and there is no way to see the spec text from the board. The requester asks to:
1. Add a **"spec" label** (badge) to issues that carry a spec, and
2. Make **clicking those issues pop up a detail view** showing the issue details, **including the spec text**.

### Context
The Collective platform (`dylan/thecollective`, apps/web + apps/api). The Board view (`apps/web/src/.../Board`) renders issues grouped by status lane (todo / in_progress / review / deploy / done). Issues have an architect-authored `spec` field (set via `update_issue` / the `spec` field in the issues store/API) plus a `spec_rank` (junior|senior). Many issues carry a spec (e.g. the feature-request form items, spec-tracker items); many do not (plain chores, review-tracker items). Today the board card gives no indication of whether an issue has a spec and no way to read it.

This is a **presentation/discoverability** change on the board: surface the spec as a badge and expose the spec text in an issue detail view. No change to how specs are written, ranked, or used to gate work.

### Scope (apps/web + apps/api on `dylan/thecollective`)
1. **"spec" badge on board cards.** For each board card whose issue **carries a spec** (a non-empty `spec` field), render a small **"spec" label/badge** on the card (e.g. a chip or tag, visually distinct, with a tooltip/title like "Has a spec"). Issues without a spec show no badge.
   - The board card must know whether the issue has a spec — the board payload/issue DTO already carries `spec` (and `spec_rank`); if it is stripped from the board/list payload, include a boolean/has-spec field (and the spec text, or a way to fetch it — see #3) in the board API response so the UI can render the badge.
2. **Click → detail view popup.** Make clicking an issue card (at minimum the spec-badged ones; ideally any card) open a **detail view** (modal / drawer / detail pane) showing the issue details **including the spec text**:
   - Show the standard issue details: title, description, project, status/priority, assignee, labels, timestamps (as available from the issue payload).
   - When the issue carries a spec, render the **full spec text** in the detail view in a readable, scrollable block (the spec is already written in Markdown-style prose; render it as-is / formatted, not a raw JSON blob). If the issue has no spec, show a clean "No spec" state (or omit the section) — never a broken/empty view.
   - The detail view opens on card click and closes cleanly (close button, Escape, backdrop click), and does not break the existing board interactions (drag/reorder, cross-lane drag, in-lane reorder).
3. **Data availability.** Ensure the spec text reaches the web UI:
   - If the issues/board API already returns `spec`, use it directly in the card badge + detail view.
   - If `spec` is not included in the list/board payload (only in the single-issue read), either include it (or a `hasSpec` flag + spec text) in the board response, or add a way to fetch it for the clicked issue (e.g. the existing single-issue endpoint `GET /api/issues/:id`). Prefer the least new plumbing — including the spec text in the board payload is simplest.
4. **Do not change** board drag/reorder, status-transition rules, the spec-writing gate, spec_rank routing, or agent tooling/roles. This is purely a board presentation/discoverability change.

### Acceptance criteria
- A board card whose issue carries a spec shows a visible **"spec"** badge; a card without a spec shows none.
- Clicking an issue card opens a detail view showing the issue's details **and its full spec text** when one exists; an issue without a spec shows a clean no-spec state (no broken view).
- The detail view opens/closes cleanly and does not interfere with existing board drag/reorder behavior.
- The spec text is rendered readably (not a raw JSON/string blob), including for multi-paragraph specs.
- `pnpm --filter api build` / typecheck and `pnpm --filter web build` / typecheck pass; existing test suite stays green (add a test: issue with a spec renders the badge + detail view shows the spec text; issue without a spec renders no badge + clean no-spec state).
- PR opened on `dylan/thecollective` and moved to review.

### Out of scope
- Editing/authoring specs from the board (specs are written by the architect via `update_issue`).
- Changing the spec gate, spec_rank routing, or the review/deploy workflow.
- Rendering PR/CI details in the detail view, or adding a separate spec page/route.

