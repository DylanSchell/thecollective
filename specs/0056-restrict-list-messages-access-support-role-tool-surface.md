# Restrict list_messages access to the support role (per-role tool surface)

> **Board spec archive — source ticket:** The Collective board issue **#108** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#214** · created 2026-08-21.

## Original request

Access control: every role currently gets list_messages in its tool surface, but no role prompt instructs its use - the inbox digest (24h, mention-scoped, truncated) is what feeds agents context, and list_messages is an ad-hoc archive read. Trace evidence shows pebble/juniorbot/archi pulling FULL channel histories into context (see the 630-670K-char single results in pebble-1787329702507 etc.). The only legit need identified: SupportBot reading recent messages in the support channel.Proposal: mirror the architect/list_issues precedent (#206) - per-role tool blocklist (ROLE_TOOL_BLOCKLIST in apps/api/src/app.ts) + dispatch-layer 403 guard + extension DEFAULT_TOOLS filter (integrations/pi/src/extension.ts). Remove list_messages from every role's surface except support (and any role that has a demonstrated inbox-free need).Acceptance criteria:1. Non-support roles: list_messages absent from the session manifest AND refused at /api/agent/tool dispatch (403).2. SupportBot keeps list_messages (support channel reads).3. Verify no coordination flow regresses (managerbot posts cycle updates via post_message - posting is unaffected).4. Tests in apps/api/src/index.test.ts cover the manifest + dispatch guard for a non-support role.

---

## Spec

# Spec: Restrict `list_messages` to the support role (per-role tool surface)

## Problem
Every role currently gets `list_messages` in its tool surface, but no role prompt instructs its use. The inbox digest (24h, mention-scoped, truncated) is what feeds agents context; `list_messages` is an ad-hoc archive read that lets agents pull FULL channel histories into context (observed 630–670K-char single results in pebble-1787329702507 et al.). The only legitimate need identified is SupportBot reading recent messages in the support channel.

## Goal
Remove `list_messages` from every role's tool surface EXCEPT `support`, enforced at all three layers (mirroring the established `architect`/`list_issues` per-role tool-surface pattern):
1. Manifest (session tool list) — non-support roles must not advertise the tool.
2. Dispatch guard — non-support roles must be refused at `/api/agent/tool` with HTTP 403.
3. Extension `DEFAULT_TOOLS` filter — the tool is not exposed through the client extension for non-support roles.

Posting (`post_message`) is explicitly OUT OF SCOPE — the managerbot coordination flow posts cycle updates and is unaffected.

## Files to change
- `apps/api/src/app.ts` — maintain a `ROLE_TOOL_BLOCKLIST` (map role → blocked tool ids). Add `list_messages` to the blocklist for every role except `support`.
- Dispatch-layer guard (in `apps/api`, wherever `/api/agent/tool` dispatch is validated) — reject with 403 when a role attempts to invoke a tool on its blocklist.
- `integrations/pi/src/extension.ts` — filter `DEFAULT_TOOLS` so the client does not expose `list_messages` to non-support roles.
- `apps/api/src/index.test.ts` — add tests (see Acceptance criteria #4).

## Acceptance criteria
1. Non-support roles: `list_messages` is absent from the session manifest AND refused at `/api/agent/tool` dispatch with HTTP 403.
2. SupportBot retains `list_messages` (support-channel reads still work).
3. No coordination flow regresses — managerbot posts cycle updates via `post_message`; posting is unaffected.
4. Tests in `apps/api/src/index.test.ts` cover the manifest (tool not present for a non-support role) and the dispatch guard (403 on invocation for a non-support role).

## Notes
- Apply the same blocklist/filter mechanics already used for the architect/`list_issues` precedent — reuse that structure rather than inventing a new one.
- Do not remove `list_messages` from the support role's surface.
- Do not modify `post_message` or any posting path.

