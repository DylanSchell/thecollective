import { describe, it, expect } from "bun:test";
import { openDb, SCHEMA_SQL, type Db, type Message } from "@collective/core";
import { createChannel, ensureChannel, channelIdByName, postMessage, listMessages, extractMentions,
  listMessagesForReader, lastChannelReadAt, markChannelRead, capMessagesToBudget, MAX_LIST_MESSAGES_CHARS } from "./index.js";

function seed(): Db {
  const db = openDb(":memory:");
  for (const sql of SCHEMA_SQL) db.run(sql);
  const now = Date.now();
  db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES (?, ?, ?, ?, ?)", "Devon", "devon@thecollective.com", "developer", "agent", now);
  db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES (?, ?, ?, ?, ?)", "Archi", "archi@thecollective.com", "architect", "agent", now);
  return db;
}

describe("chat mentions", () => {
  it("extractMentions matches known user names only", () => {
    const db = seed();
    expect(extractMentions(db, "hey @Devon please review")).toEqual(["Devon"]);
    expect(extractMentions(db, "@devon and @Archi both")).toEqual(["devon", "Archi"]);
    expect(extractMentions(db, "mentioning @Nobody")).toEqual([]);
    expect(extractMentions(db, "no mentions here")).toEqual([]);
    // dedupe case-insensitively, keep first spelling
    expect(extractMentions(db, "@Devon again @DEVON")).toEqual(["Devon"]);
  });

  it("postMessage stores mentions and listMessages returns them", () => {
    const db = seed();
    const ch = createChannel(db, "general");
    const msg = postMessage(db, { channelId: ch.id, authorId: 1, body: "cc @Archi, fix is in" });
    expect(msg.mentions).toEqual(["Archi"]);
    const all = listMessages(db, ch.id);
    expect(all).toHaveLength(1);
    expect(all[0].mentions).toEqual(["Archi"]);
  });

  it("message without mentions stores an empty list", () => {
    const db = seed();
    const ch = createChannel(db, "general");
    const msg = postMessage(db, { channelId: ch.id, authorId: 1, body: "plain update" });
    expect(msg.mentions).toEqual([]);
  });

  it("ensureChannel provisions once and is idempotent", () => {
    const db = seed();
    const first = ensureChannel(db, "support");
    const second = ensureChannel(db, "support");
    expect(second.id).toBe(first.id);
    const id = channelIdByName(db, "support");
    expect(id).toBe(first.id);
    expect(channelIdByName(db, "nope")).toBeUndefined();
  });
});

// Helpers: a channel with controllable per-message timestamps so the window / cursor
// logic can be exercised deterministically (postMessage stamps Date.now()).
function withChannel(): { db: Db; channelId: number } {
  const db = seed(); // users: Devon(1), Archi(2); schema applied
  const ch = createChannel(db, "general");
  return { db, channelId: ch.id };
}
function addMsg(db: Db, channelId: number, authorId: number, body: string, createdAt: number): void {
  db.run(
    "INSERT INTO messages (channel_id, author_id, body, thread_root_id, mentions, created_at) VALUES (?, ?, ?, NULL, '[]', ?)",
    channelId, authorId, body, createdAt,
  );
}

describe("listMessagesForReader (bounded unread-first reads)", () => {
  it("default read returns only recent (<=24h) unread messages and excludes older ones", () => {
    const { db, channelId } = withChannel();
    const now = Date.now();
    addMsg(db, channelId, 2, "old news", now - 48 * 3600_000);   // outside the 24h window
    addMsg(db, channelId, 2, "recent update", now - 1 * 3600_000); // inside the window
    const res = listMessagesForReader(db, channelId, { readerId: 1, nowMs: now });
    expect(res.messages.map((m) => m.body)).toEqual(["recent update"]);
    expect(res.truncated).toBe(false);
    expect(res.omitted).toBe(0);
    // a default read advances the reader's cursor to now
    expect(lastChannelReadAt(db, 1, channelId)).toBe(now);
  });

  it("unread exclusion: after a read, only NEW messages are returned (already-read ones excluded)", () => {
    const { db, channelId } = withChannel();
    const t0 = Date.now();
    addMsg(db, channelId, 2, "first", t0 - 1 * 3600_000);
    // first read (marks the reader as having seen everything up to t0)
    const first = listMessagesForReader(db, channelId, { readerId: 1, nowMs: t0 });
    expect(first.messages.map((m) => m.body)).toEqual(["first"]);
    // a new message arrives after the read
    addMsg(db, channelId, 2, "second", t0 + 5 * 60_000);
    const second = listMessagesForReader(db, channelId, { readerId: 1, nowMs: t0 + 10 * 60_000 });
    // "first" was already read -> excluded; only the new one shows
    expect(second.messages.map((m) => m.body)).toEqual(["second"]);
  });

  it("markRead:false leaves the cursor untouched (repeatable reads)", () => {
    const { db, channelId } = withChannel();
    const now = Date.now();
    addMsg(db, channelId, 2, "hello", now - 1 * 3600_000);
    listMessagesForReader(db, channelId, { readerId: 1, nowMs: now, markRead: false });
    expect(lastChannelReadAt(db, 1, channelId)).toBe(0); // never advanced
  });

  it("markChannelRead only ever moves the cursor forward (never backwards)", () => {
    const { db, channelId } = withChannel();
    markChannelRead(db, 1, channelId, 1000);
    markChannelRead(db, 1, channelId, 2000);
    expect(lastChannelReadAt(db, 1, channelId)).toBe(2000);
    markChannelRead(db, 1, channelId, 500); // older timestamp must not regress it
    expect(lastChannelReadAt(db, 1, channelId)).toBe(2000);
  });

  it("full history (all:true) includes messages older than the 24h window that default omits", () => {
    const { db, channelId } = withChannel();
    const now = Date.now();
    addMsg(db, channelId, 2, "very old", now - 72 * 3600_000); // outside the window
    addMsg(db, channelId, 2, "recent", now - 1 * 3600_000);
    const def = listMessagesForReader(db, channelId, { readerId: 1, nowMs: now });
    expect(def.messages.map((m) => m.body)).toEqual(["recent"]); // old excluded by window
    const full = listMessagesForReader(db, channelId, { all: true, nowMs: now });
    expect(full.messages.map((m) => m.body)).toEqual(["very old", "recent"]); // ascending, no window
    expect(full.truncated).toBe(false);
  });

  it("full history stays size-capped so one result cannot exceed the char budget", () => {
    const { db, channelId } = withChannel();
    const now = Date.now();
    for (let i = 0; i < 60; i++) {
      addMsg(db, channelId, 2, "m" + i + " " + "x".repeat(1200), now - 3600_000 + i * 1000);
    }
    const full = listMessagesForReader(db, channelId, { all: true, nowMs: now });
    const serialized = JSON.stringify(full.messages, null, 2).length;
    expect(serialized).toBeLessThanOrEqual(MAX_LIST_MESSAGES_CHARS); // hard bound held
    expect(full.truncated).toBe(true);
    expect(full.omitted).toBeGreaterThan(0);
  });

  it("capMessagesToBudget keeps the newest, drops the oldest until within budget", () => {
    const mk = (id: number, n: number): Message =>
      ({ id, channel_id: 1, author_id: 2, body: "y".repeat(n), thread_root_id: null, mentions: [], created_at: id });
    const capped = capMessagesToBudget([mk(0, 2000), mk(1, 2000), mk(2, 2000)], 4000);
    // Oldest is dropped first and the newest is always retained — regardless of
    // exact pretty-printed per-message cost.
    expect(capped.messages[capped.messages.length - 1].id).toBe(2); // newest kept
    expect(capped.messages.map((m) => m.id)).not.toContain(0);      // oldest (id 0) dropped
    expect(capped.omitted).toBeGreaterThan(0);
    expect(capped.truncated).toBe(true);
    // the hard budget is actually respected after capping
    expect(JSON.stringify(capped.messages, null, 2).length).toBeLessThanOrEqual(4000);
    // empty input passes through unchanged
    expect(capMessagesToBudget([], 4000)).toEqual({ messages: [], truncated: false, omitted: 0 });
  });
});
