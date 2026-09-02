# Feature request: link ( and render ) the pi traces from the sessions that have completed, ( the d

> **Board spec archive — source ticket:** The Collective board issue **#87** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#185** · created 2026-08-20.

## Original request

## Feature request
**Submitted via:** public feature-request form

link ( and render ) the pi traces from the sessions that have completed, ( the dashboard page has a session audit section, this would be the ideal place to add a link to the session trace )

---

## Spec

## Spec: Link (and render) the pi traces from completed sessions

### Problem
Reported via the public feature-request form (issue #87). The Collective pi agent runtime records a **trace** of each session/task (the trace feature landed and was verified via the temp item #77). Today a session's trace exists but is not surfaced anywhere in the UI. The requester asks to **link and render the pi traces from the sessions that have completed**, and notes the **Dashboard page's "session audit" section** as the ideal place to add a link to the session trace.

### Context
The Collective platform (`dylan/thecollective`, apps/api + apps/web + integrations/pi). The pi bridge (`integrations/pi`) records a per-task trace of the agent's actions/tool calls. Sessions are persisted (a `sessions` table; the Dashboard shows live sessions + a "session audit" section listing historical/completed sessions — see the "Active work now" live-work indicator PR #77 and the session zombie-sweep PR #80). Completed sessions have an associated trace that should be viewable.

This is a **presentation/discoverability** change: surface the already-recorded trace in the Dashboard's session audit section, and render it (a view showing the trace content for a completed session). No change to how traces are recorded or how sessions are created.

### Scope (apps/api + apps/web on `dylan/thecollective`)
1. **Trace retrieval** — expose a way to fetch the trace for a completed session:
   - The trace is already recorded by the pi runtime; provide an API to read it back for a session id (e.g. `GET /api/sessions/:id/trace`, or include the trace (or a link/flag) in the existing sessions/dashboard payload). Return the trace content (the recorded action/step log) for a completed session, and a clear "no trace" state when one wasn't recorded.
   - If traces are not currently stored server-side in a queryable way, wire the existing recorded trace into the sessions store so a completed session can be linked to its trace — but do not change how the trace is produced during a run.
2. **Dashboard session audit link** — in the Dashboard's "session audit" section, add a **link/button on completed sessions** that opens the session's trace:
   - Only completed sessions that have a trace get the link; live/active sessions or sessions without a trace show no link (or a disabled/absent affordance).
   - The link opens a **trace view** (a detail panel, modal, or route) that **renders the trace** for that session — showing the recorded steps/actions in a readable, scrollable form, with the session id and completion time as context.
3. **Rendering** — the trace view should render the trace content (the action/step log), not just show a raw blob; format it readably (per-step entries, timestamps, tool-call/result where available). Handle a large trace gracefully (scroll, and truncate/paginate only if needed).
4. **Do not change** trace recording, session lifecycle, the live-work indicator, or agent tooling/roles. This is purely surfacing + rendering already-recorded trace data.

### Acceptance criteria
- The Dashboard "session audit" section shows a link for completed sessions that have a trace; clicking it opens a view that **renders the trace** for that session.
- The trace view shows the recorded steps/actions for the session in a readable format (not a broken/raw blob), with session context (id, completion time).
- Completed sessions with no recorded trace do not produce a broken link/view — they show a clean "no trace" state.
- Live/active sessions are unaffected (still shown in the live-work panel; no trace link until completed).
- `pnpm --filter api build` / typecheck and `pnpm --filter web build` / typecheck pass; existing test suite stays green (add tests for the trace-read API and the trace/no-trace render states).
- PR opened on `dylan/thecollective` and moved to review.

### Out of scope
- Changing how pi traces are recorded or their format during a run.
- Changes to session lifecycle, the live-work indicator, or agent tooling/roles.
- Adding trace download/export, search, or retention controls.

