# Review PR #87: show junior + release role config rows in Settings

> **Board spec archive — source ticket:** The Collective board issue **#45** (project: The Collective) · status: `done` (accepted) · no separate PR recorded on the ticket · created 2026-08-19.

## Original request

Review PR #87 on dylan/thecollective (fix/settings-roles-junior-release): the Settings page hardcoded a ROLES list that predated the junior (spec 05) and release (spec 06) roles, so their LLM config rows existed in the DB/API but were never rendered — junior's qwen36-35b endpoint was invisible on the settings page. Adds junior + release to the rendered roles table.

---

## Spec

_No standalone spec was recorded on this board ticket (older tickets predate the spec column); the original request above is the specification of record._


> **Design spec:** this ticket references `docs/specs/05-junior-role-parallel-runner.md` (Spec 05) as its fleshed-out design document.

