# Review PR #81: per-identity gate — one agent, one active session

> **Board spec archive — source ticket:** The Collective board issue **#38** (project: The Collective) · status: `done` (accepted) · no separate PR recorded on the ticket · created 2026-08-18.

## Original request

Review PR #81 on dylan/thecollective (feat/per-identity-gate): enforce that one agent identity can never run two tasks at once. Scaling = provisioning more distinct agents, not a second session for the same one.

Changes: /api/agent/session third gate (checked first) — 409 "identity busy" when the same identity already has a live session (matches by email or name); /api/dispatch/pending rows report identityBusy; dispatcher skips identityBusy rows. Global cap + per-endpoint cap unchanged and still enforced for different identities. Full suite 103 tests green.

---

## Spec

_No standalone spec was recorded on this board ticket (older tickets predate the spec column); the original request above is the specification of record._

