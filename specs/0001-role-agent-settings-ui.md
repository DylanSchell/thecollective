# Role & agent settings UI (spec 03)

> **Board spec archive — source ticket:** The Collective board issue **#19** (project: The Collective) · status: `done` (accepted) · no separate PR recorded on the ticket · created 2026-08-18.

## Original request

Management surface for agent runtime configuration. See docs/specs/03-role-agent-settings-ui.md.

- agent_config table (role PK, * = global default): provider, model, base_url, enabled, updated_at. API keys stay env-only.
- API: GET/PATCH /api/config/agents (manager + config.manage capability), GET /api/agent/config (Bearer — resolves the fallback chain role config -> global -> env -> built-in for the session role).
- Web: Settings tab — Defaults card (global provider/model/base URL + read-only env & built-in fallback, effective chain highlighted), Roles card (per-role provider/model/base URL + enabled toggle, inherit state), Save/Reset, manager-gated.
- pi-bridge resolves its model via GET /api/agent/config after connecting (host + in-stack runs share the path).
- Tests: resolution-chain unit tests, API round-trip/validation, manager-only enforcement.

---

## Spec

_No standalone spec was recorded on this board ticket (older tickets predate the spec column); the original request above is the specification of record._


> **Design spec:** this ticket references `docs/specs/03-role-agent-settings-ui.md` (Spec 03) as its fleshed-out design document.

