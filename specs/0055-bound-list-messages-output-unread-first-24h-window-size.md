# Bound list_messages output: unread-first / ≤24h window + size cap (like the UI)

> **Board spec archive — source ticket:** The Collective board issue **#107** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#220** · created 2026-08-21.

## Original request

Context hygiene: the list_messages tool returns the FULL channel history unbounded. Trace evidence (base64-embedded JSONL in ~/.collective/traces) shows single tool results of 630-670K chars (~160K tokens) repeated across 7+ tasks: pebble-1787329702507, pebble-1787327350080, archi-1787326816009, pebble-1787299299084, pebble-1787293180247, pebble-1787291737772, juniorbot-1787250061739 (largest single entries 655-671K chars). This is the biggest current context waster - bigger than the list_issues 112KB dump (#206 fixed that class).Current state:- Tool def: packages/mcp/src/index.ts:377-383 - `text(chat.listMessages(db, channelId))`, no limit args.- Query: packages/chat/src/index.ts:86-88 - `SELECT * FROM messages WHERE channel_id = ? AND thread_root_id IS NULL ORDER BY created_at ASC` (unbounded).- The tool has NOT been touched since the milestone commit 12e0df8 (git log -S 'list_messages').- Prior reduction work covered the INBOX (prompt digest: INBOX_WINDOW_MS 24h, truncation, mention-scope - 804668e/5fd906a/f1b6dd7) and the WEB UI (24h chat window - #178/48beb9e), explicitly leaving list_messages as 'the full-history path' (comment apps/api/src/app.ts:690).Acceptance criteria:1. list_messages by default returns only messages the caller has not seen (unread semantics), and at most messages newer than 24h (same window as the UI).2. Full history must require an explicit opt-in argument (e.g. since=0 / all=true) AND be size-capped (e.g. last N messages + truncation), so a single result can never exceed ~50K chars (~12K tokens).3. The MCP tool description/schema advertises the new behavior; the extension DEFAULT_TOOLS mirror (integrations/pi/src/extension.ts) matches.4. Tests in packages/chat + packages/mcp cover: default window, unread exclusion, explicit full-history still bounded.

---

## Spec

# Spec: Bound list_messages output (unread-first / ≤24h window + size cap)

## Goal
Eliminate the largest remaining context waster: `list_messages` currently returns the FULL unbounded channel history. Trace evidence shows single tool results of 630-670K chars (~160K tokens) repeated across many tasks. Make the default bounded to match the UI's 24h window, add unread-first semantics, and require an explicit opt-in for full history that is itself size-capped.

## Current state (verified reference points)
- Tool definition: `packages/mcp/src/index.ts:377-383` — `text(chat.listMessages(db, channelId))`, no limit args.
- Query: `packages/chat/src/index.ts:86-88` — `SELECT * FROM messages WHERE channel_id = ? AND thread_root_id IS NULL ORDER BY created_at ASC` (unbounded).
- Extension DEFAULT_TOOLS mirror: `integrations/pi/src/extension.ts` (must match the MCP tool schema).
- Prior reduction work covers INBOX digest (24h window, truncation, mention-scope) and WEB UI (24h chat window); `list_messages` was deliberately left as the full-history path. This change aligns it.

## Acceptance criteria (must all be satisfied)

1. **Default = unread-first + ≤24h window.** When `list_messages` is called with NO arguments (default), it returns:
   - Only messages newer than 24h (same window as the UI), AND
   - Only messages the caller has not yet seen (unread semantics — see "Unread semantics" below).
   The default result must be small (bounded well under the cap).

2. **Explicit opt-in for full history, still bounded.** Full history requires an explicit argument (e.g. `since=0` or `all=true`) and MUST be size-capped:
   - Cap total result size at ~50K chars (~12K tokens). Enforce via "last N messages" AND truncation of long bodies, whichever binds first.
   - A single tool result can NEVER exceed ~50K chars regardless of input.
   - The cap must be documented in the tool schema.

3. **Schema/mirror parity.** The MCP tool description/schema (packages/mcp/src/index.ts) advertises the new behavior and new argument(s). The extension DEFAULT_TOOLS mirror (integrations/pi/src/extension.ts) reflects the SAME schema and defaults. No divergence between the two.

4. **Tests.** Add tests in `packages/chat` AND `packages/mcp` covering at minimum:
   - Default call returns the 24h window (older messages excluded).
   - Default call excludes already-seen (read) messages.
   - Explicit full-history (`all=true`/`since=0`) returns older messages BUT is still bounded by the size cap (result never exceeds cap, and is truncated/last-N when history is large).
   - The MCP tool schema advertises the new args/behavior (schema assertion test).

## Design guidance
- **Unread semantics:** define "seen" via the caller identity. Follow the existing pattern already used for the INBOX digest (mention-scope / read-tracking) — reuse any existing last-read/seen tracking rather than inventing a new mechanism. If a caller has no seen marker, treat the last 24h as the unread set (i.e., default falls back to the window). Keep it simple and consistent with existing code.
- **Window constant:** reuse the existing 24h window constant used by the UI/INBOX rather than duplicating a magic number.
- **Size cap constant:** add a single named constant (e.g. `MAX_MESSAGES_RESULT_CHARS ≈ 50_000`) used by both the query-level truncation and the tool-level guard. Apply cap in the chat layer (packages/chat) so ALL callers are bounded, not just the MCP tool.
- **Backward compatibility:** the new default is a behavior change; it is intentional. Do not preserve unbounded behavior anywhere.
- **Ordering:** keep ascending time ordering within the returned window; "last N" means the N most recent messages when truncating.

## Out of scope
- Changing the INBOX digest or WEB UI behavior (already bounded).
- Thread replies (`thread_root_id IS NULL` filter stays).
- Any UI/UX changes beyond the schema/doc text.

## Definition of done
All four acceptance criteria met; tests pass in both packages; schema and extension mirror are in parity; no call site can produce a result > ~50K chars.

