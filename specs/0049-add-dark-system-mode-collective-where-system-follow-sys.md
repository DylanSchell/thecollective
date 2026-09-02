# Feature request: Add a dark and system mode to the collective. where system should follow the sys

> **Board spec archive — source ticket:** The Collective board issue **#100** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#223** · created 2026-08-21.

## Original request

## Feature request
**Submitted via:** public feature-request form

Add a dark and system mode to the collective. where system should follow the system dark or light mode.

---

## Spec

## Spec: Add light / dark / system theme modes to the Collective web UI

### Problem
Reported via the public feature-request form (issue #100). The Collective web app is currently fixed to one theme (light). The requester asks to add a **dark mode** and a **system mode**, where "system" should **follow the operating system's dark/light preference** (via the browser's `prefers-color-scheme` media query). Users who prefer dark UIs (or who follow their OS setting) should be able to use the Collective comfortably.

### Context
The Collective platform (`dylan/thecollective`, apps/web). The web UI is a single-page app (React + Vite, `apps/web`), with pages for the board, dashboard, chat, settings, releases, traces, etc. Styling is done with CSS (plain CSS / CSS variables / a CSS-in-JS or utility approach — confirm which and follow it). The app is currently styled for a light theme only; colors are likely hard-coded (hex/rgb literals) rather than driven by theme variables.

This is a **presentation/theming** change. No change to data, board logic, API, or agent tooling.

### Scope (apps/web on `dylan/thecollective`)
1. **Theme modes.** Add three theme modes to the app:
   - **Light** (default, current appearance).
   - **Dark** — a dark color palette applied across the app.
   - **System** — follow the user's OS/browser preference via the `prefers-color-scheme` media query (auto-switches light/dark as the OS setting changes, live).
2. **Theme state + persistence.**
   - Add a `theme` setting with values `light` | `dark` | `system` (default `system` — matching the feature request that system should follow the OS; or `light` to preserve current behavior — pick and document; `system` is the recommended default since it is the most neutral and matches the request's intent).
   - Persist the user's choice (e.g. `localStorage`) so the theme survives reloads. On first visit (no saved value), use the default.
   - When the mode is `system`, resolve it to the effective light/dark theme from `prefers-color-scheme` **and react live to OS changes** (`matchMedia('(prefers-color-scheme: dark)')` change listener). When the mode is explicit `light`/`dark`, apply that directly (do not follow the OS).
3. **Apply the theme across the whole app.** Theme the entire UI, not just one page: the top-level app shell, navigation/tab bar, board, dashboard, chat, settings, releases, traces, modals, and any shared components. All existing views must remain usable and readable in both light and dark — no unreadable-on-dark text, no broken contrast, no hard-coded-light-only elements left.
4. **Theme selector UI.** Add a visible, discoverable theme control in the app chrome (e.g. in the header/nav/top bar or the settings page — prefer a top-bar toggle/cycle control so it is reachable from any page, and/or a setting on the Settings page). The control must offer all three modes (Light / Dark / System) and show which is currently active (effective theme for System). Keep it simple: a small menu, a three-way toggle, or a cycle button.
5. **Implementation approach (recommended).**
   - Prefer **CSS variables** for the theme tokens (background, surface, text, border, accent, muted, etc.). Introduce a token set and swap the variable values under a `[data-theme="dark"]` (or `.theme-dark`) selector on a top-level element (e.g. `<html>`/`<body>`), so the theme change is a single attribute/class toggle rather than re-skinning each component.
   - If the app currently uses hard-coded colors, convert the shared/common colors to these variables as part of this change (scope the conversion to what is needed to theme the app; you do not need to refactor every file beyond the theme surface).
   - Set `color-scheme: light` / `color-scheme: dark` (and `light dark` for system) on the root so native UI elements (scrollbars, form controls, inputs) render consistently per theme.
   - Apply the effective theme before first paint where possible (e.g. a tiny inline script / early `useEffect` that sets the theme attribute from the saved value before the UI renders) to avoid a flash of the wrong theme.

### Acceptance criteria
- The app has three theme modes: **light**, **dark**, and **system**.
- **System** mode follows the OS/browser `prefers-color-scheme` and updates **live** when the OS setting changes; **light** and **dark** are explicit and do not follow the OS.
- The chosen theme persists across reloads; on first visit the default applies.
- The theme applies consistently across the **entire** app (board, dashboard, chat, settings, releases, traces, modals, nav) — every view is readable in both light and dark (no broken contrast, no unreadable text).
- A visible theme control lets the user switch between the three modes from the app UI and shows the current/effective theme.
- No theme flash on load (theme applied before/at first paint).
- `pnpm --filter web build` / typecheck passes; existing test suite stays green (add a test: the theme setting persists and resolves `system` to the effective theme; the theme attribute/class is applied correctly).
- PR opened on `dylan/thecollective` and moved to review.

### Out of scope
- Theme settings per-agent/role or server-side theme state (this is a per-browser presentation preference only).
- Changes to board logic, the API, agent tooling, or roles.
- A full design-system overhaul / component redesign — this is applying a dark palette to the existing UI.
- Accessibility of the theme control beyond basic keyboard/click usage.

