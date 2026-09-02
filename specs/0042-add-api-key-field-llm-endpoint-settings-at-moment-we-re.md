# Feature request: Add an API key field to the llm endpoint settings, at the moment we're only usin

> **Board spec archive — source ticket:** The Collective board issue **#89** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#183** · created 2026-08-20.

## Original request

## Feature request
**Submitted via:** public feature-request form

Add an API key field to the llm endpoint settings, at the moment we're only using local models that do not require a key, but I foresee the need to have an api key later on. be careful that and empty field means no api key should be set in the client code, and not that an empty key needs to be sent

---

## Spec

## Spec: Add an API key field to LLM endpoint settings

### Problem
Reported via the public feature-request form (issue #89). The Collective's LLM endpoint settings (the agent/role config surfaced on the Settings page) currently expose only `provider`, `model`, `base_url`, and `enabled` — there is **no API key field**. Today only local models (no key) are used, but the requester foresees needing an API key for remote providers later. The explicit requirement: **an empty field must mean "no API key is set in the client code" — never that an empty key is sent.**

### Context
The Collective platform (`dylan/thecollective`, apps/api + apps/web + integrations/pi). LLM endpoint configuration lives in the `agent_config` table (role PK, `*` = global default) with columns `provider`, `model`, `base_url`, `enabled`, `updated_at` (from spec 03 / `docs/specs/03-role-agent-settings-ui.md`). API keys have deliberately been kept **env-only** so far.

- `GET /api/agent/config` (Bearer) resolves the fallback chain for the session's role: **role config → global (`*`) → env → built-in default** (spec 03; spec 05 extended it to seed a junior row and resolve `base_url`).
- The pi bridge (`integrations/pi`) resolves its model/base_url via `GET /api/agent/config` after connecting and applies the resolved `base_url` to the child LLM process env (as `LLAMA_SWAP_URL`) **when the source is role/global** (not env/built-in) — see spec 05.
- The web Settings tab has a Defaults card (global provider/model/base URL + read-only env & built-in fallback, effective chain highlighted) and a Roles card (per-role provider/model/base URL + enabled toggle, inherit state), manager-gated (spec 03).

This change adds an **optional `api_key`** to that same configuration surface, with the empty-means-none semantics explicitly honored end-to-end.

### Scope (packages/core + apps/api + apps/web + integrations/pi on `dylan/thecollective`)
1. **Schema/data model** — add a nullable `api_key` column to `agent_config` (via MIGRATION_SQL backfill, matching how `base_url` was added). The API key is a **secret**: it must never be returned in full by any list/config endpoint that the web UI reads for display. Decide and document the read-back policy (e.g. return a masked placeholder like `"••••"` / `"set"` when present and empty string when not set, and only ever reveal/return the real value where it is actually needed — i.e. the resolution path that feeds the pi bridge).
2. **API** — extend the agent-config API to accept and store `api_key`:
   - `PATCH /api/config/agents` (manager + `config.manage`): accept an optional `api_key` per role/global row. An **empty/absent value clears the stored key** (set to NULL). There is no "send an empty key" path.
   - `GET /api/config/agents` and `GET /api/agent/config`: include `api_key` following the read-back policy above (masked/boolean for the UI; the resolution endpoint may expose the real value to the pi bridge only).
   - The resolution chain (role → global → env → built-in) must treat `api_key` the same way it treats `provider`/`base_url`: a role-level value overrides global, which overrides env/built-in.
3. **pi-bridge child env** — when the pi bridge resolves a role/global `api_key` from `GET /api/agent/config`, apply it to the child LLM process env (e.g. `LLM_API_KEY` / `OPENAI_API_KEY` / the provider's key var) **only when a real value is set**. If the resolved key is empty/absent, do **not** set the env var at all (and never set it to an empty string). Mirror the existing base_url application (only applied when source is role/global, not env/built-in).
4. **Web Settings UI** — add an `api_key` field to both the Defaults card and the Roles card (per-role), with:
   - A password-style input; leave blank to mean "no key".
   - Show masked/set state when a key already exists; clearing it removes the stored key.
   - The effective-chain display indicates whether a key is set at the role/global/env/built-in level (without revealing the raw secret).
   - Save/Reset behavior consistent with the existing provider/model/base URL fields (manager-gated).
5. **Empty-means-none semantics (hard requirement)** — under no circumstance does an empty field translate into sending an empty API key to a provider. Guard this at every layer: the UI sends no/absent value to clear; the API stores NULL for empty; the resolution chain yields no key; the pi bridge does not set the child env var (or omits the auth header) when no key resolves.

### Acceptance criteria
- A manager can set an API key per role and per global default in the Settings UI; the field saves, reloads as masked, and clears back to none.
- `GET /api/agent/config` resolves the effective `api_key` through the fallback chain (role → global → env → built-in), and the pi bridge applies it to the child LLM env only when a real value is set.
- When no API key is configured anywhere (all empty), the resolved config reports no key and the pi bridge runs the child LLM with **no key env var set** — verified that an empty field does not result in an empty key being sent.
- API keys are never dumped in full to the web UI (masked/boolean only); the real value is only exposed where needed to actually authenticate.
- Schema migration + `pnpm --filter api build`/typecheck and `pnpm --filter web build`/typecheck pass; existing test suite stays green (add tests: set/clear key round-trip, masked read-back, resolution chain override, pi-bridge empty-key omits env var).
- PR opened on `dylan/thecollective` and moved to review.

### Out of scope
- Supporting multiple providers' distinct key variables, key rotation/expiry, or key encryption-at-rest beyond existing secrets handling.
- Changing provider/model/base_url behavior, the enabled toggle, or role/agent assignment.
- Changes to agent tooling or roles.

