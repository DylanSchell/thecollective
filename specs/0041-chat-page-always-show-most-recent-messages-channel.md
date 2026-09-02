# Feature request: on the chat page, always show the most recent messages when a channel is selecte

> **Board spec archive — source ticket:** The Collective board issue **#88** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#178** · created 2026-08-20.

## Original request

## Feature request
**Submitted via:** public feature-request form

on the chat page, always show the most recent messages when a channel is selected, now I first have to scroll down to see them. Also limit the messages to only messages from the past 24 hours.

---

## Spec

## Spec: Chat page — always scroll to most recent messages + limit to past 24 hours

### Problem
Reported via the public feature-request form (issue #88). On the Chat page, when a channel is selected the view does not start at the newest messages — the user **first has to scroll down to see them**. Additionally, the channel shows the full message history; the requester asks to **limit the messages to only those from the past 24 hours** to reduce clutter.

### Context
The Collective web app (`dylan/thecollective`, apps/web). The Chat tab lists channels; selecting one loads and renders its message list (fetched via the messages API, and updated live through the `/ws/chat` WebSocket handler — see `apps/web/src/App.tsx`). When a channel is opened, the scroll position does not land on the latest messages, so the user must manually scroll to the bottom.

### Scope (apps/web on `dylan/thecollective`)
1. **Auto-scroll to the most recent message on channel open.** When a channel is selected (and on initial load of a channel's messages), scroll the message list to the bottom so the newest messages are immediately visible without manual scrolling:
   - Scroll to the bottom when the channel's message list first loads.
   - Also scroll to the bottom (or keep pinned to bottom when already at the bottom) when a new message arrives for the open channel via the WebSocket, so live messages stay in view.
   - Do not yank the user away if they have scrolled up to read older messages: only auto-scroll on channel open / initial load, and when a new message arrives while the user is already at (or near) the bottom. If the user has scrolled up, leave their position alone (and optionally show a "new messages" indicator).
   - The scroll must happen after the messages are actually rendered (e.g. requestAnimationFrame / after render) so it lands correctly.
2. **Limit messages to the past 24 hours.** The channel view should show only messages from the last 24 hours:
   - Apply the 24-hour window to the **rendered** list (client-side filter against the fetched messages: `message.created_at >= now - 24h`), and/or pass a `since`/time-window parameter to the messages API if it supports one — prefer the API filter if available, otherwise filter the rendered list. Keep it simple and consistent.
   - Messages older than 24 hours are not shown in the channel view. Do not delete them server-side; this is purely a presentation/query-window change.
   - The window is relative to "now" at load time (messages from the past 24 hours). A clear indication (e.g. a subtle divider/label like "Showing the last 24 hours") is nice but optional.
3. **Live messages** — a message arriving via the WebSocket for the open channel should still append and be visible (it is within the window); messages outside the open channel continue to only bump the unread/mention badge (unchanged from the existing channel-filter fix).
4. **Do not change** channel membership, message posting, the WebSocket protocol, the unread/mention logic, or agent tooling/roles. This is purely a chat-view presentation change.

### Acceptance criteria
- Opening any channel shows the most recent messages immediately — the newest message is visible without any manual scrolling.
- Live incoming messages for the open channel keep the view at the bottom when the user is at the bottom; if the user has scrolled up to read, their scroll position is preserved (no forced jump).
- The channel message list shows only messages from the past 24 hours; older messages are not rendered (and are not deleted).
- A channel with only old (>24h) messages shows the empty/"no recent messages" state cleanly, not a broken view.
- `pnpm --filter web build` / typecheck passes; existing chat tests stay green.
- PR opened on `dylan/thecollective` and moved to review.

### Out of scope
- Purging/deleting old messages from the store or database.
- Changing message posting, channel membership, or the unread/mention behavior.
- Search, infinite scroll/backfill of history, or pagination of old messages.
- Changes to any other page or to agent tooling/roles.

