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
