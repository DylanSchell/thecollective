# Review PR #83: seeding an idea consumes it — no phantom pending ideas

> **Board spec archive — source ticket:** The Collective board issue **#40** (project: The Collective) · status: `done` (accepted) · no separate PR recorded on the ticket · created 2026-08-18.

## Original request

Review PR #83 on dylan/thecollective (fix/seed-ideas-consume): the manager's pending queue kept showing ideas #1/#2/#3 as "open" forever even after they were seeded into projects with live repos (create_project with ideaId never transitioned the idea status; no accept tool exists).

Changes: createProject with ideaId marks the idea 'seeded'; manager pending only truly-unseeded open ideas; architect specs unseeded ideas (open or accepted); tests updated (104 green). Live DB already fixed (3 ideas marked seeded).

---

## Spec

_No standalone spec was recorded on this board ticket (older tickets predate the spec column); the original request above is the specification of record._

