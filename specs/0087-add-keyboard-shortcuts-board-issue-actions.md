# Add keyboard shortcuts for the board and issue actions

> **Board spec archive — source ticket:** The Collective board issue **#243** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#266** · created 2026-08-29.

## Original request

Add keyboard shortcuts to the Collective board so the operator can navigate lanes and act on issues without reaching for the mouse.

What already exists and is NOT being duplicated: board free-text search + status-lane filters, priority/assignee/label filters, drag-and-drop reorder, board live-refresh, activity feed / per-project changelog, deployment-config screen, release changelog, and agent-roster health. Threaded issue comments are suggested separately; keyboard shortcuts are a distinct interaction layer and do not overlap with any of the above.

Scope:
- A keymap (e.g. j/k move selection through issues, g+[lane] jump to a lane, / focus search, n new issue, ? show the shortcut help overlay).
- Selected-card highlighting on the board and Enter to open the selected issue detail; Esc closes overlays.
- A shortcut help modal listing all bindings; ensure shortcuts are disabled when typing in inputs/textarea so they don't collide with normal editing.
- A pure keymap/help-table builder unit-tested independently of the UI.

Acceptance: an operator can select and move between issues and lanes, focus search, and open an issue detail using only the keyboard, with a discoverable help overlay.

---

## Spec

# Keyboard shortcuts for the board and issue actions

## Objective
Let the operator drive the Collective board (lane navigation, issue selection, search, opening issue detail, closing overlays) entirely from the keyboard, with a discoverable help overlay. This is a distinct interaction layer over the existing board; it must not regress existing filters/search/drag-and-drop.

## Background / non-goals
Do NOT re-implement or modify: board free-text search + status-lane filters, priority/assignee/label filters, drag-and-drop reorder, board live-refresh, activity feed/changelog, deployment-config screen, release changelog, agent-roster health, or threaded issue comments. This issue only adds the keyboard interaction layer.

## Functional requirements

### 1. Keymap (default bindings)
- `j` / `k` — move selection down/up through issues in the currently focused lane.
- `h` / `l` — move selection to the previous/next lane (wraps at the ends).
- `g` then a lane key (e.g. `g t` todo, `g i` in_progress, `g r` review, `g b` backlog, `g d` done if present) — jump directly to that lane and select its first issue.
- `/` — focus the free-text search box.
- `n` — open the "new issue" action (same handler as the existing New Issue control).
- `Enter` — open the selected issue detail.
- `Esc` — close any open overlay/modal and return focus to the board; if no overlay is open, clear the current selection.
- `?` — toggle the shortcut help overlay.

All bindings are centralized in a pure keymap module (see "Pure builder" below) so they can be listed in the help overlay and tested without a DOM.

### 2. Selection state and highlighting
- The board maintains a single "selected" issue (id) scoped to the currently focused lane.
- The selected card gets a visible highlight style (e.g. ring/border) distinct from hover.
- Selection persists across board live-refresh re-renders as long as the issue is still visible in the filtered board; if it disappears (filter/search/refresh), selection clears gracefully without error.
- `Enter` on a selected card opens that issue's detail (reuse the existing detail/drawer mechanism).

### 3. Overlay / escape handling
- `Esc` closes whichever overlay is topmost: help overlay, issue detail, any modal. When nothing is open it clears selection.
- Keyboard handlers must not interfere with normal editing.

### 4. Input collision guard (critical)
- All global shortcuts are DISABLED while focus is inside an `<input>`, `<textarea>`, or any `contentEditable` element, EXCEPT `Esc` (which still closes overlays / blurs). This prevents `j`/`k`/`n`/`/` from clobbering typing. The guard is a shared helper, unit-tested.

### 5. Shortcut help overlay
- A modal listing every binding (key(s) -> action, one row each), triggered by `?` and closed by `Esc`/click-outside/close button.
- Rendered from the same pure keymap table used for dispatch, so help text and actual bindings never drift.

## Pure builder (unit-tested, DOM-independent)
- `buildKeymap()` returns a flat map of canonical key-combo -> action id (e.g. `{ 'j': 'selectNext', 'g t': 'jumpTodo', ... }`).
- `buildHelpTable(keymap, actionLabels)` returns the ordered rows for the help overlay (combo, label, description).
- `isEditableTarget(el)` — DOM-aware helper returning true when `el` is an input/textarea/contentEditable; used by the guard and unit-tested.
- These live in a dedicated package/file (e.g. `packages/web/.../keymap.ts` or the app's existing pure-helpers location) with no DOM imports so they are trivially testable.

## Acceptance criteria
1. Using only the keyboard, an operator can: move selection between issues (`j`/`k`), between lanes (`h`/`l`), jump to a lane (`g <lane>`), focus search (`/`), and open the selected issue detail (`Enter`).
2. Selected card is visibly highlighted and remains stable across live-refresh.
3. `Esc` closes the open overlay and clears selection when nothing is open.
4. Typing in any input/textarea never triggers a global shortcut (except `Esc`).
5. `?` opens a help modal listing all bindings; the modal's content is generated from the same keymap used for dispatch.
6. Pure keymap/help-table/editable-guard functions have unit tests passing under CI.
7. Existing board features (search, filters, drag-and-drop, refresh) continue to work; no regression.

## Suggested implementation notes
- Add the keydown listener at the board container level (or window) once, delegating to the guard + dispatcher.
- Reuse existing issue-detail and New-Issue UI entry points rather than duplicating them.
- Keep the keymap module framework-agnostic for testability; wire it into the React component.
- Follow the repo's existing test conventions (same test runner as neighboring packages).

