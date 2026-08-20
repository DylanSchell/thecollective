# Spec 03 — Role & agent settings UI

> Status: **Draft** · Area: web UI / configuration · Owner: platform
> Companion to [Spec 01](01-in-stack-agent-runtime.md) — the configuration surface for
> the in-stack agent runtime (per-role provider/model) needs a UI.

## Problem

Agent runtime configuration is env/file-only today: provider and model for pi come from
`~/.pi/agent/settings.json` on the host (or `LLM_*` env in the stack), and there is
no way to configure roles or per-role settings from the dashboard. Spec 01 introduces a
DB-backed fallback chain (role config → global default → env → built-in); that data
needs a management surface, or it is only editable via SQL/API calls.

## Goals

- A **Settings** tab in the web UI where a manager can configure:
  - every role's provider, model, base URL, optional API key, and an enable/disable toggle;
  - the **global default** row (provider/model/base URL/API key) used as fallback;
  - read-only visibility of the env-derived values and the built-in fallback, so the
    effective chain is always inspectable.
- Edits are role-gated (manager + new `config.manage` capability), saved via
  `PATCH /api/config/agents`, validated, and reflected on the agent's next run.
- An **empty API key** means "no key" — the client never sends a bearer header (or an
  empty key) for that endpoint, so local keyless endpoints keep working. Keys are
  stored in the DB and rendered masked in the UI.

## Data model

`agent_config` table (new, via `MIGRATION_SQL`):

| column | type | notes |
| ------ | ---- | ----- |
| `role` | TEXT PK | role name, or `'*'` for the global default row |
| `provider` | TEXT | pi provider name (e.g. `llama-swap`, `openai`) |
| `model` | TEXT | model id (e.g. `deepseek-v4-flash-0731`) |
| `base_url` | TEXT | endpoint override (container default `host.docker.internal`) |
| `api_key` | TEXT | optional bearer key for the endpoint; empty/null means none |
| `enabled` | INTEGER | 0 disables the agent for this role |
| `updated_at` | INTEGER | ms epoch |

Seed: global row (`'*'`) from `LLM_*` env at first boot; role rows empty (meaning
"inherit"). API keys resolve role → global → env with no built-in fallback.

## API

| method | path | access | purpose |
| ------ | ---- | ------ | ------- |
| GET | `/api/config/agents` | manager | all rows (roles + global); API keys **masked** (`••••`) |
| PATCH | `/api/config/agents` | manager + `config.manage` | upsert rows; `api_key` absent = keep, null/empty = clear, string = set |
| GET | `/api/agent/config` | Bearer (any agent) | resolved effective config for the session's role (real API key exposed here for the pi bridge) |

Resolution chain (server-side, shared): role row → `'*'` row → env
(`LLM_BASE_URL`/`LLM_MODEL`/`PI_PROVIDER`/`LLM_API_KEY`) → built-in
(`llama-swap` + `deepseek-v4-flash-0731`, base `http://host.docker.internal:8080`).
The API key uses the same chain but with **no built-in** — an empty result is `null`
so the client sends no key. PATCH validates: provider/model must be non-empty when set;
unknown roles rejected; `enabled` coerced to 0/1. Every write is logged via `logActivity`.

## UI (Settings tab)

New nav tab **Settings** in `apps/web` (inline styles, consistent with the app):

1. **Defaults card**: global provider, model, base URL, and API key inputs; read-only
   lines for "env (LLM_*)" and "built-in fallback" values; the effective default chain
   rendered as a small list (role → global → env → built-in) with which source wins
   highlighted. Stored keys render masked (`••••••`).
2. **Roles card**: a row per role (from `/api/roles`): provider, model, base URL, API key,
   enabled toggle, and an "inherit" state (empty = falls back). Show which roles are
   currently running on the dashboard's live agents, if available.
3. **Actions**: Save (PATCH, then show the new effective chain), Reset to defaults
   (clears role rows), disabled while a non-manager views (manager-only rendering).
4. **Feedback**: validation errors inline; a "saved" toast; the activity feed shows
   config changes automatically (existing `logActivity` path).

Component: `apps/web/src/Settings.tsx`, wired into `App.tsx` nav like Board/Dashboard.

## Permissions

- New capability `config.manage` in `packages/auth`, granted to **manager** (and,
  practically, any human admin identity the operator designates).
- `GET /api/config/agents` readable by manager; `GET /api/agent/config` readable by
  any Bearer session (agents need it to resolve their own model).
- The UI hides the Settings tab for non-managers.

## Testing

- Resolution chain unit tests (new `packages/config` or in `packages/agentkit`):
  role row wins over global; global wins over env; empty rows inherit; disabled role
  returns `enabled: false`.
- API tests: GET/PATCH round-trip, validation failures, manager-only enforcement.
- Web: build green; Settings renders from the API; save → chain updates.

## Rollout

1. Land the config store + API + resolution in the agent path (Spec 01 wiring).
2. Land Settings.tsx behind the manager gate.
3. Configure the in-stack worker from the UI (e.g. architect → larger model), verify a
   run picks it up via `/api/agent/config`.

## Open questions

- Should `config.manage` also gate other agent-runtime settings (TTL, tick, cooldown)
  in the same Settings view? (v1: model/provider/base URL + enabled only.)
- A dedicated secret store for API keys (v1 stores them in `agent_config.api_key`,
  rendered masked in the UI).

## Related

- [Spec 01 — In-stack agent runtime](01-in-stack-agent-runtime.md) (§ Role-linked model
  configuration, § Settings UI)
- `packages/auth` · `packages/agentkit` · `apps/web`
