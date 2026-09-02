# Review PR #93: deploy verify retry + skip non-site projects

> **Board spec archive — source ticket:** The Collective board issue **#55** (project: The Collective) · status: `done` (accepted) · no separate PR recorded on the ticket · created 2026-08-19.

## Original request

Review PR #93 on dylan/thecollective (fix/deploy-verify-retry): two production bugs from the first live run of the auto-release scheduler — (1) verify raced container startup (HTTP 0 on :8081), now polls up to 20s; (2) the platform project (no deploy_port) was treated as a site and failed, now left for the self-deploy path (issue #52).

---

## Spec

_No standalone spec was recorded on this board ticket (older tickets predate the spec column); the original request above is the specification of record._

