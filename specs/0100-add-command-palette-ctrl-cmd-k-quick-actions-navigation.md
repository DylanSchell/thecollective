# The Collective: add a command palette (Ctrl/Cmd-K) for quick actions and navigation

> **Board spec archive — source ticket:** The Collective board issue **#360** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#280** · created 2026-09-01.

## Original request

**Feature suggestion (architect) for The Collective.** Duplicate-checks performed in order: (1) list_merged_feats(projectId=3), (2) list_rejected_ideas(projectId=3), (3) the open backlog. This deliberately avoids the previously-rejected WIP limits, duplicate/clone issue, dark mode, due-date tracking, dependency-graph tracking, bulk multi-select operations, and threaded-comments ideas, and overlaps none of the shipped features.

The web UI ships a cross-project **global search box** ("/" shortcut — returns grouped *search results* only) and **board keyboard shortcuts** (act on the focused card). There is no single launcher to *run actions* from anywhere. Add a **command palette** (Ctrl/Cmd-K, plus a top-nav trigger) that lets the operator invoke quick actions and jump across the app without reaching for the mouse.

What already exists and is NOT being duplicated: cross-project global search (returns issues/projects/releases/PRs *results*, executes nothing), keyboard shortcuts for board/issue actions (act on the currently focused card, not a global launcher), saved named board views, reusable templates + recurring issues, releases, and the pinned shared top nav. The palette *composes* these as commands rather than replacing search; global search stays the results surface. It does NOT propose any rejected idea.

Scope:
- A pure, dependency-free command-registry module (unit-tested independently of the UI) exporting a typed list of commands — each with id, title, keyword aliases, a group (Create / Navigate / Views / Releases), and a `run` callback — plus a pure `searchCommands(query, commands)` matcher (title > alias > group ranking, deterministic ties, capped results).
- Commands include: New issue (optionally pre-filled from a template, reusing the existing template picker), New recurring issue, and Navigate to Board, each Project, Releases, Changelog, Agents, Analytics, plus toggling/switching saved named views. Commands dispatch through the existing routes/APIs (no new write endpoints required for v1).
- A modal palette opened with Ctrl/Cmd-K (and a small top-nav button), with debounced `searchCommands` filtering, up/down + Enter keyboard selection, Esc to dismiss, and an empty state. On the board view the palette defers to the board's own focused-card shortcuts (complementary, not a replacement), so the existing "/" board search and card shortcuts are unaffected.
- Accessible: focus trap, ARIA listbox semantics, returns focus to the trigger on close.

Tests for the registry and `searchCommands` (empty query, keyword/alias match, group grouping, ranking, cap, deterministic ties) and a smoke test that Ctrl/Cmd-K opens the palette and Enter runs the highlighted command.

Acceptance: from any page the operator can open the command palette with Ctrl/Cmd-K, type to filter commands, and run quick actions (create issue, jump to project/releases/etc., switch saved views) without a mouse, while global search and board card shortcuts keep working unchanged.

## Review feedback (REQUEST_CHANGES — PR #280)
The implementation is excellent overall: the pure command-registry module (commandPalette.ts) with the searchCommands matcher (title>alias>group ranking, deterministic ties via id, MAX_COMMANDS cap) is clean, dependency-free, and thoroughly unit-tested — all 19 tests pass. The modal (CommandPalette.tsx) implements debounced filtering, ARIA combobox/listbox/option semantics with aria-activedescendant, a focus trap, up/down + Enter + Esc handling, and an empty state. Commands (New issue, New recurring, board/project/changelog/agents/analytics navigation, saved views, releases) all dispatch through existing routes/APIs, and the board defers its own shortcuts while the palette is open (paletteOpen guard). All referenced identifiers exist and the ViewDto project_id mapping is correct.

One spec requirement is NOT met, however. The spec's accessibility bullet requires "returns focus to the trigger on close." The code does not do this — despite comments claiming it does.

- apps/web/src/App.tsx:425 — `onClose={() => setPaletteOpen(false)}` just hides the palette; it never restores focus to the "⌘K Commands" trigger button (App.tsx:292). The comment on lines 419-420 ("onClose returns focus to the trigger") is inaccurate.
- apps/web/src/CommandPalette.tsx:57-59 (`run`) and :73-75 (Escape handler) both call `onClose()` directly with no focus restoration, and the outside-click backdrop also calls `onClose`. On every close path the modal unmounts (open=false returns null) and focus falls to <body>, not the trigger.

Please implement focus return to the trigger button on close (e.g. hold a ref to the trigger and call `.focus()` when the palette closes), and update the misleading comments. Once that accessibility requirement is satisfied the change will meet the spec.

---

## Spec

# Spec: Command Palette (Ctrl/Cmd-K)

## Goal
A global command palette, opened with Ctrl/Cmd-K (or a top-nav trigger), that lets the operator run quick actions and navigate anywhere from any page without the mouse. It COMPOSES existing routes/APIs as commands; it does NOT replace the global search box (which stays the results surface) or the board's focused-card shortcuts.

## Non-goals
- No new write endpoints for v1 — commands dispatch through existing routes/forms/APIs already shipped (issue create, template picker, recurring-issue creation, named-view switching, navigation routes).
- Does not replace or alter: the "/" global search, board keyboard shortcuts (h/l lane nav, card actions), saved named views, templates, recurring issues.
- No mouse-only flows; the palette must be fully keyboard-operable.

## Architecture

### 1. Command registry (pure module, unit-tested, no UI/DOM imports)
File: e.g. `web/src/commands/commandRegistry.ts`

Export a typed `Command` shape:
```
interface Command {
  id: string;
  title: string;              // human label shown in the list
  keywords?: string[];        // extra search aliases (synonyms, "goto", "jump")
  group: 'Create' | 'Navigate' | 'Views' | 'Releases';
  shortcut?: string;          // optional display hint, non-binding
  run: (ctx: CommandContext) => void | Promise<void>;
}
```
`CommandContext` carries what a command needs to dispatch (current project id if on a project route, and injected deps for navigation/route push so the module stays pure and testable — the run callbacks should call injected `navigate(path)` / `openDialog(name, payload)` rather than touching globals directly).

Export `buildCommands(ctx): Command[]` returning the v1 command set:
- **Create**: `New issue` (opens existing new-issue dialog, optionally pre-filled from template via existing template picker), `New recurring issue` (reuses recurring-issue creation from #321).
- **Navigate**: `Board`, each Project (one command per project, built from the project list passed into ctx), `Releases`, `Changelog`, `Agents`, `Analytics`.
- **Views**: toggle/switch saved named board views (reuse the saved-views store from #344) — one command per saved view, plus `Manage views` if a management route exists.
- **Releases**: `Create release` if that dialog/route exists; otherwise omit the group's create command (do not invent endpoints).

Order the array deterministically (group order Create→Navigate→Views→Releases, then alphabetical by title within a group) so snapshot tests are stable.

### 2. Search matcher (pure, dependency-free, unit-tested)
`searchCommands(query: string, commands: Command[]): Command[]`
- Empty/whitespace query → return the full list in registry order (the "default" view), capped.
- Match against title, keywords, and group. Ranking precedence: title-prefix > title-substring > keyword > group. Within equal rank, preserve registry (deterministic) order.
- Case-insensitive; trim query. Cap results at a constant (e.g. 12) and return at most that many.
- Return `[]` when nothing matches (drives the empty state).
- No side effects, no randomness — same input → same ordered output.

### 3. Palette UI (modal)
- Trigger: global keydown listener for Ctrl/Cmd+K on document; plus a small icon button in the shared pinned top nav.
- Modal with: text input (auto-focused), results list rendered as an accessible `role="listbox"` with `role="option"` items grouped by `group` headers, and an empty state ("No commands match \"…\"").
- Keyboard: ArrowUp/ArrowDown move the active option (wrapping), Enter runs the active command and closes, Esc closes. Typing debounced (~100ms) feeds `searchCommands`.
- Active option gets `aria-activedescendant`; list is `aria-expanded`; dialog has `role="dialog"` + `aria-modal="true"` and an accessible label.
- Focus management: on open, focus moves into the input; a focus trap keeps Tab within the dialog; on close, focus returns to the element that opened it (nav button or body if opened via hotkey).
- Running a command: invoke `command.run(ctx)`, then close and reset query/selection.

### 4. Coexistence with existing shortcuts (critical, do not regress)
- The global Ctrl/Cmd-K listener must not interfere with "/" global search or board card/lane shortcuts (h/l, Esc-always-works guard from #243). When the palette is OPEN, its own keydown handling wins for ArrowUp/Down/Enter/Esc (stopPropagation/preventDefault for those keys only while open).
- On the board view, opening the palette must not steal focus from or cancel the board's focused-card state in a way that breaks returning to it; on close, board focus/behavior is preserved.
- Esc: while palette open, Esc closes the palette only (it must not also trigger a board action). Confirm the existing Esc guard does not double-fire.

## Tests
- `searchCommands`: empty query returns ordered full list (capped); title-prefix beats substring; keyword/alias match; group match; ranking order; result cap; deterministic ties; no-match returns [].
- `buildCommands`: groups present and ordered; one Navigate command per project from injected project list; no duplicate ids.
- Component smoke test: Ctrl/Cmd-K opens the palette; typing filters; ArrowDown+Enter runs the highlighted command's `run` (assert injected spy called); Esc closes and restores focus to trigger.
- Regression note to verify by hand/test: "/" global search still works, and board h/l + card shortcuts still work on the board page after the palette feature ships.

## Acceptance criteria
1. From ANY page, Ctrl/Cmd-K opens the palette; a top-nav button also opens it.
2. Operator can type to filter and, via keyboard only, run: create issue (optionally from template), create recurring issue, navigate to Board / each Project / Releases / Changelog / Agents / Analytics, and switch saved named views.
3. Palette is accessible: focus trap, ARIA listbox, active-descendant, focus returned to trigger on close.
4. Empty query shows the grouped default list; no-match shows an empty state.
5. Global "/" search and board keyboard shortcuts (h/l, card actions, Esc guard) are unchanged and still work.
6. Registry + `searchCommands` are pure modules with unit tests; the palette has an interaction smoke test.

## Definition of done
PR includes: registry + matcher modules, palette component + nav trigger + global hotkey wiring, unit + smoke tests, and a note confirming the "/" search and board-shortcut regression checks passed. Merge is gated on the architect's evidence-based review of the exact diff.

