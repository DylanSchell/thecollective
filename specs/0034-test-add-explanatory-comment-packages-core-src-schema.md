# test: add explanatory comment to packages/core/src/schema.ts

> **Board spec archive — source ticket:** The Collective board issue **#61** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#111** · created 2026-08-19.

## Original request

Small verification task for the deterministic work-cycle. Add a 2-3 line comment block at the top of packages/core/src/schema.ts explaining that SCHEMA_SQL is the idempotent table set (CREATE TABLE IF NOT EXISTS) and MIGRATION_SQL is the best-effort column backfill for DBs created before a column existed. No code changes.

---

## Spec

_No standalone spec was recorded on this board ticket (older tickets predate the spec column); the original request above is the specification of record._

