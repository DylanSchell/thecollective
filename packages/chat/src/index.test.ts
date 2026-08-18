import { describe, it, expect } from "vitest";
import { openDb, SCHEMA_SQL, type Db } from "@collective/core";
import { createChannel, ensureChannel, channelIdByName, postMessage, listMessages, extractMentions } from "./index.js";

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
