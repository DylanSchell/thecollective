# Review PR #80: sweep zombie session rows on boot + dedupe liveWork

> **Board spec archive — source ticket:** The Collective board issue **#37** (project: The Collective) · status: `done` (accepted) · no separate PR recorded on the ticket · created 2026-08-18.

## Original request

Review PR #80 on dylan/thecollective (feat/session-zombie-sweep): fix ghost agents in the "Active work now" panel — after an api restart, persisted 'active' session rows with no live in-memory token showed as duplicate agents (two managerbot entries after a deploy).

Changes: on createApp boot, end every persisted 'active' row (concurrency gate counts in-memory map, so no blocking); /api/dashboard liveWork deduped by identity (freshest wins); regression test. UI/observability only — no agent tooling changes.

---

## Spec

_No standalone spec was recorded on this board ticket (older tickets predate the spec column); the original request above is the specification of record._

