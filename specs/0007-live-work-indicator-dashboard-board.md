# Review PR #77: live work indicator (dashboard + board)

> **Board spec archive — source ticket:** The Collective board issue **#33** (project: The Collective) · status: `done` (accepted) · no separate PR recorded on the ticket · created 2026-08-18.

## Original request

Review PR #77 on dylan/thecollective (feat/live-work-indicator, head f9d176c, CI green): live-work indicator so it is clear what each agent is doing right now.

Changes: /api/dashboard now returns liveWork[] (per active session: lastAction, lastSummary, secondsSinceActivity, idle — most recent activity row per actor); Dashboard shows an "Active work now" panel with pulse dots (green=active, amber=idle) and last action summary; Board fetches active sessions every 5s and puts a pulsing green "working" badge on cards whose assignee has a live session. Also fixes api.sessions(limit, active) client signature and a borderColor type error that broke the web build.

Note: earlier CI failure (TS build errors) fixed in f9d176c; run 106 green. This is UI-only + one API field; no behavior change to agent tooling. Merge to main when approved.

---

## Spec

_No standalone spec was recorded on this board ticket (older tickets predate the spec column); the original request above is the specification of record._

