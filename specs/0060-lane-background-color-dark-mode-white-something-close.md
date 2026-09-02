# Feature request: lane background color in dark mode is white, or something close to white, this m

> **Board spec archive — source ticket:** The Collective board issue **#124** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#225** · created 2026-08-22.

## Original request

## Feature request
**Submitted via:** public feature-request form

lane background color in dark mode is white, or something close to white, this makes the white text very hard to read. similar for the main buttons, in dark mode, the button color seems whitish with white text. this makes the text on the buttons unreadable.

---

## Spec

## Spec: Fix dark-mode contrast — lane backgrounds and primary buttons are white/near-white with white text

### Problem
Reported via the public feature-request form (issue #124). In **dark mode**, board **lane backgrounds** render white or near-white, and the **primary/main buttons** also render whitish — while the foreground text stays white. The result is unreadable white-on-white text on both the lanes and the buttons. The user's theme (light/dark) is being honored for text but not for the surfaces, so the contrast collapses.

### Context
The Collective platform (`dylan/thecollective`, apps/web). The Board view (`apps/web/src/.../Board`) renders lanes (columns) and each lane contains a header and issue cards. The app supports a dark mode via CSS custom properties / a theme token set (e.g. `--color-*` / `--surface-*` variables in a tokens or theme stylesheet). The bug is that the **lane background** and the **primary button background** resolve to a light/white token even when dark mode is active, so the light text sits on a light background. This is a styling/contrast defect only — no change to data, board semantics, or behavior.

### Scope (apps/web on `dylan/thecollective`)
1. **Locate the theme tokens.** Find where background/surface and text color tokens are defined and how dark mode selects them (CSS custom properties toggled by a class/attribute like `[data-theme="dark"]`, `.dark`, or a `prefers-color-scheme` block). Identify the tokens used by:
   - **Board lanes** (the column background) and their cards.
   - **Primary buttons** (the main action buttons) and their text color.
2. **Fix the dark-mode values** so surfaces are genuinely dark and text is readable:
   - In dark mode, lane background (and any near-white surface) must be a **dark** token (e.g. a dark gray surface), with light text remaining readable against it. Keep a clear but subtle contrast between lanes and the page background so the column structure stays visible.
   - In dark mode, primary buttons must use a **dark-appropriate accent/surface** with **readable (light) text** — the button background and its text color must have sufficient contrast (aim for WCAG AA, ~4.5:1, on button text).
   - Verify the same elements still render correctly in light mode (no regression to the light theme).
3. **Do not** change the text color to dark to "fix" the contrast on a white background — the correct fix is to make the dark-mode **surfaces** dark. Light mode behavior must remain unchanged.
4. **Do not** change any board logic, data, API, or behavior — this is CSS/token-only.

### Acceptance criteria
- In dark mode, board lanes render with a **dark** background; lane header text and card text are clearly readable against it (no white-on-white).
- In dark mode, primary/main buttons render with a dark-appropriate background and **readable light text** (WCAG AA contrast on button text).
- Light mode is unchanged (lanes and buttons still look as they do today).
- `pnpm --filter web build` / typecheck pass; existing test suite stays green. Add a small test if the repo has a pattern for asserting theme tokens/contrast; otherwise visually verify via the dev server in both themes.
- PR opened on `dylan/thecollective` and moved to review.

### Out of scope
- Changing dark-mode text colors to compensate (surfaces get fixed, not text).
- Redesigning the theme system, adding new theme options, or touching board data/API/behavior.
- Any change to light mode.

