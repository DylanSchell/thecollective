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

export function listMessages(db: Db, channelId: number): Message[] {
  return db.query<Message>(
    "SELECT * FROM messages WHERE channel_id = ? AND thread_root_id IS NULL ORDER BY created_at ASC",
    channelId,
  );
}

export function listThread(db: Db, rootId: number): Message[] {
  return db.query<Message>(
    "SELECT * FROM messages WHERE thread_root_id = ? ORDER BY created_at ASC",
    rootId,
  );
}

export function postMessage(
  db: Db,
  opts: { channelId: number; authorId: number; body: string; threadRootId?: number },
): Message {
  const { lastInsertRowid } = db.run(
    "INSERT INTO messages (channel_id, author_id, body, thread_root_id, created_at) VALUES (?, ?, ?, ?, ?)",
    opts.channelId, opts.authorId, opts.body, opts.threadRootId ?? null, Date.now(),
  );
  const msg = db.get<Message>("SELECT * FROM messages WHERE id = ?", lastInsertRowid)!;
  const author = db.get<{ name: string }>("SELECT name FROM users WHERE id = ?", opts.authorId);
  emitChat({ type: "message.created", message: msg, author: author?.name ?? "unknown" });
  return msg;
}
