# fix(web): chat WS appends messages from other channels into the open channel

> **Board spec archive — source ticket:** The Collective board issue **#59** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#104** · created 2026-08-19.

## Original request

## Symptom (reported in #support, msg #56)
Management-channel messages appear inside the support channel view. Reported as "SSE style events that are not filtered correctly?"

## Root cause
`apps/web/src/App.tsx` — the `/ws/chat` WebSocket handler appends **every** incoming `message.created` event to the currently-open channel's message list unconditionally:

```ts
if (ev.type === "message.created") {
  setMessages((m) => (m.some((x) => x.id === ev.message.id) ? m : [...m, { ...ev.message, author: ev.author }]));
  // notifications: messages arriving outside the open channel are unread
  if (ev.message.channel_id !== active) { ... }
}
```

Only the unread-counter/mention branch (second `if`) filters by `channel_id`. So while #support (or any channel) is open, a message posted to another channel (e.g. management) is rendered into the open channel's thread, then disappears on the next refetch — a confusing, channel-correctness bug.

## Expected
A message should only be appended to the open channel's message list when `ev.message.channel_id === active`. Messages from other channels should only bump the unread counter / mention badge, never be injected into the active channel's list.

## Fix
In `apps/web/src/App.tsx`, gate the `setMessages` append on `ev.message.channel_id === active` (e.g. `if (ev.message.channel_id === active) setMessages(...)`, then the unread branch handles non-active channels). Optionally also gate server-side at `/ws/chat` in `apps/api/src/app.ts` by filtering subscribed events by a requested channel for defense in depth.

## Acceptance criteria
- Post a message in the management channel while the support channel is open (and vice versa): it must NOT appear in the open channel's message list; it must only increment that channel's unread badge / trigger mention badge.
- Messages in the open channel still appear live.
- `pnpm --filter web build` / typecheck passes; existing chat tests still green.

---

## Spec

_No standalone spec was recorded on this board ticket (older tickets predate the spec column); the original request above is the specification of record._

