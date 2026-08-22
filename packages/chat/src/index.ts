import type { Db, Channel, Message } from "@collective/core";

export type ChatEvent =
  | { type: "message.created"; message: Message; author: string }
  | { type: "channel.created"; channel: Channel };

type Listener = (e: ChatEvent) => void;
const listeners = new Set<Listener>();

export function subscribeChat(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
export function emitChat(e: ChatEvent): void {
  for (const l of listeners) l(e);
}

interface MessageRow {
  id: number; channel_id: number; author_id: number; body: string;
  thread_root_id: number | null; mentions: string; created_at: number;
}

function rowToMessage(row: MessageRow): Message {
  let mentions: string[] = [];
  try {
    const v = JSON.parse(row.mentions);
    if (Array.isArray(v)) mentions = v.filter((x): x is string => typeof x === "string");
  } catch { /* keep empty */ }
  return {
    id: row.id, channel_id: row.channel_id, author_id: row.author_id, body: row.body,
    thread_root_id: row.thread_root_id, mentions, created_at: row.created_at,
  };
}

/**
 * Extract @mentions from a message body against known user names.
 * Matches a leading @ followed by a name token; the name must belong to a
 * known user (agents + humans) to be counted as a mention.
 */
export function extractMentions(db: Db, body: string): string[] {
  const names = new Set(
    db.query<{ name: string }>("SELECT name FROM users").map((u) => u.name.toLowerCase()),
  );
  const found: string[] = [];
  const re = /@([A-Za-z][A-Za-z0-9_.-]*)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body)) !== null) {
    const name = m[1];
    if (names.has(name.toLowerCase()) && !found.some((f) => f.toLowerCase() === name.toLowerCase())) {
      found.push(name);
    }
  }
  return found;
}

export function listChannels(db: Db): Channel[] {
  return db.query<Channel>("SELECT * FROM channels ORDER BY created_at ASC");
}

export function createChannel(db: Db, name: string, kind: "team" | "direct" = "team"): Channel {
  const { lastInsertRowid } = db.run(
    "INSERT INTO channels (name, kind, created_at) VALUES (?, ?, ?)",
    name, kind, Date.now(),
  );
  const ch = db.get<Channel>("SELECT * FROM channels WHERE id = ?", lastInsertRowid)!;
  emitChat({ type: "channel.created", channel: ch });
  return ch;
}

/** Idempotent channel provisioning (e.g. #support at boot). Returns the channel. */
export function ensureChannel(db: Db, name: string, kind: "team" | "direct" = "team"): Channel {
  const existing = db.get<Channel>("SELECT * FROM channels WHERE name = ?", name);
  if (existing) return existing;
  const { lastInsertRowid } = db.run(
    "INSERT INTO channels (name, kind, created_at) VALUES (?, ?, ?)",
    name, kind, Date.now(),
  );
  return db.get<Channel>("SELECT * FROM channels WHERE id = ?", lastInsertRowid)!;
}

/** Resolve a channel id by name (undefined when it does not exist). */
export function channelIdByName(db: Db, name: string): number | undefined {
  return db.get<{ id: number }>("SELECT id FROM channels WHERE name = ?", name)?.id;
}

export function listMessages(db: Db, channelId: number): Message[] {
  return db.query<MessageRow>(
    "SELECT * FROM messages WHERE channel_id = ? AND thread_root_id IS NULL ORDER BY created_at ASC",
    channelId,
  ).map(rowToMessage);
}

// --- Bounded, unread-first message reads (context hygiene) ------------------
// list_messages used to dump the FULL channel history into the agent's context
// on every call — trace evidence showed single tool results of ~630-670K chars
// (~160K tokens) repeated across many tasks. These constants bound that.
/** Same 24h window the web UI uses (apps/web/src/App.tsx). Default reads never look further back than this. */
export const DEFAULT_MESSAGE_WINDOW_MS = 24 * 60 * 60 * 1000;
/** Hard ceiling on a single list_messages result body (~50K chars ≈ ~12K tokens). */
export const MAX_LIST_MESSAGES_CHARS = 50_000;
/** Backstop: never fetch more than this many in-range messages at once. */
export const MAX_LIST_MESSAGES_COUNT = 200;

export interface ListMessagesOptions {
  /** Whose read state defines "unread" (default mode). When set, the reader's cursor is advanced on a default read. */
  readerId?: number;
  /** Explicit full-history opt-in: bypasses BOTH the unread filter and the 24h window (still size-capped). */
  all?: boolean;
  /** Floor (epoch ms) for created_at, honored in full-history mode only (`all`). Omit/0 = from the start. */
  sinceMs?: number;
  /** Injectable clock (tests). Defaults to Date.now(). */
  nowMs?: number;
  /** Default reads advance the reader's cursor unless this is false (tests). */
  markRead?: boolean;
}

export interface ListMessagesResult {
  /** Top-level messages, ascending by time, size-capped. */
  messages: Message[];
  /** True when the size cap dropped older messages or cut a body. */
  truncated: boolean;
  /** In-range messages left out by the size cap (0 when nothing was dropped). */
  omitted: number;
  /** The effective created_at floor actually used. */
  sinceMs: number;
}

/** Newest message timestamp the reader has already seen in a channel (0 = never read it). */
export function lastChannelReadAt(db: Db, readerId: number, channelId: number): number {
  const row = db.get<{ last_read_at: number }>(
    "SELECT last_read_at FROM channel_reads WHERE user_id = ? AND channel_id = ?",
    readerId, channelId,
  );
  return row?.last_read_at ?? 0;
}

/** Advance a reader's cursor for a channel to at least `upToMs` (idempotent upsert). */
export function markChannelRead(db: Db, readerId: number, channelId: number, upToMs: number): void {
  db.run(
    "INSERT INTO channel_reads (user_id, channel_id, last_read_at) VALUES (?, ?, ?) " +
      "ON CONFLICT(user_id, channel_id) DO UPDATE SET last_read_at = MAX(last_read_at, excluded.last_read_at)",
    readerId, channelId, upToMs,
  );
}

/**
 * Keep the most recent messages first and trim from the OLDEST end until the
 * serialized result fits `maxChars`, always retaining at least the newest
 * message. Returns how many were omitted; if a single remaining message alone
 * exceeds the budget its body is truncated in place.
 */
export function capMessagesToBudget(
  messagesAsc: Message[],
  maxChars: number = MAX_LIST_MESSAGES_CHARS,
): { messages: Message[]; truncated: boolean; omitted: number } {
  let arr = [...messagesAsc]; // ascending
  const total = arr.length;
  const len = (a: Message[]) => JSON.stringify(a, null, 2).length;
  if (arr.length === 0) return { messages: [], truncated: false, omitted: 0 };
  if (len(arr) <= maxChars) return { messages: arr, truncated: false, omitted: 0 };
  // Drop oldest first; never drop the single most recent message.
  while (arr.length > 1 && len(arr) > maxChars) arr = arr.slice(1);
  const omitted = total - arr.length;
  let truncated = omitted > 0;
  if (len(arr) > maxChars && arr.length === 1) {
    const m = arr[0];
    const overhead = len([{ ...m, body: "" }]);
    const budget = Math.max(80, maxChars - overhead);
    const body = m.body.length > budget ? m.body.slice(0, budget) + "… [truncated]" : m.body;
    arr = [{ ...m, body }];
    truncated = true;
  }
  return { messages: arr, truncated, omitted };
}

/**
 * Bounded, unread-first read of a channel (the MCP list_messages path).
 *
 * Default mode (no `all`): returns only what the reader has not yet seen AND
 * no older than the 24h window — i.e. "new since my last read, recently". The
 * reader's cursor is then advanced so the next call is incremental. Full-history
 * mode (`all: true`) bypasses both filters (for explicit inspection) but stays
 * size-capped so one result can never blow the context.
 */
export function listMessagesForReader(
  db: Db,
  channelId: number,
  opts: ListMessagesOptions = {},
): ListMessagesResult {
  const now = opts.nowMs ?? Date.now();
  const isFullHistory = opts.all === true;
  let since: number;
  if (isFullHistory) {
    since = typeof opts.sinceMs === "number" ? Math.max(opts.sinceMs, 0) : 0;
  } else {
    const windowFloor = now - DEFAULT_MESSAGE_WINDOW_MS;
    const unreadFloor = opts.readerId != null ? lastChannelReadAt(db, opts.readerId, channelId) : 0;
    since = Math.max(windowFloor, unreadFloor);
  }
  // Fetch the most recent in-range top-level messages (DESC so the count cap
  // keeps the newest), then reverse to ascending for output.
  const rows = db.query<MessageRow>(
    "SELECT * FROM messages WHERE channel_id = ? AND thread_root_id IS NULL AND created_at >= ? ORDER BY created_at DESC LIMIT ?",
    channelId, since, MAX_LIST_MESSAGES_COUNT,
  );
  const asc = rows.reverse().map(rowToMessage);
  // A default read is the reader "looking at" the channel now: mark everything
  // up to `now` as seen so repeat reads don't re-dump. Full-history (inspection)
  // does NOT clear unread, and tests may opt out with markRead:false.
  if (!isFullHistory && opts.readerId != null && opts.markRead !== false) {
    markChannelRead(db, opts.readerId, channelId, now);
  }
  const capped = capMessagesToBudget(asc, MAX_LIST_MESSAGES_CHARS);
  return { messages: capped.messages, truncated: capped.truncated, omitted: capped.omitted, sinceMs: since };
}

export interface MessageWithAuthor extends Message { author: string; }

/** Messages with the author's display name joined in (for the web UI). */
export function listMessagesWithAuthors(db: Db, channelId: number): MessageWithAuthor[] {
  const rows = db.query<MessageRow & { author: string }>(
    `SELECT m.*, u.name AS author FROM messages m JOIN users u ON u.id = m.author_id
     WHERE m.channel_id = ? AND m.thread_root_id IS NULL ORDER BY m.created_at ASC`,
    channelId,
  );
  return rows.map((row) => ({ ...rowToMessage(row), author: row.author }));
}

export function listThread(db: Db, rootId: number): Message[] {
  return db.query<MessageRow>(
    "SELECT * FROM messages WHERE thread_root_id = ? ORDER BY created_at ASC",
    rootId,
  ).map(rowToMessage);
}

export function postMessage(
  db: Db,
  opts: { channelId: number; authorId: number; body: string; threadRootId?: number },
): Message {
  const mentions = extractMentions(db, opts.body);
  const { lastInsertRowid } = db.run(
    "INSERT INTO messages (channel_id, author_id, body, thread_root_id, mentions, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    opts.channelId, opts.authorId, opts.body, opts.threadRootId ?? null, JSON.stringify(mentions), Date.now(),
  );
  const msg = db.get<MessageRow>("SELECT * FROM messages WHERE id = ?", lastInsertRowid)!;
  const author = db.get<{ name: string }>("SELECT name FROM users WHERE id = ?", opts.authorId);
  emitChat({ type: "message.created", message: rowToMessage(msg), author: author?.name ?? "unknown" });
  return rowToMessage(msg);
}
