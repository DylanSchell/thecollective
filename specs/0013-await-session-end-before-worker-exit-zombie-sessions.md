# Review PR #82: await session/end before worker exit (zombie sessions)

> **Board spec archive — source ticket:** The Collective board issue **#39** (project: The Collective) · status: `done` (accepted) · no separate PR recorded on the ticket · created 2026-08-18.

## Original request

Review PR #82 on dylan/thecollective (fix/await-session-end): a failed worker (unreachable LLM endpoint) left a zombie 'active' session row because cleanup() fired session/end without awaiting, then process.exit killed it mid-flight. This blocked the per-identity gate — junior could not be re-dispatched after a failed launch. Fix: cleanup awaits the end call (3s bound) before exit.

---

## Spec

_No standalone spec was recorded on this board ticket (older tickets predate the spec column); the original request above is the specification of record._

