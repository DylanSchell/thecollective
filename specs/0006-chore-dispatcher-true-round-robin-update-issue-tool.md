# chore: dispatcher true round-robin + update_issue tool (PR #75)

> **Board spec archive — source ticket:** The Collective board issue **#31** (project: The Collective) · status: `done` (accepted) · no separate PR recorded on the ticket · created 2026-08-18.

## Original request

Review PR #75 on dylan/thecollective (feat/dispatch-round-robin): (1) dispatcher rotates through ALL identities with work — skips endpoint-busy identities (API reports endpoint/endpointBusy) and retries 15s after a quick failure instead of a full 5-min tick, so devopsbot/support/junior get turns even when attempts fail; (2) update_issue tool lets agents edit issue title/description. CI green.

---

## Spec

_No standalone spec was recorded on this board ticket (older tickets predate the spec column); the original request above is the specification of record._

