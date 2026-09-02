# Junior role on secondary LLM endpoint + per-endpoint concurrency (spec 05)

> **Board spec archive — source ticket:** The Collective board issue **#20** (project: The Collective) · status: `done` (accepted) · no separate PR recorded on the ticket · created 2026-08-18.

## Original request

Implement docs/specs/05-junior-role-parallel-runner.md — the Collective implements its own junior-on-a-second-LLM capability.

Scope:
1. junior role: core Role union, auth capabilities, JuniorBot persona + prompt, ensureAgentUsers/seed (juniorbot@thecollective.com), getPendingWork(junior) = its assigned issues, Forgejo identity prereq noted.
2. agent_config: seed a junior row from JUNIOR_LLM_* env (provider llama-swap / model qwen36-35b / base_url http://mac-mini-desktop.local:8080) so the Settings UI can edit it.
3. pi-bridge: apply resolved base_url to the pi child env (LLAMA_SWAP_URL) when source is role/global — currently only provider/model are applied.
4. Concurrency gate: per-endpoint cap (MAX_ACTIVE_PER_ENDPOINT default 1) using the session resolved endpoint; optional global MAX_ACTIVE_AGENTS cap; keep idle-prune.
5. Escalation: grant architect issues.assign; manager persona += assign_issue; review prompt: junior PR unacceptable -> reassign to devon after one changes round.
6. Tests: resolution chain w/ junior row, pending-work junior case, per-endpoint gate (different endpoints parallel / same endpoint 409), bridge base_url.

OPERATOR PREREQUISITE (human step, do not attempt): mint Forgejo user juniorbot + token + collaborator and add the token to ~/.collective/forgejo-agent-tokens.json.

---

## Spec

_No standalone spec was recorded on this board ticket (older tickets predate the spec column); the original request above is the specification of record._


> **Design spec:** this ticket references `docs/specs/05-junior-role-parallel-runner.md` (Spec 05) as its fleshed-out design document.

