# chore: dispatcher round-robin across identities (PR #73)

> **Board spec archive — source ticket:** The Collective board issue **#26** (project: The Collective) · status: `done` (accepted) · no separate PR recorded on the ticket · created 2026-08-18.

## Original request

Review PR #73 on dylan/thecollective (feat/dispatch-round-robin): dispatcher rotates across identities with work so devon (9 items) does not starve devopsbot (aircade deploy) or supportbot. Also workers no longer depends_on api (docker compose run was recreating the api container each launch). CI green.

---

## Spec

_No standalone spec was recorded on this board ticket (older tickets predate the spec column); the original request above is the specification of record._

