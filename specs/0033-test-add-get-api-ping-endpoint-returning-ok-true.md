# test: add GET /api/ping endpoint returning { ok: true }

> **Board spec archive — source ticket:** The Collective board issue **#60** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#109** · created 2026-08-19.

## Original request

Small verification task for the deterministic work-cycle. Add a GET /api/ping route to apps/api/src/app.ts (right next to the existing /health route at the top of createApp) that returns { ok: true, service: "thecollective" }. No other changes.

---

## Spec

_No standalone spec was recorded on this board ticket (older tickets predate the spec column); the original request above is the specification of record._

