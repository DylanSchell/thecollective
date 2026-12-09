import { describe, it, expect } from "bun:test";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb, SCHEMA_SQL } from "@collective/core";
import { createChannel } from "@collective/chat";
import { createIssue, updateIssueStatus, subscribeBoard } from "@collective/issues";
import { createProject } from "@collective/projects";
import { createApp } from "./app.js";
import { ensureAgentUsers } from "./agent-users.js";
import { tracePath } from "./trace-store.js";

/**
 * Integration test for the harness standard cycle against the real API app:
 * connect -> read inbox & pending work -> act via a tool -> shutdown.
 * Uses an in-memory DB and calls routes directly through app.request().
 */

function seedDb() {
  const db = openDb(":memory:");
  for (const sql of SCHEMA_SQL) db.run(sql);
  const now = Date.now();
  const { lastInsertRowid: userId } = db.run(
    "INSERT INTO users (name, email, role, kind, created_at) VALUES (?, ?, ?, ?, ?)",
    "Devon", "devon@thecollective.com", "developer", "agent", now,
  );
  const devon = Number(userId);
  const channelId = createChannel(db, "general").id;
  createIssue(db, { title: "Implement chat via the CLI", priority: "medium", assigneeId: devon });
  return { db, devon, channelId };
}

const req = (app: any, path: string, opts: { method?: string; token?: string; body?: unknown } = {}) => {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (opts.token) headers["Authorization"] = "Bearer " + opts.token;
  return app.request(path, {
    method: opts.method ?? (opts.body ? "POST" : "GET"),
    headers,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
};

describe("harness standard cycle (integration)", () => {
  it("GET /api/migration-check returns {ok:true} without auth (issue #173)", async () => {
    const { db } = seedDb();
    const { app } = createApp(db);
    const res = await app.request("/api/migration-check");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; service: string };
    expect(body.ok).toBe(true);
    expect(body.service).toBe("thecollective");
  });

  it("agent inbox is scoped: no self-messages, humans always, agents only on mention", async () => {
    const { db, devon, channelId } = seedDb();
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES (?,?,?,?,?)", "ManagerBot", "managerbot@thecollective.com", "manager", "agent", Date.now());
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES (?,?,?,?,?)", "Archi", "archi@thecollective.com", "architect", "agent", Date.now());
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES (?,?,?,?,?)", "Ada", "ada@thecollective.com", "manager", "human", Date.now());
    const mbot = db.get<{ id: number }>("SELECT id FROM users WHERE email='managerbot@thecollective.com'")!.id;
    const archi = db.get<{ id: number }>("SELECT id FROM users WHERE email='archi@thecollective.com'")!.id;
    const ada = db.get<{ id: number }>("SELECT id FROM users WHERE email='ada@thecollective.com'")!.id;
    const t = Date.now();
    // manager's own report — must NOT appear
    db.run("INSERT INTO messages (channel_id, author_id, body, created_at) VALUES (?,?,?,?)", channelId, mbot, "**Manager cycle complete.** nothing", t + 100);
    // agent mention of the manager — must appear
    db.run("INSERT INTO messages (channel_id, author_id, body, created_at) VALUES (?,?,?,?)", channelId, archi, "@ManagerBot — please review PR #15", t + 200);
    // human message — must appear
    db.run("INSERT INTO messages (channel_id, author_id, body, created_at) VALUES (?,?,?,?)", channelId, ada, "new feature request", t + 300);
    // agent message without mention — must NOT appear
    db.run("INSERT INTO messages (channel_id, author_id, body, created_at) VALUES (?,?,?,?)", channelId, devon, "committed something", t + 400);
    // thread reply — must NOT appear (top-level only)
    const root = db.run("INSERT INTO messages (channel_id, author_id, body, created_at) VALUES (?,?,?,?)", channelId, archi, "@ManagerBot thread start", t + 500).lastInsertRowid;
    db.run("INSERT INTO messages (channel_id, author_id, body, created_at, thread_root_id) VALUES (?,?,?,?,?)", channelId, ada, "reply in thread", t + 600, root);
    // completed-task chatter older than the 24h window — must NOT appear
    db.run("INSERT INTO messages (channel_id, author_id, body, created_at) VALUES (?,?,?,?)", channelId, archi, "@ManagerBot — done with old issue #44, merging", t - 25 * 60 * 60 * 1000);
    // completed-task chatter INSIDE the window but about a DONE issue — must NOT appear
    db.run("INSERT INTO issues (title, status, created_at, updated_at) VALUES (?,?,?,?)", "Old stuck-work", "done", t, t);
    const doneIssue = db.get<{ id: number }>("SELECT id FROM issues WHERE title='Old stuck-work'")!.id;
    db.run("INSERT INTO messages (channel_id, author_id, body, created_at) VALUES (?,?,?,?)", channelId, archi, "@ManagerBot — implemented issue #" + doneIssue + ", merged", t + 800);
    // live-work chatter about an OPEN issue — must appear
    db.run("INSERT INTO issues (title, status, created_at, updated_at) VALUES (?,?,?,?)", "Live bug", "todo", t, t);
    const liveIssue = db.get<{ id: number }>("SELECT id FROM issues WHERE title='Live bug'")!.id;
    db.run("INSERT INTO messages (channel_id, author_id, body, created_at) VALUES (?,?,?,?)", channelId, devon, "@ManagerBot — implemented issue #" + liveIssue + " WIP", t + 900);
    // long body — must be truncated to a digest
    db.run("INSERT INTO messages (channel_id, author_id, body, created_at) VALUES (?,?,?,?)", channelId, ada, "x".repeat(2000), t + 700);
    db.run("INSERT INTO sessions (identity, role, token, status, started_at, last_seen_at) VALUES ('managerbot@thecollective.com','manager','mbot-tok','active',?,?)", Date.now(), Date.now());
    const { app } = createApp(db);
    const res = await (await req(app, "/api/agent/inbox", { token: "mbot-tok" })).json();
    const bodies = (res as any[]).map((m) => m.body);
    expect(bodies.some((b) => b.includes("cycle complete"))).toBe(false);
    expect(bodies.some((b) => b.includes("please review PR #15"))).toBe(true);
    expect(bodies.some((b) => b.includes("new feature request"))).toBe(true);
    expect(bodies.some((b) => b.includes("committed something"))).toBe(false);
    expect(bodies.some((b) => b.includes("reply in thread"))).toBe(false);
    expect(bodies.some((b) => b.includes("old issue #44"))).toBe(false);
    expect(bodies.some((b) => b.includes("implemented issue #" + doneIssue))).toBe(false);
    expect(bodies.some((b) => b.includes("implemented issue #" + liveIssue))).toBe(true);
    expect(bodies.some((b) => b.includes("x".repeat(2000)))).toBe(false);
    expect((res as any[]).filter((m) => m.body === "x".repeat(240)).length).toBe(1);
  });

  it("connect -> read work -> act via tool -> shutdown", async () => {
    const { db } = seedDb();
    const { app } = createApp(db);

    // 1. CONNECT: unknown identity -> 404
    const bad = await req(app, "/api/agent/session", { body: { identity: "nobody@x.com" } });
    expect(bad.status).toBe(404);

    // known identity -> session with role + tools
    const sessionRes = await req(app, "/api/agent/session", { body: { identity: "devon@thecollective.com" } });
    expect(sessionRes.status).toBe(200);
    const session = await sessionRes.json();
    expect(session.token).toBeTruthy();
    expect(session.role).toBe("developer");
    expect(session.systemPrompt).toContain("developer");
    expect(session.tools.map((t: any) => t.name)).toContain("list_issues");

    // 2. READ: inbox + role-matched pending work
    const inboxRes = await req(app, "/api/agent/inbox", { token: session.token });
    expect(inboxRes.status).toBe(200);
    expect(Array.isArray(await inboxRes.json())).toBe(true);

    const workRes = await req(app, "/api/agent/work", { token: session.token });
    expect(workRes.status).toBe(200);
    const work = await workRes.json();
    expect(work.length).toBeGreaterThan(0);
    expect(work[0].kind).toBe("issue");

    // unauthenticated tool call rejected
    const unauth = await req(app, "/api/agent/tool", { body: { name: "list_issues" } });
    expect(unauth.status).toBe(401);

    // 3. ACT: call a role-permitted tool
    const toolRes = await req(app, "/api/agent/tool", { token: session.token, body: { name: "list_issues" } });
    expect(toolRes.status).toBe(200);
    const toolOut = await toolRes.json();
    expect(toolOut.name).toBe("list_issues");
    expect(toolOut.result).toContain("Implement chat via the CLI");

    // role-restricted: developer cannot seed ideas (management cap)
    const denied = await req(app, "/api/agent/tool", { token: session.token, body: { name: "create_idea", args: { title: "x" } } });
    expect(denied.status).toBe(200);
    expect((await denied.json()).result).toContain("ERROR");

    // 4. SHUTDOWN: end the session
    const endRes = await req(app, "/api/agent/session/end", { method: "POST", token: session.token });
    expect(endRes.status).toBe(200);
    expect((await endRes.json()).ok).toBe(true);
  });

  it("heartbeat stamps token activity; the live trace endpoint stores the rendered HTML without ending the session", async () => {
    const { db } = seedDb();
    const traceDir = mkdtempSync(join(tmpdir(), "collective-api-trace-"));
    const { app } = createApp(db, { traceDir });
    const s = await (await req(app, "/api/agent/session", { body: { identity: "devon@thecollective.com" } })).json();

    // 1. heartbeat with the session-file mtime (token activity)
    const hb = await req(app, "/api/agent/heartbeat", { token: s.token, body: { lastActivityAt: 1_700_000_000_000 } });
    expect(hb.status).toBe(200);
    const row = db.get<{ last_activity_at: number | null }>("SELECT last_activity_at FROM sessions WHERE token = ?", s.token)!;
    expect(row.last_activity_at).toBe(1_700_000_000_000);

    // 2. live trace: stored, session stays ACTIVE, trace queryable
    const live = await req(app, "/api/agent/trace", { token: s.token, body: { trace: "<html>live</html>" } });
    expect(live.status).toBe(200);
    const still = db.get<{ status: string; trace: string | null; has_trace: number }>("SELECT status, trace, has_trace FROM sessions WHERE token = ?", s.token)!;
    expect(still.status).toBe("active"); // not ended by the trace push
    expect(still.trace).toBeNull(); // moved out of SQLite
    expect(still.has_trace).toBe(1);
    const sessionId = db.get<{ id: number }>("SELECT id FROM sessions WHERE token = ?", s.token)!.id;
    expect(existsSync(tracePath(traceDir, sessionId))).toBe(true);
    const t = await (await req(app, "/api/sessions/" + sessionId + "/trace")).json();
    expect(t.trace).toContain("live");
    expect(t.status).toBe("active");
  });

  it("dispatch pending flags stalled identities (live session, no token activity beyond the stall window)", async () => {
    const { db } = seedDb();
    const { app } = createApp(db, { workerStallMs: 30 * 60 * 1000 });
    const s = await (await req(app, "/api/agent/session", { body: { identity: "devon@thecollective.com" } })).json();
    const now = Date.now();
    // fresh token activity -> NOT stalled
    db.run("UPDATE sessions SET last_activity_at = ? WHERE token = ?", now, s.token);
    let pending = await (await req(app, "/api/dispatch/pending")).json();
    const devon = (pending.pending ?? pending).find((r: any) => r.identity === "devon@thecollective.com");
    expect(devon.stalled).toBe(false);
    // token activity older than the stall window -> stalled
    db.run("UPDATE sessions SET last_activity_at = ? WHERE token = ?", now - 31 * 60 * 1000, s.token);
    pending = await (await req(app, "/api/dispatch/pending")).json();
    const devon2 = (pending.pending ?? pending).find((r: any) => r.identity === "devon@thecollective.com");
    expect(devon2.stalled).toBe(true);
  });

  it("dispatch pending carries the rework PR's real head branch (no pull-ref ambiguity)", async () => {
    const { db } = seedDb();
    // The seed issue: git-backed project + spec'd + in_progress + a PR back-link => rework work.
    const projId = db.run("INSERT INTO projects (name, git_repo, created_at, updated_at) VALUES (?, ?, ?, ?)", "The Collective", "dylan/thecollective", Date.now(), Date.now()).lastInsertRowid;
    db.run("UPDATE issues SET project_id=?, status='in_progress', spec='spec', pr_number=200, pr_repo='dylan/thecollective'", projId);
    // Fake git workspace: getPr resolves the PR's real head branch from the host.
    const fakeGit = { getPr: async () => ({ head: "fix/issue-delete", headSha: "abc" }) };
    const { app } = createApp(db, { git: fakeGit as any });
    const pending = await (await req(app, "/api/dispatch/pending")).json();
    const devon = (pending.pending ?? pending).find((r: any) => r.identity === "devon@thecollective.com");
    expect(devon.reworkPr).toBe(200);
    expect(devon.reworkPrBranch).toBe("fix/issue-delete");
  });

  it("dispatch pending tolerates a rework whose PR branch cannot be resolved (falls back to null)", async () => {
    const { db } = seedDb();
    const projId = db.run("INSERT INTO projects (name, git_repo, created_at, updated_at) VALUES (?, ?, ?, ?)", "The Collective", "dylan/thecollective", Date.now(), Date.now()).lastInsertRowid;
    db.run("UPDATE issues SET project_id=?, status='in_progress', spec='spec', pr_number=200, pr_repo='dylan/thecollective'", projId);
    const { app } = createApp(db, { git: null }); // no git host in this env
    const pending = await (await req(app, "/api/dispatch/pending")).json();
    const devon = (pending.pending ?? pending).find((r: any) => r.identity === "devon@thecollective.com");
    expect(devon.reworkPr).toBe(200);
    expect(devon.reworkPrBranch).toBeNull();
  });

  it("issues support filters, labels, and due dates over HTTP", async () => {
    const { db, devon } = seedDb();
    const { app } = createApp(db);
    const created = await (await req(app, "/api/issues", {
      body: { title: "Filter me", priority: "high", labels: ["ui", "p1"], dueDate: 1_800_000_000_000, assigneeId: devon },
    })).json();
    expect(created.labels).toEqual(["ui", "p1"]);
    expect(created.due_date).toBe(1_800_000_000_000);

    const byLabel = await (await req(app, "/api/issues?label=ui")).json();
    expect(byLabel.map((i: any) => i.title)).toContain("Filter me");
    const byPriority = await (await req(app, "/api/issues?priority=high")).json();
    expect(byPriority.map((i: any) => i.title)).toContain("Filter me");
    const byAssignee = await (await req(app, `/api/issues?assigneeId=${devon}`)).json();
    expect(byAssignee.map((i: any) => i.title)).toContain("Filter me");
    const none = await (await req(app, "/api/issues?priority=urgent")).json();
    expect(none.map((i: any) => i.title)).not.toContain("Filter me");

    // PATCH status + labels + due date in one call
    const patched = await (await req(app, "/api/issues/" + created.id, {
      method: "PATCH", body: { status: "review", labels: ["ui"], dueDate: null },
    })).json();
    expect(patched.status).toBe("review");
    expect(patched.labels).toEqual(["ui"]);
    expect(patched.due_date).toBeNull();

    // board reflects the filtered view
    const board = await (await req(app, "/api/board?label=ui")).json();
    const titles = board.columns.flatMap((c: any) => c.issues.map((i: any) => i.title));
    expect(titles).toContain("Filter me");
  });

  it("issues reorder endpoint persists lane order", async () => {
    const { db } = seedDb();
    const { app } = createApp(db);
    const a = await (await req(app, "/api/issues", { body: { title: "A" } })).json();
    const b = await (await req(app, "/api/issues", { body: { title: "B" } })).json();
    const c = await (await req(app, "/api/issues", { body: { title: "C" } })).json();
    const res = await (await req(app, "/api/issues/reorder", { body: { status: "todo", orderedIds: [c.id, a.id, b.id] } })).json();
    expect(res.reordered).toBe(3);
    const todo = await (await req(app, "/api/board")).json();
    const todoIds = todo.columns.find((col: any) => col.status === "todo").issues.map((i: any) => i.id);
    // reordered items first, in the given order (any lane-mates compact after)
    expect(todoIds.slice(0, 3)).toEqual([c.id, a.id, b.id]);
  });

  it("/api/board keeps the done lane for the web UI (includeDone: true)", async () => {
    const { db } = seedDb();
    const { app } = createApp(db);
    const done = await (await req(app, "/api/issues", { body: { title: "Shipped item" } })).json();
    await (await req(app, `/api/issues/${done.id}`, { method: "PATCH", body: { status: "done" } })).json();
    const board = await (await req(app, "/api/board")).json();
    const doneCol = board.columns.find((c: any) => c.status === "done");
    expect(doneCol).toBeTruthy();
    expect(doneCol.issues.map((i: any) => i.id)).toContain(done.id);
  });

  it("DELETE /api/issues/:id removes an unguarded issue from any lane and refuses guarded ones", async () => {
    const { db, devon } = seedDb();
    const { app } = createApp(db, { git: null, maxActivePerEndpoint: 4 });
    const dup = await (await req(app, "/api/issues", { body: { title: "duplicate todo" } })).json();
    const claimed = await (await req(app, "/api/issues", { body: { title: "claimed work" } })).json();
    const withPr = await (await req(app, "/api/issues", { body: { title: "open pr work" } })).json();
    db.run("UPDATE issues SET status='in_progress', claimed_by='devon@thecollective.com', updated_at=? WHERE id=?", Date.now(), claimed.id);
    db.run("UPDATE issues SET pr_number=99, pr_repo='thecollective/thecollective', updated_at=? WHERE id=?", Date.now(), withPr.id);

    // an unguarded todo item can be deleted by the sessionless operator, and it
    // disappears from the board (soft delete hides it)
    const delRes = await req(app, `/api/issues/${dup.id}`, { method: "DELETE" });
    expect(delRes.status).toBe(200);
    expect((await delRes.json()).deleted).toBe(true);
    const after = await (await req(app, "/api/board")).json();
    const titles = after.columns.flatMap((c: any) => c.issues.map((i: any) => i.title));
    expect(titles).not.toContain("duplicate todo");
    expect(titles).toContain("claimed work");

    // AC2 — an actively claimed in_progress item is refused with 409
    const conflict = await req(app, `/api/issues/${claimed.id}`, { method: "DELETE" });
    expect(conflict.status).toBe(409);
    expect((await conflict.json()).error).toContain("in progress and claimed");
    expect((await (await req(app, `/api/issues/${claimed.id}`)).json()).status).toBe("in_progress");

    // AC2 — an issue with an open PR is refused with 409
    const prConflict = await req(app, `/api/issues/${withPr.id}`, { method: "DELETE" });
    expect(prConflict.status).toBe(409);
    expect((await prConflict.json()).error).toContain("open pull request #99");

    // deleting a missing issue is a 404
    expect((await req(app, "/api/issues/99999", { method: "DELETE" })).status).toBe(404);

    // AC4 — an execution role may delete only an issue it is the assignee of.
    const { app: app2 } = createApp(db, { git: null, maxActivePerEndpoint: 4 });
    const sessionRes = await req(app2, "/api/agent/session", { body: { identity: "devon@thecollective.com" } });
    const session = await sessionRes.json();
    const forbidden = await req(app2, `/api/issues/${claimed.id}`, { method: "DELETE", token: session.token });
    expect(forbidden.status).toBe(403);
    expect((await forbidden.json()).error).toContain("assignee");
    const mine = await (await req(app2, "/api/issues", { body: { title: "my own" } })).json();
    db.run("UPDATE issues SET assignee_id=? WHERE id=?", devon, mine.id);
    const allowed = await req(app2, `/api/issues/${mine.id}`, { method: "DELETE", token: session.token });
    expect(allowed.status).toBe(200);
    expect((await allowed.json()).deleted).toBe(true);

    // AC4 — architect/support cannot delete (not the assignee, not manager).
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES (?,?,?,?,?)", "Archi", "archi@thecollective.com", "architect", "agent", Date.now());
    const archi = await (await req(app2, "/api/agent/session", { body: { identity: "archi@thecollective.com" } })).json();
    const archiForbidden = await req(app2, `/api/issues/${withPr.id}`, { method: "DELETE", token: archi.token });
    expect(archiForbidden.status).toBe(403);
  });

  it("force-delete of a claimed in-progress ticket kills the agent session + records a kill tombstone (issue #485)", async () => {
    const { db } = seedDb();
    const { app } = createApp(db);
    const claimed = await (await req(app, "/api/issues", { body: { title: "runaway work" } })).json();
    db.run("UPDATE issues SET status='in_progress', claimed_by='devon@thecollective.com', updated_at=? WHERE id=?", Date.now(), claimed.id);
    // Normal (non-force) delete stays GUARDED — 409, as before.
    const guarded = await req(app, `/api/issues/${claimed.id}`, { method: "DELETE" });
    expect(guarded.status).toBe(409);
    expect((await guarded.json()).error).toContain("in progress and claimed");
    // Force-delete routes through the kill path: ends devon's active session
    // rows, records a kill tombstone, then soft-deletes + releases the claim.
    db.run("INSERT INTO sessions (identity, role, status, started_at, last_seen_at) VALUES (?, 'developer', 'active', ?, ?)", "devon@thecollective.com", Date.now(), Date.now());
    const forced = await req(app, `/api/issues/${claimed.id}?force=1`, { method: "DELETE" });
    expect(forced.status).toBe(200);
    expect((await forced.json()).deleted).toBe(true);
    // The claim is released (soft delete clears claimed_by) and the issue is gone.
    const row = db.get<{ claimed_by: string | null }>("SELECT claimed_by FROM issues WHERE id=?", claimed.id);
    expect(row!.claimed_by).toBeNull();
    // The devon session was ended + a kill tombstone recorded (so the dispatcher
    // does not immediately respawn devon).
    const sess = db.get<{ status: string }>("SELECT status FROM sessions WHERE identity='devon@thecollective.com' ORDER BY id DESC LIMIT 1");
    expect(sess!.status).toBe("ended");
    const killed = db.get<{ identity: string }>("SELECT identity FROM agent_kills WHERE identity='devon@thecollective.com'");
    expect(killed!.identity).toBe("devon@thecollective.com");
  });

  it("POST /api/agents/:id/kill ends the agent session and marks it terminated (issue #485)", async () => {
    const { db, devon } = seedDb();
    const { app } = createApp(db);
    // Start a live session for devon (the connect gate stamps an active row).
    const sess = await (await req(app, "/api/agent/session", { body: { identity: "devon@thecollective.com" } })).json();
    const liveRow = db.get<{ status: string }>("SELECT status FROM sessions WHERE identity='devon@thecollective.com' ORDER BY id DESC LIMIT 1");
    expect(liveRow!.status).toBe("active");
    // Kill by roster id (the user id).
    const kill = await req(app, `/api/agents/${devon}/kill`, { body: { reason: "operator_kill" } });
    expect(kill.status).toBe(200);
    expect((await kill.json()).killed).toBe(true);
    // The persisted session row is ended + a tombstone recorded.
    const after = db.get<{ status: string }>("SELECT status FROM sessions WHERE identity='devon@thecollective.com' ORDER BY id DESC LIMIT 1");
    expect(after!.status).toBe("ended");
    expect(db.get<{ identity: string }>("SELECT identity FROM agent_kills WHERE identity='devon@thecollective.com'")!.identity).toBe("devon@thecollective.com");
    // The killed session's token can no longer call tools (401).
    const tool = await req(app, "/api/agent/tool", { method: "POST", token: sess.token, body: { name: "list_issues", args: {} } });
    expect(tool.status).toBe(401);
    // Unknown agent id -> 404.
    expect((await req(app, "/api/agents/99999/kill", { method: "POST", body: { reason: "x" } })).status).toBe(404);
  });

  it("DELETE records a rejected-idea row (title+description+reason), idempotent on re-delete (issue #227)", async () => {
    const { db } = seedDb();
    const { app } = createApp(db);
    const issue = await (await req(app, "/api/issues", { body: { title: "Dark mode", description: "Theme toggle" } })).json();
    const del = await req(app, `/api/issues/${issue.id}?reason=not%20needed`, { method: "DELETE" });
    expect(del.status).toBe(200);
    const rows = db.query<{ source_issue_id: number | null; title: string; description: string | null; reason: string | null }>("SELECT * FROM rejected_ideas");
    expect(rows).toHaveLength(1);
    expect(rows[0].source_issue_id).toBe(issue.id);
    expect(rows[0].title).toBe("Dark mode");
    expect(rows[0].description).toBe("Theme toggle");
    expect(rows[0].reason).toBe("not needed");
    // Re-deleting the same issue 404s (already soft-deleted) — so no duplicate
    // rejected-idea row is ever created via the API (idempotent by construction).
    const del2 = await req(app, `/api/issues/${issue.id}`, { method: "DELETE" });
    expect(del2.status).toBe(404);
    expect(db.query<{ n: number }>("SELECT COUNT(*) n FROM rejected_ideas WHERE source_issue_id = ?", issue.id)[0].n).toBe(1);
  });

  it("deleting an architect-feature suggestion with a generic title persists the CONCRETE idea (issue #310)", async () => {
    const { db } = seedDb();
    db.run("INSERT INTO projects (name, git_repo, created_at, updated_at) VALUES (?,?,?,?)", "Aircade", "owner/aircade", 1, 1);
    const projId = db.get<{ id: number }>("SELECT id FROM projects WHERE name='Aircade'")!.id;
    const { app } = createApp(db, { git: null });
    // The architect left the generic request title in place and wrote the concrete
    // idea into the description (update_issue title=... may be omitted). Deleting
    // the suggestion must persist the ACTUAL idea so future runs dedupe against it.
    const issue = createIssue(db, { projectId: projId, title: "Suggest a new feature or improvement for Aircade", description: "Add the minesweeper game to Aircade", status: "backlog", labels: ["architect-feature"], priority: "low" });
    const del = await req(app, `/api/issues/${issue.id}`, { method: "DELETE" });
    expect(del.status).toBe(200);
    const rows = db.query<{ title: string; description: string }>("SELECT title, description FROM rejected_ideas");
    expect(rows).toHaveLength(1);
    // The concrete suggestion becomes the rejected idea's title, not the boilerplate request.
    expect(rows[0].title).toBe("Add the minesweeper game to Aircade");
    expect(rows[0].description).toBe("Suggest a new feature or improvement for Aircade");
  });

  it("deleting a generic (unfilled) architect-feature request does NOT persist boilerplate as the idea (issue #310)", async () => {
    const { db } = seedDb();
    db.run("INSERT INTO projects (name, git_repo, created_at, updated_at) VALUES (?,?,?,?)", "Aircade", "owner/aircade", 1, 1);
    const projId = db.get<{ id: number }>("SELECT id FROM projects WHERE name='Aircade'")!.id;
    const { app } = createApp(db, { git: null });
    const issue = createIssue(db, { projectId: projId, title: "Suggest a new feature or improvement for Aircade", description: "The architect should propose a new feature or improvement for the project \"Aircade\". Before suggesting anything, the architect MUST consult three sources of truth.", status: "backlog", labels: ["architect-feature"], priority: "low" });
    const del = await req(app, `/api/issues/${issue.id}`, { method: "DELETE" });
    expect(del.status).toBe(200);
    const rows = db.query<{ title: string; description: string }>("SELECT title, description FROM rejected_ideas");
    expect(rows).toHaveLength(1);
    // No concrete idea to capture — keep the (generic) title as-is; the boilerplate
    // instruction must NOT be promoted to the rejected idea's title.
    expect(rows[0].title).toBe("Suggest a new feature or improvement for Aircade");
  });

  it("GET /api/issues/deleted lists soft-deleted issues and POST /:id/restore brings one back (issue #338)", async () => {
    const { db } = seedDb();
    db.run("INSERT INTO projects (name, created_at, updated_at) VALUES (?,?,?)", "P", 1, 1);
    const projId = db.get<{ id: number }>("SELECT id FROM projects WHERE name='P'")!.id;
    const { app } = createApp(db);
    const a = await (await req(app, "/api/issues", { body: { title: "a", projectId: projId } })).json();
    const b = await (await req(app, "/api/issues", { body: { title: "b", projectId: projId } })).json();
    await req(app, `/api/issues/${a.id}`, { method: "DELETE" });
    await req(app, `/api/issues/${b.id}`, { method: "DELETE" });
    // The deleted view lists both, newest first, with prior lane + deleted_by.
    const deleted = await (await req(app, `/api/issues/deleted?projectId=${projId}`)).json();
    expect(deleted.map((d: any) => d.id)).toEqual([b.id, a.id]);
    expect(deleted[0].priorLane).toBe("todo");
    expect(deleted[0].deleted_by).toBe("operator");
    // Restore brings it back to its prior lane; it leaves the deleted list.
    const restored = await req(app, `/api/issues/${a.id}/restore`, { method: "POST" });
    expect(restored.status).toBe(200);
    expect((await restored.json()).restored).toBe(true);
    const after = await (await req(app, `/api/issues/deleted?projectId=${projId}`)).json();
    expect(after.map((d: any) => d.id)).toEqual([b.id]);
    expect((await (await req(app, `/api/issues/${a.id}`)).json()).status).toBe("todo");
    // Restore to a chosen lane via ?status=.
    await req(app, `/api/issues/${b.id}/restore?status=review`, { method: "POST" });
    expect((await (await req(app, `/api/issues/${b.id}`)).json()).status).toBe("review");
  });

  it("board surfaces a PR link for review-lane issues with an open PR, none otherwise", async () => {
    const { db, devon } = seedDb();
    const withPr = createIssue(db, { title: "Has open PR", assigneeId: devon });
    db.run("UPDATE issues SET status='review', pr_number=42, pr_repo='dylan/thecollective', updated_at=? WHERE id=?", Date.now(), withPr.id);
    const withoutPr = createIssue(db, { title: "No open PR" });
    db.run("UPDATE issues SET status='review', pr_number=NULL, pr_repo=NULL, updated_at=? WHERE id=?", Date.now(), withoutPr.id);
    const { app } = createApp(db, { git: null });
    const board = await (await req(app, "/api/board")).json();
    const review = board.columns.find((col: any) => col.status === "review").issues;
    const has = review.find((i: any) => i.title === "Has open PR");
    const none = review.find((i: any) => i.title === "No open PR");
    expect(has.prUrl).toContain("/dylan/thecollective/pulls/42");
    expect(has.prUrl).toMatch(/^https?:\/\//);
    expect(has.pr_number).toBe(42);
    expect(has.pr_repo).toBe("dylan/thecollective");
    expect(none.prUrl).toBeNull();
    // Cards in other lanes carry no PR link.
    const todo = board.columns.find((col: any) => col.status === "todo").issues[0];
    expect(todo.prUrl).toBeUndefined();
  });

  it("chat messages extract and expose mentions", async () => {
    const { db, channelId } = seedDb();
    const { app } = createApp(db);
    const msg = await (await req(app, "/api/messages", {
      body: { channelId, body: "@Devon please take a look" },
    })).json();
    expect(msg.mentions).toContain("Devon");
    const msgs = await (await req(app, `/api/channels/${channelId}/messages`)).json();
    expect(msgs[msgs.length - 1].mentions).toContain("Devon");
  });

  it("projects expose a repo_url and chat messages carry author names", async () => {
    const { db } = seedDb();
    db.run("INSERT INTO projects (name, description, status, git_host, git_repo, created_at, updated_at) VALUES (?,?,?,?,?,?,?)", "Site", "", "in_progress", "forgejo", "thecollective/public-marketing-site", 1, 1);
    db.run("INSERT INTO projects (name, description, status, created_at, updated_at) VALUES (?,?,?,?,?)", "NoRepo", "", "idea", 1, 1);
    const { app } = createApp(db, { git: null });

    const projects = await (await req(app, "/api/projects")).json();
    const site = projects.find((p: any) => p.name === "Site");
    expect(site.repo_url).toContain("thecollective/public-marketing-site");
    const noRepo = projects.find((p: any) => p.name === "NoRepo");
    expect(noRepo.repo_url).toBeNull();

    const posted = await (await req(app, "/api/messages", { body: { channelId: 1, body: "hello" } })).json();
    expect(typeof posted.author).toBe("string");
    expect(posted.author.length).toBeGreaterThan(0);
    const msgs = await (await req(app, "/api/channels/1/messages")).json();
    expect(msgs[msgs.length - 1].author).toBe(posted.author);
  });

  // Issue #171: the top-bar "Architect features" button creates a backlog item
  // per project for the architect to fill in, and repeated clicks never duplicate
  // an already-open request for the same project.
  it("architect-features enqueues a backlog suggestion per project (idempotent), and only the human can move a backlog item to todo", async () => {
    const { db } = seedDb();
    db.run("INSERT INTO projects (name, git_repo, created_at, updated_at) VALUES (?,?,?,?)", "A", "owner/a", 1, 1);
    db.run("INSERT INTO projects (name, git_repo, created_at, updated_at) VALUES (?,?,?,?)", "B", "owner/b", 1, 1);
    const { app } = createApp(db, { git: null });

    // First click: a backlog item is created for every project.
    const r1 = await req(app, "/api/architect-features", { method: "POST" });
    expect(r1.status).toBe(201);
    const body1 = await r1.json();
    expect(body1.created.length).toBe(2);
    expect(body1.skipped.length).toBe(0);
    const ids = body1.created.map((x: any) => x.issueId);
    // They are backlog items tagged architect-feature, in the backlog lane.
    const board = await (await req(app, "/api/board")).json();
    const backlogCol = board.columns.find((c: any) => c.status === "backlog");
    expect(backlogCol).toBeDefined();
    for (const id of ids) {
      const issue = backlogCol.issues.find((i: any) => i.id === id);
      expect(issue).toBeDefined();
      expect(issue.labels).toContain("architect-feature");
      // The embedded hint must require the architect to consult all three
      // duplicate-checks (merged feat-commit feed, rejected-ideas registry,
      // open backlog) before writing a suggestion (architect feature #239).
      expect(issue.description).toContain("list_merged_feats");
      expect(issue.description).toContain("list_rejected_ideas");
      expect(issue.description).toMatch(/open backlog/i);
    }

    // Second click: idempotent — already-open requests are skipped.
    const r2 = await (await req(app, "/api/architect-features", { method: "POST" })).json();
    expect(r2.created.length).toBe(0);
    expect(r2.skipped.length).toBe(2);

    // Only the human operator (sessionless web request) can move a backlog item
    // to todo; an agent session cannot.
    const [id] = ids;
    const human = await req(app, "/api/issues/" + id, { method: "PATCH", body: { status: "todo" } });
    expect(human.status).toBe(200);

    // Move another backlog item to todo via an agent (archi) session -> rejected.
    const otherId = ids[1];
    const sess = await (await req(app, "/api/agent/session", { body: { identity: "devon@thecollective.com" } })).json();
    const agentMove = await req(app, "/api/issues/" + otherId, { method: "PATCH", token: sess.token, body: { status: "todo" } });
    expect(agentMove.status).toBe(409);
  });

  // Issue #260: the architect-feature task's hint must embed the ALREADY-SHIPPED
  // feat titles (from the git host) inline, so the architect cannot re-propose a
  // feature the project already has (e.g. minesweeper on Aircade).
  it("architect-feature work hint embeds the project's merged feat titles from git (issue #260)", async () => {
    const { db } = seedDb();
    db.run("INSERT INTO projects (name, git_repo, created_at, updated_at) VALUES (?,?,?,?)", "Aircade", "owner/aircade", 1, 1);
    const projId = db.get<{ id: number }>("SELECT id FROM projects WHERE name='Aircade'")!.id;
    db.run("INSERT INTO issues (project_id, title, description, status, priority, labels, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)", projId, "Suggest a new feature or improvement for Aircade", "", "backlog", "low", '["architect-feature"]', 1, 1);
    // Fake git host whose main branch already has a minesweeper feat commit.
    const fakeGit = { listGitLog: async () => ([
      { sha: "a", message: "feat(core): add minesweeper game", author: "x", date: 1 },
      { sha: "b", message: "fix(core): patch scoring", author: "x", date: 2 },
    ]) };
    const { app } = createApp(db, { git: fakeGit as any });
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES (?,?,?,?,?)", "Archi", "archi@thecollective.com", "architect", "agent", 1);
    const sess = await (await req(app, "/api/agent/session", { body: { identity: "archi@thecollective.com" } })).json();
    expect(sess.token).toBeTruthy();
    const workRes = await req(app, "/api/agent/work", { token: sess.token });
    expect(workRes.status).toBe(200);
    const work = await workRes.json();
    const fs = work.find((w: any) => w.kind === "issue" && (w.hint ?? "").includes("Feature-suggestion request"));
    expect(fs).toBeDefined();
    // The merged feat title (subject, prefix stripped) is inline in the hint.
    expect(fs.hint).toContain("FEATURES ALREADY SHIPPED ON THIS PROJECT'S MAIN BRANCH");
    expect(fs.hint).toContain("add minesweeper game");
    // fix-scoped commits are excluded — only feat titles.
    expect(fs.hint).not.toContain("patch scoring");
  });

  it("sessions expire after the TTL", async () => {
    const { db } = seedDb();
    // TTL 0: any session is immediately stale
    const { app } = createApp(db, { git: null, sessionTtlMs: 0 });
    const sessionRes = await req(app, "/api/agent/session", { body: { identity: "devon@thecollective.com" } });
    expect(sessionRes.status).toBe(200);
    const session = await sessionRes.json();
    // token is already expired -> tool call unauthorized
    const toolRes = await req(app, "/api/agent/tool", { token: session.token, body: { name: "list_issues" } });
    expect(toolRes.status).toBe(401);
    // persisted row was ended by expiry
    const sessions = await (await req(app, "/api/sessions?active=1")).json();
    expect(sessions).toEqual([]);
  });

  it("per-identity gate: one agent cannot run two tasks at once", async () => {
    const { db } = seedDb();
    const { app } = createApp(db, { git: null });
    const first = await req(app, "/api/agent/session", { body: { identity: "devon@thecollective.com" } });
    expect(first.status).toBe(200);
    // same identity again -> 409 "identity busy" (the per-persona gate is the
    // only identity-level constraint; there is no global agent cap)
    const second = await req(app, "/api/agent/session", { body: { identity: "devon@thecollective.com" } });
    expect(second.status).toBe(409);
    const body = await second.json();
    expect(body.error).toContain("identity busy");
    // ending the first session frees the identity
    await req(app, "/api/agent/session/end", { method: "POST", token: (await first.json()).token });
    const third = await req(app, "/api/agent/session", { body: { identity: "devon@thecollective.com" } });
    expect(third.status).toBe(200);
  });

  it("sessions store + serve a pi trace on completion (trace read API + no-trace state)", async () => {
    const { db } = seedDb();
    const traceDir = mkdtempSync(join(tmpdir(), "collective-api-trace-"));
    const { app } = createApp(db, { git: null, traceDir });

    // connect a session and end it WITHOUT a trace -> no-trace state, no link
    const noTraceSession = await (await req(app, "/api/agent/session", { body: { identity: "devon@thecollective.com" } })).json();
    await req(app, "/api/agent/session/end", { method: "POST", token: noTraceSession.token });
    const endedRow = db.get<{ id: number }>("SELECT id FROM sessions WHERE token=?", noTraceSession.token)!;
    const noTrace = await (await req(app, `/api/sessions/${endedRow.id}/trace`)).json();
    expect(noTrace.hasTrace).toBe(false);
    expect(noTrace.trace).toBeNull();

    // sessions list exposes has_trace=false (no link rendered) and never leaks the trace body
    const list = await (await req(app, "/api/sessions")).json();
    const listed = list.find((s: any) => s.id === endedRow.id);
    expect(listed.has_trace).toBe(false);
    expect(listed.trace).toBeUndefined();

    // connect again and end WITH a rendered trace -> stored + served
    const traced = await (await req(app, "/api/agent/session", { body: { identity: "devon@thecollective.com" } })).json();
    const traceHtml = "<html><body><h1>trace</h1></body></html>";
    await req(app, "/api/agent/session/end", { method: "POST", token: traced.token, body: { trace: traceHtml } });
    const tracedRow = db.get<{ id: number; trace: string | null; has_trace: number }>("SELECT id, trace, has_trace FROM sessions WHERE token=?", traced.token)!;
    expect(tracedRow.trace).toBeNull(); // disk is the source of truth
    expect(tracedRow.has_trace).toBe(1);
    expect(existsSync(tracePath(traceDir, tracedRow.id))).toBe(true);
    const traceRes = await (await req(app, `/api/sessions/${tracedRow.id}/trace`)).json();
    expect(traceRes.hasTrace).toBe(true);
    expect(traceRes.trace).toBe(traceHtml);
    expect(traceRes.sessionId).toBe(tracedRow.id);

    // Legacy fallback: a pre-migration DB body with no file still serves.
    const legacyId = db.run("INSERT INTO sessions (identity, role, status, started_at, trace) VALUES ('legacy@x.com','developer','ended',?,?)", Date.now(), "<html>legacy</html>").lastInsertRowid;
    const legacyRes = await (await req(app, `/api/sessions/${legacyId}/trace`)).json();
    expect(legacyRes.hasTrace).toBe(true);
    expect(legacyRes.trace).toBe("<html>legacy</html>");
    expect(existsSync(tracePath(traceDir, Number(legacyId)))).toBe(false);

    const list2 = await (await req(app, "/api/sessions")).json();
    const listed2 = list2.find((s: any) => s.id === tracedRow.id);
    expect(listed2.has_trace).toBe(true);
    expect(listed2.trace).toBeUndefined();

    // unknown session id -> 404
    const missing = await req(app, "/api/sessions/999999/trace");
    expect(missing.status).toBe(404);
  });

  it("agent issue payload carries project context + a compact open-issue summary (no done/backlog items)", async () => {
    const { db } = seedDb();
    const projId = db.run("INSERT INTO projects (name, git_repo, deployable, created_at, updated_at) VALUES (?,?,?,?,?)", "Aircade", "thecollective/aircade", 1, Date.now(), Date.now()).lastInsertRowid;
    const open = createIssue(db, { title: "Open work", projectId: projId });
    const done = createIssue(db, { title: "Shipped work", projectId: projId });
    const backlog = createIssue(db, { title: "Staged idea", projectId: projId });
    db.run("UPDATE issues SET status='done' WHERE id=?", done.id);
    db.run("UPDATE issues SET status='backlog' WHERE id=?", backlog.id);
    db.run("UPDATE issues SET status='done' WHERE project_id IS NULL"); // the seed issue
    const { app } = createApp(db, { git: null });
    const s = await (await req(app, "/api/agent/session", { body: { identity: "devon@thecollective.com" } })).json();
    const issue = await (await req(app, "/api/agent/issue/" + open.id, { token: s.token })).json();
    expect(issue.project).toBe("Aircade");
    expect(issue.projectRepo).toBe("thecollective/aircade");
    expect(issue.projectDeployable).toBe(true);
    const ids = issue.openIssues.map((i: any) => i.id);
    expect(ids).toContain(open.id);
    expect(ids).not.toContain(done.id);
    expect(ids).not.toContain(backlog.id);
    expect(issue.openIssues.every((i: any) => i.status !== "done")).toBe(true);
    expect(issue.openIssues.every((i: any) => i.status !== "backlog")).toBe(true);
    // issues without a project get an empty open-issue picture, no crash
    const noProj = await (await req(app, "/api/agent/issue/" + (await (await req(app, "/api/issues")).json())[0].id, { token: s.token })).json();
    expect(Array.isArray(noProj.openIssues)).toBe(true);
  });

  it("hides list_issues from the architect's tool manifest and refuses it at dispatch", async () => {
    const { db } = seedDb();
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES (?,?,?,?,?)", "Archi", "archi@thecollective.com", "architect", "agent", Date.now());
    const { app } = createApp(db, { git: null, maxActivePerEndpoint: 4 });
    const archi = await (await req(app, "/api/agent/session", { body: { identity: "archi@thecollective.com" } })).json();
    const names = archi.tools.map((t: any) => t.name);
    expect(names).toContain("get_issue");
    expect(names).toContain("get_project");
    expect(names).not.toContain("list_issues");
    // the structural guard: even a direct call by name is refused
    const blocked = await req(app, "/api/agent/tool", { token: archi.token, body: { name: "list_issues", args: {} } });
    expect(blocked.status).toBe(403);
    // developers keep the full surface
    const devon = await (await req(app, "/api/agent/session", { body: { identity: "devon@thecollective.com" } })).json();
    expect(devon.tools.map((t: any) => t.name)).toContain("list_issues");
  });

  it("hides list_messages from every non-support role and keeps it for support", async () => {
    const { db, channelId } = seedDb(); // seedDb creates devon@thecollective.com as a developer
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES (?,?,?,?,?)", "Support", "support@thecollective.com", "support", "agent", Date.now());
    const { app } = createApp(db, { git: null, maxActivePerEndpoint: 4 });
    // non-support role: list_messages absent from the manifest AND refused at dispatch
    const devon = await (await req(app, "/api/agent/session", { body: { identity: "devon@thecollective.com" } })).json();
    expect(devon.tools.map((t: any) => t.name)).not.toContain("list_messages");
    const blocked = await req(app, "/api/agent/tool", { token: devon.token, body: { name: "list_messages", args: { channelId } } });
    expect(blocked.status).toBe(403);
    // support keeps the archive read (recent support-channel messages)
    const support = await (await req(app, "/api/agent/session", { body: { identity: "support@thecollective.com" } })).json();
    expect(support.tools.map((t: any) => t.name)).toContain("list_messages");
    const ok = await req(app, "/api/agent/tool", { token: support.token, body: { name: "list_messages", args: { channelId } } });
    expect(ok.status).toBe(200);
  });

  it("per-endpoint cap: two personas share an endpoint up to its cap, the third is 409'd", async () => {
    const db = openDb(":memory:");
    for (const sql of SCHEMA_SQL) db.run(sql);
    const now = Date.now();
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES (?,?,?,?,?)", "Devon", "devon@thecollective.com", "developer", "agent", now);
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES (?,?,?,?,?)", "Rex", "rex@thecollective.com", "developer", "agent", now);
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES (?,?,?,?,?)", "JuniorBot", "juniorbot@thecollective.com", "junior", "agent", now);
    const { app } = createApp(db, { git: null, maxActivePerEndpoint: 2 });
    const first = await req(app, "/api/agent/session", { body: { identity: "devon@thecollective.com" } });
    expect(first.status).toBe(200);
    // second persona on the SAME resolved endpoint (both inherit builtin) -> ok at cap 2
    const second = await req(app, "/api/agent/session", { body: { identity: "rex@thecollective.com" } });
    expect(second.status).toBe(200);
    // third persona on the same endpoint -> 409 endpoint busy
    const third = await req(app, "/api/agent/session", { body: { identity: "juniorbot@thecollective.com" } });
    expect(third.status).toBe(409);
    const body = await third.json();
    expect(body.error).toContain("endpoint busy");
    expect(body.maxPerEndpoint).toBe(2);
    // ending one session frees the slot
    await req(app, "/api/agent/session/end", { method: "POST", token: (await second.json()).token });
    const fourth = await req(app, "/api/agent/session", { body: { identity: "juniorbot@thecollective.com" } });
    expect(fourth.status).toBe(200);
  });

  it("serializes agents on the SAME endpoint (per-endpoint gate)", async () => {
    const db = openDb(":memory:");
    for (const sql of SCHEMA_SQL) db.run(sql);
    const now = Date.now();
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES (?,?,?,?,?)", "Devon", "devon@thecollective.com", "developer", "agent", now);
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES (?,?,?,?,?)", "JuniorBot", "juniorbot@thecollective.com", "junior", "agent", now);
    // both on the SAME endpoint (no agent_config override -> both inherit builtin)
    const { app } = createApp(db, { git: null, maxActivePerEndpoint: 1 });
    const a = await req(app, "/api/agent/session", { body: { identity: "devon@thecollective.com" } });
    expect(a.status).toBe(200);
    // different identity, SAME resolved endpoint -> 409 per-endpoint (identity gate passes)
    const b = await req(app, "/api/agent/session", { body: { identity: "juniorbot@thecollective.com" } });
    expect(b.status).toBe(409);
    const body = await b.json();
    expect(body.error).toContain("endpoint busy");
    expect(body.maxPerEndpoint).toBe(1);
    // ending the first session frees the endpoint slot
    await req(app, "/api/agent/session/end", { method: "POST", token: (await a.json()).token });
    const c = await req(app, "/api/agent/session", { body: { identity: "juniorbot@thecollective.com" } });
    expect(c.status).toBe(200);
  });

  // Issue #206: the per-endpoint cap compares host:port, not the full URL path.
  it("per-endpoint cap collapses same host:port across path variants (issue #206)", async () => {
    const db = openDb(":memory:");
    for (const sql of SCHEMA_SQL) db.run(sql);
    const now = Date.now();
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES (?,?,?,?,?)", "Devon", "devon@thecollective.com", "developer", "agent", now);
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES (?,?,?,?,?)", "JuniorBot", "juniorbot@thecollective.com", "junior", "agent", now);
    // Same host:port but DIFFERENT path variants -> must collapse to ONE endpoint.
    db.run("INSERT INTO agent_config (role, provider, model, base_url, enabled, updated_at) VALUES (?,?,?,?,?,?)",
      "developer", "llama-swap", "qwen36-35b", "http://host.docker.internal:8080/v1", 1, now);
    db.run("INSERT INTO agent_config (role, provider, model, base_url, enabled, updated_at) VALUES (?,?,?,?,?,?)",
      "junior", "llama-swap", "qwen36-35b", "http://host.docker.internal:8080/", 1, now);
    const { app } = createApp(db, { git: null, maxActivePerEndpoint: 1 });
    const a = await req(app, "/api/agent/session", { body: { identity: "devon@thecollective.com" } });
    expect(a.status).toBe(200);
    // Different path variant, SAME host:port -> 409 per-endpoint (the old bug compared paths as distinct).
    const b = await req(app, "/api/agent/session", { body: { identity: "juniorbot@thecollective.com" } });
    expect(b.status).toBe(409);
    expect((await b.json()).error).toContain("endpoint busy");
  });

  it("distinct host:port remain separate endpoints (issue #206)", async () => {
    const db = openDb(":memory:");
    for (const sql of SCHEMA_SQL) db.run(sql);
    const now = Date.now();
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES (?,?,?,?,?)", "Devon", "devon@thecollective.com", "developer", "agent", now);
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES (?,?,?,?,?)", "JuniorBot", "juniorbot@thecollective.com", "junior", "agent", now);
    db.run("INSERT INTO agent_config (role, provider, model, base_url, enabled, updated_at) VALUES (?,?,?,?,?,?)",
      "developer", "llama-swap", "qwen36-35b", "http://host.docker.internal:8080", 1, now);
    db.run("INSERT INTO agent_config (role, provider, model, base_url, enabled, updated_at) VALUES (?,?,?,?,?,?)",
      "junior", "llama-swap", "qwen36-35b", "http://192.168.178.241:8080", 1, now);
    const { app } = createApp(db, { git: null, maxActivePerEndpoint: 1 });
    const d = await req(app, "/api/agent/session", { body: { identity: "devon@thecollective.com" } });
    const j = await req(app, "/api/agent/session", { body: { identity: "juniorbot@thecollective.com" } });
    expect(d.status).toBe(200);
    expect(j.status).toBe(200); // distinct host -> parallel
  });

  it("allows junior and devon to run in parallel on different endpoints", async () => {
    const db = openDb(":memory:");
    for (const sql of SCHEMA_SQL) db.run(sql);
    const now = Date.now();
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES (?,?,?,?,?)", "Devon", "devon@thecollective.com", "developer", "agent", now);
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES (?,?,?,?,?)", "JuniorBot", "juniorbot@thecollective.com", "junior", "agent", now);
    // junior points at the mac-mini endpoint; devon inherits the builtin llama-swap
    db.run("INSERT INTO agent_config (role, provider, model, base_url, enabled, updated_at) VALUES (?,?,?,?,?,?)",
      "junior", "llama-swap", "qwen36-35b", "http://mac-mini-desktop.local:8080", 1, now);
    const { app } = createApp(db, { git: null, maxActivePerEndpoint: 1 });
    const d = await req(app, "/api/agent/session", { body: { identity: "devon@thecollective.com" } });
    const j = await req(app, "/api/agent/session", { body: { identity: "juniorbot@thecollective.com" } });
    expect(d.status).toBe(200);
    expect(j.status).toBe(200); // different endpoints -> parallel
  });

  it("prunes idle sessions so a dead agent does not hold the slot", async () => {
    const { db } = seedDb();
    const { app } = createApp(db, { git: null, maxAgentIdleMs: 0 });
    const sess = await (await req(app, "/api/agent/session", { body: { identity: "devon@thecollective.com" } })).json();
    // idle (maxAgentIdleMs 0): the next authenticated call is rejected and the slot freed
    const toolRes = await req(app, "/api/agent/tool", { token: sess.token, body: { name: "list_issues" } });
    expect(toolRes.status).toBe(401);
    const again = await req(app, "/api/agent/session", { body: { identity: "devon@thecollective.com" } });
    expect(again.status).toBe(200);
  });

  it("heartbeat persists last_seen_at so a slow-but-healthy run survives an API restart", async () => {
    const { db } = seedDb();
    const { app } = createApp(db, { git: null });
    const sess = await (await req(app, "/api/agent/session", { body: { identity: "devon@thecollective.com" } })).json();
    const before = db.get<{ last_seen_at: number }>("SELECT last_seen_at FROM sessions WHERE token = ?", sess.token)!.last_seen_at;
    await new Promise((r) => setTimeout(r, 5));
    const hb = await req(app, "/api/agent/heartbeat", { method: "POST", token: sess.token });
    expect(hb.status).toBe(200);
    const after = db.get<{ last_seen_at: number }>("SELECT last_seen_at FROM sessions WHERE token = ?", sess.token)!.last_seen_at;
    expect(after).toBeGreaterThan(before);
  });

  it("boot sweep only ends stale 'active' rows, never fresh liveness (restart resilience)", async () => {
    const { db } = seedDb();
    const now = Date.now();
    // stale pre-restart session: no heartbeats -> ended at boot
    db.run("INSERT INTO sessions (identity, role, token, status, started_at, last_seen_at) VALUES ('devon@thecollective.com','developer','dead-token','active',?,NULL)", now - 1000);
    // fresh pre-restart session: a live worker mid-turn across the restart (self-deploy)
    db.run("INSERT INTO sessions (identity, role, token, status, started_at, last_seen_at) VALUES ('devon@thecollective.com','developer','live-token','active',?,?)", now - 60_000, now - 5_000);
    createApp(db, { git: null }); // boot
    const rows = db.query("SELECT * FROM sessions WHERE status='active'");
    expect(rows.length).toBe(1);
    expect((rows[0] as any).token).toBe("live-token");
  });

  it("a worker's token stays authorized across an API restart (persisted session)", async () => {
    const { db } = seedDb();
    // simulate: worker connected, heartbeated, then the api restarted. The token
    // survives in the DB with fresh liveness; bearer() must rebuild the in-memory
    // entry instead of 401-ing a live worker.
    db.run("INSERT INTO sessions (identity, role, token, status, started_at, last_seen_at) VALUES ('devon@thecollective.com','developer','persisted-token','active',?,?)", Date.now() - 60_000, Date.now() - 5_000);
    const { app } = createApp(db, { git: null });
    const toolRes = await req(app, "/api/agent/tool", { token: "persisted-token", body: { name: "list_issues" } });
    expect(toolRes.status).toBe(200);
    const hb = await req(app, "/api/agent/heartbeat", { method: "POST", token: "persisted-token" });
    expect(hb.status).toBe(200);
    // the rebuilt session heartbeats refresh the persisted row
    const row = db.query<{ last_seen_at: number }>("SELECT last_seen_at FROM sessions WHERE token='persisted-token'");
    expect(row[0].last_seen_at).toBeGreaterThan(Date.now() - 5_000);
  });

  it("dispatch/pending sweeps PR-less review ghosts back to todo (no freeze)", async () => {
    const { db, devon } = seedDb();
    const { app } = createApp(db);
    const ghost = createIssue(db, { title: "PR-less ghost", assigneeId: devon });
    db.run("UPDATE issues SET status='review', pr_number=NULL, pr_repo=NULL, updated_at=? WHERE id=?", Date.now() - 11 * 60_000, ghost.id);
    const res = await (await req(app, "/api/dispatch/pending")).json();
    expect(res.reviewBacklog).toBe(0);
    const row = db.query<{ status: string; assignee_id: number | null }>("SELECT status, assignee_id FROM issues WHERE id=?", ghost.id)[0];
    expect(row.status).toBe("todo");
    expect(row.assignee_id).toBe(devon); // kept so the dispatcher re-claims
  });

  it("dispatch/pending keeps a review item with a pr back-link in review", async () => {
    const { db } = seedDb();
    const { app } = createApp(db);
    const real = createIssue(db, { title: "has PR" });
    db.run("UPDATE issues SET status='review', pr_number=99, pr_repo='dylan/thecollective', updated_at=? WHERE id=?", Date.now() - 11 * 60_000, real.id);
    const res = await (await req(app, "/api/dispatch/pending")).json();
    expect(res.reviewBacklog).toBe(1);
    // the dispatcher's per-endpoint launch gate reads the endpoint cap (no global cap)
    expect(res.maxPerEndpoint).toBe(1);
  });

  it("dispatch/pending reports each worker's resolved endpoint for the per-endpoint launch gate", async () => {
    const { db } = seedDb();
    const now = Date.now();
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES (?,?,?,?,?)", "JuniorBot", "juniorbot@thecollective.com", "junior", "agent", now);
    db.run("INSERT INTO agent_config (role, provider, model, base_url, enabled, updated_at) VALUES (?,?,?,?,?,?)",
      "junior", "llama-swap", "qwen36-35b", "http://mac-mini-desktop.local:8080", 1, now);
    const { app } = createApp(db);
    const res = await (await req(app, "/api/dispatch/pending")).json();
    const junior = res.pending.find((p: { identity: string }) => p.identity === "juniorbot@thecollective.com");
    expect(junior.endpoint).toBe("http://mac-mini-desktop.local:8080");
    expect(junior.endpointBusy).toBe(false);
    const devon = res.pending.find((p: { role: string }) => p.role === "developer");
    expect(devon.endpoint).toBeTruthy(); // builtin llama-swap default
    expect(devon.endpoint).not.toBe(junior.endpoint); // different endpoints -> can run in parallel
  });

  it("dispatch/pending does not count PR-less review ghosts in the backlog (they can never merge, must not freeze execution)", async () => {
    const { db } = seedDb();
    const { app } = createApp(db);
    const fresh = createIssue(db, { title: "fresh review" });
    db.run("UPDATE issues SET status='review', pr_number=NULL, pr_repo=NULL, updated_at=? WHERE id=?", Date.now() - 60_000, fresh.id);
    const res = await (await req(app, "/api/dispatch/pending")).json();
    expect(res.reviewBacklog).toBe(0); // PR-less ghost: not review work, must not hold off execution
    // a PR-backed review item DOES count (the dispatcher must prioritize the review lane)
    db.run("UPDATE issues SET pr_number=7, pr_repo='dylan/thecollective', updated_at=? WHERE id=?", Date.now() - 60_000, fresh.id);
    const res2 = await (await req(app, "/api/dispatch/pending")).json();
    expect(res2.reviewBacklog).toBe(1);
  });

  it("dispatch/pending never surfaces the deploy lane as agent work (owned by the deterministic deploy-runner)", async () => {
    const { db } = seedDb();
    const now = Date.now();
    // The deploy lane is NOT execution work: merged, deployable issues land in
    // 'deploy' and are shipped by the deterministic deploy-runner — no agent
    // identity may ever be dispatched for it.
    db.run("INSERT INTO projects (name, git_repo, deployable, created_at, updated_at) VALUES ('Aircade','thecollective/aircade',1,?,?)", now, now);
    const proj = db.get<{ id: number }>("SELECT id FROM projects ORDER BY id DESC LIMIT 1")!.id;
    const dep = createIssue(db, { title: "ship it", projectId: proj });
    db.run("UPDATE issues SET status='deploy', spec='written' WHERE id=?", dep.id);
    const { app } = createApp(db, { git: null });
    const res = await (await req(app, "/api/dispatch/pending")).json();
    // no identity carries a deploy-lane item (and no devops identity exists at all)
    for (const r of res.pending as any[]) {
      expect(r.identity).not.toBe("devopsbot@thecollective.com");
      expect(r.work).toBe(0);
    }
  });

  it("dispatch/pending reports execution-role work + review backlog for the dispatcher", async () => {
    const { db, devon } = seedDb();
    const { app } = createApp(db);
    // the seeded issue is spec-less -> not dispatchable; spec it + add a task
    db.run("UPDATE issues SET spec='written' WHERE title='Implement chat via the CLI'");
    createIssue(db, { title: "assigned task", assigneeId: devon });
    db.run("UPDATE issues SET spec='written' WHERE title='assigned task'");
    const res = await (await req(app, "/api/dispatch/pending")).json();
    expect(typeof res.reviewBacklog).toBe("number");
    const rows = res.pending;
    const devonRow = rows.find((r: any) => r.identity === "devon@thecollective.com");
    expect(devonRow.work).toBe(2); // seeded issue + assigned task
    // each row carries the resolved endpoint + busy flags for the dispatcher
    expect(typeof devonRow.endpoint).toBe("string");
    expect(typeof devonRow.endpointBusy).toBe("boolean");
    expect(typeof devonRow.identityBusy).toBe("boolean");
    // manager is scheduler-driven and excluded
    const managerRow = rows.find((r: any) => r.identity === "managerbot@thecollective.com");
    expect(managerRow).toBeUndefined();
    // architect is now dispatchable for REVIEW-lane work (worker with the repo
    // checked out); with no review items it reports work 0
    const archiRow = rows.find((r: any) => r.identity === "archi@thecollective.com");
    expect(archiRow).toBeDefined();
    expect(archiRow.work).toBe(0);
    expect(archiRow.issueId).toBeNull();
    expect(archiRow.reviewPr).toBeNull();
  });

  it("dispatch/claim refuses spec-less or rank-less issues (spec + rank are the in_progress gate)", async () => {
    const { db, devon } = seedDb();
    const { app } = createApp(db);
    // spec-less assigned todo -> claim 409
    const noSpec = createIssue(db, { title: "no spec", assigneeId: devon });
    const r1 = await req(app, "/api/dispatch/claim", { body: { identity: "devon@thecollective.com", issueId: noSpec.id } });
    expect(r1.status).toBe(409);
    expect(await r1.text()).toContain("has no spec");
    expect(db.get<{ status: string }>("SELECT status FROM issues WHERE id=?", noSpec.id)!.status).toBe("todo");
    // spec WITHOUT a rank -> still 409 (the rank is the deterministic routing input)
    db.run("UPDATE issues SET spec='written' WHERE id=?", noSpec.id);
    const r1b = await req(app, "/api/dispatch/claim", { body: { identity: "devon@thecollective.com", issueId: noSpec.id } });
    expect(r1b.status).toBe(409);
    expect(await r1b.text()).toContain("specRank");
    // spec + rank -> claim succeeds
    db.run("UPDATE issues SET spec_rank='senior' WHERE id=?", noSpec.id);
    const r2 = await req(app, "/api/dispatch/claim", { body: { identity: "devon@thecollective.com", issueId: noSpec.id } });
    expect(r2.status).toBe(200);
    expect(db.get<{ status: string }>("SELECT status FROM issues WHERE id=?", noSpec.id)!.status).toBe("in_progress");
  });

  it("dispatch/pending surfaces review-lane work for the architect with the PR back-link", async () => {
    const { db } = seedDb();
    const { app } = createApp(db);
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES ('Archi','archi@thecollective.com','architect','agent',?)", Date.now());
    db.run("INSERT INTO projects (name, git_repo, deployable, created_at, updated_at) VALUES ('Aircade', 'thecollective/aircade', 1, ?, ?)", Date.now(), Date.now());
    const proj = db.get<{ id: number }>("SELECT id FROM projects ORDER BY id DESC LIMIT 1")!;
    // put an issue in review with a PR back-link (like a just-opened PR)
    const { id } = createIssue(db, { title: "awaiting review", projectId: proj.id });
    db.run("UPDATE issues SET status='review', pr_number=16, pr_repo='thecollective/aircade' WHERE id=?", id);
    const res = await (await req(app, "/api/dispatch/pending")).json();
    expect(res.reviewBacklog).toBe(1);
    const archiRow = res.pending.find((r: any) => r.identity === "archi@thecollective.com")!;
    expect(archiRow.work).toBe(1);
    expect(archiRow.issueId).toBe(id);
    expect(archiRow.reviewPr).toBe(16);
    expect(archiRow.repo).toBe("thecollective/aircade");
  });

  it("work/peek resolves pending work deterministically without opening a session", async () => {
    const { db, devon } = seedDb();
    const { app } = createApp(db, { git: null });
    const peek = await (await req(app, "/api/agent/work/peek", { body: { identity: "devon@thecollective.com" } })).json();
    // devon is a developer: sees todo/in_progress issues (the seeded one is todo+unassigned)
    expect(Array.isArray(peek.items)).toBe(true);
    expect(peek.items.length).toBeGreaterThan(0);
    // the change fingerprint is present so the scheduler can skip unchanged queues
    expect(typeof peek.fp).toBe("string");
    expect(peek.fp.length).toBeGreaterThan(0);
    // peek must NOT create a session row
    const sessions = await (await req(app, "/api/sessions?limit=50")).json();
    expect(sessions).toEqual([]);
    // unknown identity -> 404
    const bad = await req(app, "/api/agent/work/peek", { body: { identity: "nobody@x.com" } });
    expect(bad.status).toBe(404);
  });

  it("work/peek reports endpointBusy/identityBusy so the scheduler skips instead of spawning a doomed child", async () => {
    const { db } = seedDb();
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES (?,?,?,?,?)", "Archi", "archi@thecollective.com", "architect", "agent", Date.now());
    const { app } = createApp(db, { git: null, maxActivePerEndpoint: 1 });
    // archi (architect) occupies the shared llama-swap endpoint (builtin resolution)
    const archi = await req(app, "/api/agent/session", { body: { identity: "archi@thecollective.com" } });
    expect(archi.status).toBe(200);
    // devon resolves to the SAME endpoint -> peek flags endpointBusy (would 409 at connect)
    const peek = await (await req(app, "/api/agent/work/peek", { body: { identity: "devon@thecollective.com" } })).json();
    expect(peek.endpointBusy).toBe(true);
    expect(peek.identityBusy).toBe(false);
    // archi's own peek is identityBusy (same persona already has a live session)
    const archiPeek = await (await req(app, "/api/agent/work/peek", { body: { identity: "archi@thecollective.com" } })).json();
    expect(archiPeek.identityBusy).toBe(true);
    await req(app, "/api/agent/session/end", { method: "POST", token: (await archi.json()).token });
    const free = await (await req(app, "/api/agent/work/peek", { body: { identity: "devon@thecollective.com" } })).json();
    expect(free.endpointBusy).toBe(false);
  });

  it("coordination roles count toward the per-endpoint cap (no exemption)", async () => {
    const { db } = seedDb();
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES (?,?,?,?,?)", "Archi", "archi@thecollective.com", "architect", "agent", Date.now());
    const { app } = createApp(db, { git: null, maxActivePerEndpoint: 1 });
    const archi = await req(app, "/api/agent/session", { body: { identity: "archi@thecollective.com" } });
    expect(archi.status).toBe(200);
    // architect is NOT exempt: devon on the same resolved endpoint is 409'd at cap 1
    const devon = await req(app, "/api/agent/session", { body: { identity: "devon@thecollective.com" } });
    expect(devon.status).toBe(409);
    expect((await devon.json()).error).toContain("endpoint busy");
  });

  it("session is isolated per app instance", async () => {
    const a = createApp(seedDb().db);
    const b = createApp(seedDb().db);
    const sa = await (await req(a.app, "/api/agent/session", { body: { identity: "devon@thecollective.com" } })).json();
    const inboxB = await req(b.app, "/api/agent/inbox", { token: sa.token });
    expect(inboxB.status).toBe(401); // token from app A is not valid in app B
  });
});

describe("agent runtime configuration (Spec 03)", () => {
  function managerApp() {
    const db = openDb(":memory:");
    for (const sql of SCHEMA_SQL) db.run(sql);
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES ('Ada','ada@thecollective.com','manager','human',?)", Date.now());
    const { app } = createApp(db, { git: null });
    return { db, app };
  }

  it("GET /api/config/agents returns rows, env, builtin and effective chain", async () => {
    const { app } = managerApp();
    const res = await req(app, "/api/config/agents");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.rows).toEqual([]);
    expect(body.builtin.provider).toBe("llama-swap");
    expect(body.effective).toBeInstanceOf(Array);
    const architect = body.effective.find((e: any) => e.role === "architect");
    expect(architect.provider).toBe("llama-swap");
    expect(architect.enabled).toBe(true);
    // per-request LLM timeout: built-in default 30 min flows through resolution
    expect(body.builtin.request_timeout_ms).toBe(30 * 60_000);
    expect(architect.request_timeout_ms).toBe(30 * 60_000);
    expect(architect.source.request_timeout_ms).toBe("builtin");
  });

  it("PATCH upserts rows, coerces enabled, and reflects in the chain", async () => {
    const { app } = managerApp();
    const patch = await req(app, "/api/config/agents", {
      method: "PATCH",
      body: { rows: [{ role: "architect", provider: "llama-swap", model: "deepseek-v4-flash-0731", base_url: "http://arch:8080", enabled: false }] },
    });
    expect(patch.status).toBe(200);
    const saved = await patch.json();
    const row = saved.rows.find((r: any) => r.role === "architect");
    expect(row.enabled).toBe(0);
    const arch = saved.effective.find((e: any) => e.role === "architect");
    expect(arch.enabled).toBe(false);
    expect(arch.model).toBe("deepseek-v4-flash-0731");
    expect(arch.source.model).toBe("role");
    // persisted in the store
    const again = await (await req(app, "/api/config/agents")).json();
    expect(again.rows.find((r: any) => r.role === "architect").base_url).toBe("http://arch:8080");
  });

  it("API key: PATCH set/clear round-trip with masked read-back in the UI endpoint", async () => {
    const { app } = managerApp();
    // set a key on the global row
    const set = await req(app, "/api/config/agents", {
      method: "PATCH",
      body: { rows: [{ role: "*", api_key: "sk-secret-123" }] },
    });
    expect(set.status).toBe(200);
    // UI endpoint never reveals the raw secret
    const ui = await (await req(app, "/api/config/agents")).json();
    const g = ui.rows.find((r: any) => r.role === "*");
    expect(g.api_key).toBe("\u2022\u2022\u2022\u2022"); // masked marker
    expect(g.api_key).not.toContain("sk-secret");
    const eff = ui.effective.find((e: any) => e.role === "architect");
    expect(eff.api_key).toBe("\u2022\u2022\u2022\u2022");
    expect(eff.source.api_key).toBe("global");
    // resolution endpoint exposes the real value (pi bridge needs it)
    const sess = await (await req(app, "/api/agent/session", { body: { identity: "ada@thecollective.com" } })).json();
    const resolved = await (await req(app, "/api/agent/config", { token: sess.token })).json();
    expect(resolved.api_key).toBe("sk-secret-123");
    // absent api_key on a later patch keeps the stored key
    await req(app, "/api/config/agents", {
      method: "PATCH",
      body: { rows: [{ role: "*", model: "kept-model" }] },
    });
    const after = await (await req(app, "/api/config/agents")).json();
    expect(after.rows.find((r: any) => r.role === "*").api_key).toBe("\u2022\u2022\u2022\u2022"); // still set
    // explicit empty/clear removes the stored key
    await req(app, "/api/config/agents", {
      method: "PATCH",
      body: { rows: [{ role: "*", api_key: "" }] },
    });
    const cleared = await (await req(app, "/api/config/agents")).json();
    expect(cleared.rows.find((r: any) => r.role === "*").api_key).toBeNull();
  });

  it("request timeout: PATCH set/keep/clear round-trips into the effective chain", async () => {
    const { app } = managerApp();
    // set a per-role timeout (30 min default -> 15 min override)
    const set = await req(app, "/api/config/agents", {
      method: "PATCH",
      body: { rows: [{ role: "manager", request_timeout_ms: 15 * 60_000 }] },
    });
    expect(set.status).toBe(200);
    const eff = (await set.json()).effective.find((e: any) => e.role === "manager");
    expect(eff.request_timeout_ms).toBe(15 * 60_000);
    expect(eff.source.request_timeout_ms).toBe("role");
    // absent request_timeout_ms on a later patch keeps the stored value
    await req(app, "/api/config/agents", {
      method: "PATCH",
      body: { rows: [{ role: "manager", model: "kept-model" }] },
    });
    const after = await (await req(app, "/api/config/agents")).json();
    expect(after.rows.find((r: any) => r.role === "manager").request_timeout_ms).toBe(15 * 60_000);
    // resolution endpoint (pi bridge) carries the role override
    const sess = await (await req(app, "/api/agent/session", { body: { identity: "ada@thecollective.com" } })).json();
    const resolved = await (await req(app, "/api/agent/config", { token: sess.token })).json();
    expect(resolved.request_timeout_ms).toBe(15 * 60_000);
    expect(resolved.source.request_timeout_ms).toBe("role");
    // explicit null clears it back to inherit (built-in 30 min wins again)
    await req(app, "/api/config/agents", {
      method: "PATCH",
      body: { rows: [{ role: "manager", request_timeout_ms: null }] },
    });
    const cleared = await (await req(app, "/api/config/agents")).json();
    expect(cleared.rows.find((r: any) => r.role === "manager").request_timeout_ms).toBeNull();
    const eff2 = cleared.effective.find((e: any) => e.role === "manager");
    expect(eff2.request_timeout_ms).toBe(30 * 60_000);
    expect(eff2.source.request_timeout_ms).toBe("builtin");
    const resolved2 = await (await req(app, "/api/agent/config", { token: sess.token })).json();
    expect(resolved2.request_timeout_ms).toBe(30 * 60_000);
  });

  it("PATCH rejects unknown roles", async () => {
    const { app } = managerApp();
    const res = await req(app, "/api/config/agents", {
      method: "PATCH",
      body: { rows: [{ role: "not-a-role", model: "x" }] },
    });
    expect(res.status).toBe(422);
  });

  it("PATCH validates non-empty provider/model when set", async () => {
    const { app } = managerApp();
    const res = await req(app, "/api/config/agents", {
      method: "PATCH",
      body: { rows: [{ role: "architect", model: "" }] },
    });
    expect(res.status).toBe(400); // zod: empty string fails min(1)
  });

  it("GET /api/agent/config resolves for the session role via Bearer", async () => {
    const { app } = managerApp();
    const sess = await (await req(app, "/api/agent/session", { body: { identity: "ada@thecollective.com" } })).json();
    await req(app, "/api/config/agents", {
      method: "PATCH",
      token: sess.token,
      body: { rows: [{ role: "manager", model: "manager-model", enabled: 1 }] },
    });
    const cfg = await (await req(app, "/api/agent/config", { token: sess.token })).json();
    expect(cfg.role).toBe("manager");
    expect(cfg.model).toBe("manager-model");
    expect(cfg.source.model).toBe("role");
  });

  it("GET /api/agent/config requires a Bearer session", async () => {
    const { app } = managerApp();
    const res = await req(app, "/api/agent/config");
    expect(res.status).toBe(401);
  });

  it("enforces config.manage for authenticated non-manager roles", async () => {
    const { app } = managerApp();
    // start a developer session
    const sess = await (await req(app, "/api/agent/session", { body: { identity: "ada@thecollective.com" } })).json();
    // force the session role to developer by inserting a developer user with same name? Instead, create a developer user.
    const devDb = openDb(":memory:");
    for (const sql of SCHEMA_SQL) devDb.run(sql);
    devDb.run("INSERT INTO users (name, email, role, kind, created_at) VALUES ('Devon','devon@thecollective.com','developer','agent',?)", Date.now());
    const { app: devApp } = createApp(devDb, { git: null });
    const devSess = await (await req(devApp, "/api/agent/session", { body: { identity: "devon@thecollective.com" } })).json();
    const res = await req(devApp, "/api/config/agents", { method: "PATCH", token: devSess.token, body: { rows: [{ role: "developer", model: "x" }] } });
    expect(res.status).toBe(403);
    const getRes = await req(devApp, "/api/config/agents", { token: devSess.token });
    expect(getRes.status).toBe(403);
  });
});

describe("releases API (Spec 06)", () => {
  function releaseApp() {
    const db = openDb(":memory:");
    for (const sql of SCHEMA_SQL) db.run(sql);
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES ('ReleaseBot','releasebot@thecollective.com','release','agent',?)", Date.now());
    db.run("INSERT INTO projects (name, status, deployable, created_at, updated_at) VALUES ('Aircade','in_progress',1,?,?)", Date.now(), Date.now());
    const { app } = createApp(db, { git: null });
    return { db, app };
  }
  async function releaseSession(app: any) {
    const res = await req(app, "/api/agent/session", { body: { identity: "releasebot@thecollective.com" } });
    expect(res.status).toBe(200);
    return (await res.json()) as { token: string; role: string; capabilities: string[] };
  }

  it("release role can create a release and the capability is granted", async () => {
    const { app } = releaseApp();
    const sess = await releaseSession(app);
    expect(sess.role).toBe("release");
    expect(sess.capabilities).toContain("releases.create");
    expect(sess.capabilities).toContain("releases.deploy");

    const res = await req(app, "/api/releases", { method: "POST", token: sess.token, body: { name: "v1.1", description: "Q3 ship" } });
    expect(res.status).toBe(201);
    const rel = await res.json();
    expect(rel.status).toBe("draft");

    const list = await (await req(app, "/api/releases", { token: sess.token })).json();
    expect(list).toHaveLength(1);
  });

  it("assigns an issue to a release via PATCH /api/issues/:id and reports readiness", async () => {
    const { db, app } = releaseApp();
    const sess = await releaseSession(app);
    const rel = await (await req(app, "/api/releases", { method: "POST", token: sess.token, body: { name: "v1.1" } })).json();
    const issue = createIssue(db, { projectId: 1, title: "Snake game", priority: "high" });

    const patch = await req(app, "/api/issues/" + issue.id, { method: "PATCH", body: { releaseId: rel.id } });
    expect(patch.status).toBe(200);
    expect((await patch.json()).release_id).toBe(rel.id);

    const detail = await (await req(app, "/api/releases/" + rel.id, { token: sess.token })).json();
    expect(detail.issues).toHaveLength(1);
    expect(detail.readiness.ready).toBe(false);
    expect(detail.readiness.total).toBe(1);
  });

  it("deploy endpoint rejects an unready release and accepts a ready one", async () => {
    const { db, app } = releaseApp();
    const sess = await releaseSession(app);
    const rel = await (await req(app, "/api/releases", { method: "POST", token: sess.token, body: { name: "v1.1" } })).json();
    const issue = createIssue(db, { projectId: 1, title: "Snake game" });
    await req(app, "/api/issues/" + issue.id, { method: "PATCH", body: { releaseId: rel.id } });

    // not ready -> 409
    const bad = await req(app, "/api/releases/" + rel.id + "/deploy", { method: "POST", token: sess.token });
    expect(bad.status).toBe(409);

    // finish the issue -> ready -> deploy succeeds
    updateIssueStatus(db, issue.id, "done");
    const ok = await req(app, "/api/releases/" + rel.id + "/deploy", { method: "POST", token: sess.token });
    expect(ok.status).toBe(200);
    expect((await ok.json()).status).toBe("deploying");
  });
});

describe("self-deploy build marker (issue #166)", () => {
  function app() {
    const db = openDb(":memory:");
    for (const sql of SCHEMA_SQL) db.run(sql);
    const { app: a } = createApp(db, { git: null });
    return a;
  }

  it("health and ping advertise the current build marker", async () => {
    const a = app();
    const health = await (await req(a, "/health")).json();
    expect(health.ok).toBe(true);
    expect(health.service).toBe("thecollective");
    expect(typeof health.build).toBe("string");
    expect(health.build.length).toBeGreaterThan(0);

    const ping = await (await req(a, "/api/ping")).json();
    expect(ping.ok).toBe(true);
    expect(ping.build).toBe(health.build);
  });
});

describe("deterministic orchestration (work-cycle, liveness, recovery)", () => {
  it("connect supersedes a stale persisted session but 409s a working one", async () => {
    const { db } = seedDb();
    const { app } = createApp(db, { git: null });
    // stale zombie: a persisted active row from a crashed worker, old last_seen
    db.run("INSERT INTO sessions (identity, role, token, status, started_at, last_seen_at) VALUES (?,?,?,?,?,?)",
      "devon@thecollective.com", "developer", "dead-token", "active", Date.now() - 1_200_000, Date.now() - 1_200_000);
    // fresh connect must SUPERSEDE the stale row (latest wins per persona), not 409
    const ok = await req(app, "/api/agent/session", { body: { identity: "devon@thecollective.com" } });
    expect(ok.status).toBe(200);
    const zombie = db.get<{ status: string }>("SELECT status FROM sessions WHERE token = 'dead-token'")!;
    expect(zombie.status).toBe("ended");
    // while the persona is working (live session, fresh last_seen) a second connect 409s
    const again = await req(app, "/api/agent/session", { body: { identity: "devon@thecollective.com" } });
    expect(again.status).toBe(409);
    expect((await again.json()).error).toContain("identity busy");
  });

  it("heartbeat keeps a long turn alive and refreshes persisted last_seen", async () => {
    const { db } = seedDb();
    const { app } = createApp(db, { git: null, maxAgentIdleMs: 60_000 });
    const sess = await (await req(app, "/api/agent/session", { body: { identity: "devon@thecollective.com" } })).json();
    const before = db.get<{ last_seen_at: number }>("SELECT last_seen_at FROM sessions WHERE token = ?", sess.token)!.last_seen_at;
    await new Promise((r) => setTimeout(r, 5));
    const hb = await req(app, "/api/agent/heartbeat", { method: "POST", token: sess.token });
    expect(hb.status).toBe(200);
    const after = db.get<{ last_seen_at: number }>("SELECT last_seen_at FROM sessions WHERE token = ?", sess.token)!.last_seen_at;
    expect(after).toBeGreaterThan(before);
    // unauthorized heartbeat rejected
    expect((await req(app, "/api/agent/heartbeat", { method: "POST" })).status).toBe(401);
  });

  it("dispatch/claim deterministically moves the picked item todo -> in_progress", async () => {
    const { db, devon } = seedDb();
    const { app } = createApp(db, { git: null });
    const proj = db.run("INSERT INTO projects (name, status, git_host, git_repo, created_at, updated_at) VALUES (?,?,?,?,?,?)",
      "Platform", "in_progress", "forgejo", "dylan/thecollective", Date.now(), Date.now());
    const issue = createIssue(db, { title: "Scoped work", priority: "high", assigneeId: devon, projectId: Number(proj.lastInsertRowid) });
    db.run("UPDATE issues SET spec='written', spec_rank='senior' WHERE id=?", issue.id);
    const res = await req(app, "/api/dispatch/claim", { body: { identity: "devon@thecollective.com", issueId: issue.id } });
    expect(res.status).toBe(200);
    const row = db.get<{ status: string; claimed_by: string | null }>("SELECT status, claimed_by FROM issues WHERE id = ?", issue.id)!;
    expect(row.status).toBe("in_progress");
    expect(row.claimed_by).toBe("devon@thecollective.com");
    // re-claim by the same identity refreshes; by another identity -> 409
    const again = await req(app, "/api/dispatch/claim", { body: { identity: "devon@thecollective.com", issueId: issue.id } });
    expect(again.status).toBe(200);
    // pending now exposes the deterministic candidate (issueId + repo-less pick)
    const pending = await (await req(app, "/api/dispatch/pending")).json();
    const devonRow = pending.pending.find((r: any) => r.identity === "devon@thecollective.com");
    expect(devonRow.issueId).toBe(issue.id);
  });

  it("dispatch/claim lets the assignee fresh-claim an unclaimed in_progress item (rework dispatch)", async () => {
    const { db, devon } = seedDb();
    const now = Date.now();
    const { lastInsertRowid: juniorId } = db.run(
      "INSERT INTO users (name, email, role, kind, created_at) VALUES (?, ?, ?, ?, ?)",
      "JuniorBot", "juniorbot@thecollective.com", "junior", "agent", now,
    );
    const junior = Number(juniorId);
    const { app } = createApp(db, { git: null });
    // REQUEST_CHANGES returned the issue to in_progress with the PR kept and the
    // claim cleared (advanceIssueAfterReview); the rework must be dispatchable.
    const issue = createIssue(db, { title: "rework me", assigneeId: devon });
    db.run("UPDATE issues SET status='in_progress', pr_number=19, pr_repo='thecollective/aircade', claimed_by=NULL, claimed_at=NULL WHERE id=?", issue.id);
    const res = await req(app, "/api/dispatch/claim", { body: { identity: "devon@thecollective.com", issueId: issue.id } });
    expect(res.status).toBe(200);
    const row = db.get<{ status: string; claimed_by: string | null; pr_number: number | null }>(
      "SELECT status, claimed_by, pr_number FROM issues WHERE id = ?", issue.id)!;
    expect(row.status).toBe("in_progress"); // rework stays in the lane
    expect(row.claimed_by).toBe("devon@thecollective.com");
    expect(row.pr_number).toBe(19); // SAME PR — open_pr refuses duplicates
    // while claimed, another identity cannot take it
    const again = await req(app, "/api/dispatch/claim", { body: { identity: "juniorbot@thecollective.com", issueId: issue.id } });
    expect(again.status).toBe(409);
  });

  it("dispatch/claim lets the architect claim a review item by role, not assignment", async () => {
    const { db, devon } = seedDb();
    const now = Date.now();
    const { lastInsertRowid: archiId } = db.run(
      "INSERT INTO users (name, email, role, kind, created_at) VALUES (?, ?, ?, ?, ?)",
      "Archi", "archi@thecollective.com", "architect", "agent", now,
    );
    const archi = Number(archiId);
    const { app } = createApp(db, { git: null });
    // feature issue stays assigned to the dev, but sits in review with a PR back-link
    const issue = createIssue(db, { title: "feature under review", assigneeId: devon });
    db.run("UPDATE issues SET status='review', pr_number=77, pr_repo='dylan/thecollective' WHERE id=?", issue.id);

    // the implementing dev cannot claim a review item (review is architect work)
    const asDev = await req(app, "/api/dispatch/claim", { body: { identity: "devon@thecollective.com", issueId: issue.id } });
    expect(asDev.status).toBe(403);

    // the architect claims it without an assignment (role-based review claim)
    const asArchi = await req(app, "/api/dispatch/claim", { body: { identity: "archi@thecollective.com", issueId: issue.id } });
    expect(asArchi.status).toBe(200);
    const row = db.get<{ status: string; claimed_by: string | null }>("SELECT status, claimed_by FROM issues WHERE id = ?", issue.id)!;
    expect(row.status).toBe("review"); // stays in the review lane
    expect(row.claimed_by).toBe("archi@thecollective.com");

    // a second review run on the same item is refused while claimed
    const again = await req(app, "/api/dispatch/claim", { body: { identity: "archi@thecollective.com", issueId: issue.id } });
    expect(again.status).toBe(409);
  });

  it("rework re-entry sweep re-enters review when the PR head changed since the verdict (dev pushed fixes)", async () => {
    const { db, devon } = seedDb();
    const issue = createIssue(db, { title: "rework me", assigneeId: devon });
    db.run(
      "UPDATE issues SET status='in_progress', pr_number=91, pr_repo='dylan/thecollective', reviewed_sha='aaaa1111aaaa', claimed_by='devon@t' WHERE id=?",
      issue.id,
    );
    const fakeGit = { getPr: async () => ({ number: 91, state: "open", merged: false, title: "x", url: "u", head: "b", base: "main", headSha: "bbbb2222bbbb" }) };
    const { app } = createApp(db, { git: fakeGit as any });
    await req(app, "/api/dispatch/pending");
    const row = db.get<{ status: string; claimed_by: string | null }>("SELECT status, claimed_by FROM issues WHERE id=?", issue.id)!;
    expect(row.status).toBe("review");
    expect(row.claimed_by).toBeNull();
  });

  it("rework re-entry sweep keeps the item in_progress when the PR head is unchanged (rework not done)", async () => {
    const { db, devon } = seedDb();
    const issue = createIssue(db, { title: "rework still pending", assigneeId: devon });
    db.run(
      "UPDATE issues SET status='in_progress', pr_number=92, pr_repo='dylan/thecollective', reviewed_sha='cccc3333cccc', claimed_by='devon@t' WHERE id=?",
      issue.id,
    );
    const fakeGit = { getPr: async () => ({ number: 92, state: "open", merged: false, title: "x", url: "u", head: "b", base: "main", headSha: "cccc3333cccc" }) };
    const { app } = createApp(db, { git: fakeGit as any });
    await req(app, "/api/dispatch/pending");
    const row = db.get<{ status: string }>("SELECT status FROM issues WHERE id=?", issue.id)!;
    expect(row.status).toBe("in_progress");
  });

  it("merge sweep deterministically merges an open+approved PR and routes the work to done (deploy lane retired)", async () => {
    const { db, devon } = seedDb();
    db.run("INSERT INTO projects (name, git_repo, deployable, created_at, updated_at) VALUES ('Aircade','thecollective/aircade',1,?,?)", Date.now(), Date.now());
    const proj = db.get<{ id: number }>("SELECT id FROM projects ORDER BY id DESC LIMIT 1")!.id;
    const issue = createIssue(db, { title: "approved work", projectId: proj, assigneeId: devon });
    db.run("UPDATE issues SET status='review', pr_number=88, pr_repo='thecollective/aircade' WHERE id=?", issue.id);
    const fakeGit = {
      getPr: async () => ({ number: 88, state: "open", merged: false, title: "x", url: "u", head: "b", base: "main" }),
      getPrStatus: async () => ({ state: "success", statuses: [], reviewState: "approved", approvedBy: ["archi"] }),
      mergePr: async () => ({ number: 88, state: "closed", merged: true, title: "x", url: "u" }),
    };
    const { app } = createApp(db, { git: fakeGit as any });
    await req(app, "/api/dispatch/pending");
    expect(db.get<{ status: string }>("SELECT status FROM issues WHERE id=?", issue.id)!.status).toBe("done");
  });

  it("merge sweep does NOT merge a review item whose PR has no formal approval yet", async () => {
    const { db, devon } = seedDb();
    const issue = createIssue(db, { title: "awaiting review", assigneeId: devon });
    db.run("UPDATE issues SET status='review', pr_number=89, pr_repo='dylan/thecollective' WHERE id=?", issue.id);
    let merged = false;
    const fakeGit = {
      getPr: async () => ({ number: 89, state: "open", merged: false, title: "x", url: "u", head: "b", base: "main" }),
      getPrStatus: async () => ({ state: "success", statuses: [], reviewState: "none", approvedBy: [] }),
      mergePr: async () => { merged = true; return { number: 89, state: "closed", merged: true }; },
    };
    const { app } = createApp(db, { git: fakeGit as any });
    await req(app, "/api/dispatch/pending");
    expect(merged).toBe(false);
    expect(db.get<{ status: string }>("SELECT status FROM issues WHERE id=?", issue.id)!.status).toBe("review");
  });

  it("merge sweep skips items under a LIVE review claim (never race a reviewer)", async () => {
    const { db, devon } = seedDb();
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES ('Archi','archi@thecollective.com','architect','agent',?)", Date.now());
    const issue = createIssue(db, { title: "under review", assigneeId: devon });
    db.run("UPDATE issues SET status='review', pr_number=90, pr_repo='dylan/thecollective', claimed_by='archi@thecollective.com' WHERE id=?", issue.id);
    let merged = false;
    const fakeGit = {
      getPr: async () => ({ number: 90, state: "open", merged: false, title: "x", url: "u", head: "b", base: "main" }),
      getPrStatus: async () => ({ state: "success", statuses: [], reviewState: "approved", approvedBy: ["archi"] }),
      mergePr: async () => { merged = true; return { number: 90, state: "closed", merged: true }; },
    };
    const { app } = createApp(db, { git: fakeGit as any });
    // archi is ACTIVELY reviewing (live session, fresh heartbeat) — the sweep
    // must skip: a reviewer must never race a merge.
    await req(app, "/api/agent/session", { body: { identity: "archi@thecollective.com" } });
    await req(app, "/api/dispatch/pending");
    expect(merged).toBe(false);
    expect(db.get<{ status: string }>("SELECT status FROM issues WHERE id=?", issue.id)!.status).toBe("review");
  });

  it("session end does NOT advance a rework item (in_progress WITH an open PR) to review", async () => {
    const { db, devon } = seedDb();
    const issue = createIssue(db, { title: "rework", assigneeId: devon });
    db.run("UPDATE issues SET status='in_progress', pr_number=91, pr_repo='dylan/thecollective' WHERE id=?", issue.id);
    const { app } = createApp(db, { git: null });
    const sess = await (await req(app, "/api/agent/session", { body: { identity: "devon@thecollective.com" } })).json();
    await req(app, "/api/agent/session/end", { method: "POST", token: sess.token });
    expect(db.get<{ status: string }>("SELECT status FROM issues WHERE id=?", issue.id)!.status).toBe("in_progress");
  });

  it("/api/agent/issue exposes the open-PR back-link (rework detection)", async () => {
    const { db, devon } = seedDb();
    const issue = createIssue(db, { title: "linked", assigneeId: devon });
    db.run("UPDATE issues SET pr_number=92, pr_repo='dylan/thecollective' WHERE id=?", issue.id);
    const { app } = createApp(db, { git: null });
    const sess = await (await req(app, "/api/agent/session", { body: { identity: "devon@thecollective.com" } })).json();
    const body = await (await req(app, "/api/agent/issue/" + issue.id, { token: sess.token })).json();
    expect(body.prNumber).toBe(92);
  });

  it("/api/agent/issue surfaces the PR's latest formal review (rework feedback)", async () => {
    const { db, devon } = seedDb();
    const issue = createIssue(db, { title: "difficulty", assigneeId: devon });
    db.run("UPDATE issues SET status='in_progress', pr_number=91, pr_repo='thecollective/aircade' WHERE id=?", issue.id);
    const fakeGit = {
      getPrReviews: async () => [
        { id: 2, state: "APPROVED", body: "looks good now", user: "archi", submittedAt: "2026-09-03T12:00:00Z" },
        { id: 1, state: "REQUEST_CHANGES", body: "the difficulty multiplier must flow through the play route before scoring", user: "archi", submittedAt: "2026-09-03T10:00:00Z" },
      ],
    };
    const { app } = createApp(db, { git: fakeGit as any });
    const sess = await (await req(app, "/api/agent/session", { body: { identity: "devon@thecollective.com" } })).json();
    const body = await (await req(app, "/api/agent/issue/" + issue.id, { token: sess.token })).json();
    expect(body.latestReview).not.toBeNull();
    // newest first — the APPROVED after the rework push is what the worker sees
    expect(body.latestReview.state).toBe("APPROVED");
    expect(body.latestReview.user).toBe("archi");
    // no git host → degrades to null (workers keep the description/PR fallback)
    const { app: app2 } = createApp(db, { git: null });
    const body2 = await (await req(app2, "/api/agent/issue/" + issue.id, { token: sess.token })).json();
    expect(body2.latestReview).toBeNull();
  });

  it("a rework re-review is reserved for the architect who requested the changes (issue #485 class)", async () => {
    const { db, devon } = seedDb();
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES (?,?,?,?,?)", "Archi", "archi@thecollective.com", "architect", "agent", Date.now());
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES (?,?,?,?,?)", "Vitruvius", "vitruvius@thecollective.com", "architect", "agent", Date.now());
    const now = Date.now();
    db.run("INSERT INTO projects (name, git_repo, deployable, created_at, updated_at) VALUES ('Aircade','thecollective/aircade',1,?,?)", now, now);
    const proj = db.get<{ id: number }>("SELECT id FROM projects ORDER BY id DESC LIMIT 1")!.id;
    // rework-re-entered item: in review, PR back-link, reviewed_sha = the head
    // archi's REQUEST_CHANGES was recorded against.
    const rework = createIssue(db, { title: "dig dug", projectId: proj, assigneeId: devon });
    db.run("UPDATE issues SET status='review', pr_number=91, pr_repo='thecollective/aircade', reviewed_sha='baseline1234', claimed_by=NULL WHERE id=?", rework.id);
    const fakeGit = {
      getPr: async () => ({ number: 91, state: "open", merged: false, draft: false, title: "dig dug", url: "u", head: "feat/dig-dug", headSha: "newhead99", base: "main" }),
      getPrStatus: async () => ({ state: "success", reviewState: "none" }),
      getPrReviews: async () => [{ id: 1, state: "REQUEST_CHANGES", body: "the difficulty multiplier must flow", user: "archi", submittedAt: "2026-09-03T13:43:59Z", commitId: "baseline1234" }],
    };
    const { app } = createApp(db, { git: fakeGit as any });
    // Dispatch: ONLY the changes-requester (archi) sees the rework item.
    const pending = await (await req(app, "/api/dispatch/pending")).json();
    const p = (email: string) => (pending.pending as any[]).find((x) => x.identity === email);
    expect(p("archi@thecollective.com").work).toBe(1);
    expect(p("archi@thecollective.com").issueId).toBe(rework.id);
    expect(p("vitruvius@thecollective.com").work).toBe(0);
    // Claim: vitruvius is refused (reserved), archi succeeds.
    const refused = await (await req(app, "/api/dispatch/claim", { method: "POST", body: { identity: "vitruvius@thecollective.com", issueId: rework.id } })).json();
    expect(String(refused.error ?? "")).toContain("reserved for archi@thecollective.com");
    const claimed = await (await req(app, "/api/dispatch/claim", { method: "POST", body: { identity: "archi@thecollective.com", issueId: rework.id } })).json();
    expect(claimed.ok).toBe(true);
    expect(db.get<{ claimed_by: string | null }>("SELECT claimed_by FROM issues WHERE id=?", rework.id)!.claimed_by).toBe("archi@thecollective.com");
    // A FRESH review (no verdict baseline) is still claimable by any architect.
    const fresh = createIssue(db, { title: "fresh pr", projectId: proj, assigneeId: devon });
    db.run("UPDATE issues SET status='review', pr_number=92, pr_repo='thecollective/aircade', reviewed_sha=NULL, claimed_by=NULL WHERE id=?", fresh.id);
    const freshOk = await (await req(app, "/api/dispatch/claim", { method: "POST", body: { identity: "vitruvius@thecollective.com", issueId: fresh.id } })).json();
    expect(freshOk.ok).toBe(true);
  });

  it("a phantom rework (in_progress + open PR + no verdict baseline) is returned to review — rework cannot start without a review", async () => {
    const { db, devon } = seedDb();
    // #394-shaped phantom: in_progress with a PR back-link but reviewed_sha NULL
    // (never reviewed) and no live claim.
    const phantom = createIssue(db, { title: "dig dug", assigneeId: devon });
    db.run("UPDATE issues SET status='in_progress', pr_number=91, pr_repo='dylan/aircade' WHERE id=?", phantom.id);
    const fakeGit = {
      getPr: async () => ({ number: 91, state: "open", merged: false, draft: false, title: "dig dug", url: "u", head: "feat/dig-dug", headSha: "abc1234", base: "main" }),
    };
    const { app } = createApp(db, { git: fakeGit as any });
    await req(app, "/api/dispatch/pending");
    expect(db.get<{ status: string }>("SELECT status FROM issues WHERE id=?", phantom.id)!.status).toBe("review");
    // A GENUINE rework (reviewed_sha baseline set by a real verdict) is NOT
    // dragged out of in_progress — the sweep only touches unreviewed phantoms.
    const rework = createIssue(db, { title: "real rework", assigneeId: devon });
    db.run("UPDATE issues SET status='in_progress', pr_number=92, pr_repo='dylan/aircade', reviewed_sha='abc1234' WHERE id=?", rework.id);
    await req(app, "/api/dispatch/pending");
    expect(db.get<{ status: string }>("SELECT status FROM issues WHERE id=?", rework.id)!.status).toBe("in_progress");
  });

  it("reconciliation routes a review item whose PR is already merged (missed routing window)", async () => {
    const { db, devon } = seedDb();
    db.run("INSERT INTO projects (name, git_repo, deployable, created_at, updated_at) VALUES ('The Collective','dylan/thecollective',1,?,?)", Date.now(), Date.now());
    const proj = db.get<{ id: number }>("SELECT id FROM projects ORDER BY id DESC LIMIT 1")!.id;
    const issue = createIssue(db, { title: "merged but never routed", projectId: proj, assigneeId: devon });
    db.run("UPDATE issues SET status='review', pr_number=55, pr_repo='dylan/thecollective' WHERE id=?", issue.id);
    const fakeGit = {
      getPr: async () => ({ number: 55, state: "closed", merged: true, title: "x", url: "u", head: "b", base: "main" }),
    };
    const { app } = createApp(db, { git: fakeGit as any });
    await req(app, "/api/dispatch/pending");
    const row = db.get<{ status: string }>("SELECT status FROM issues WHERE id=?", issue.id)!;
    expect(row.status).toBe("done");
  });

  it("recovery releases a stale REWORK claim but stays in_progress (escalation + PR kept)", async () => {
    const { db, devon } = seedDb();
    const now = Date.now();
    const { lastInsertRowid: juniorId } = db.run(
      "INSERT INTO users (name, email, role, kind, created_at) VALUES (?, ?, ?, ?, ?)",
      "JuniorBot", "juniorbot@thecollective.com", "junior", "agent", now,
    );
    const junior = Number(juniorId);
    const { app } = createApp(db, { git: null });
    // REQUEST_CHANGES rework: in_progress, PR back-link kept, assignee ESCALATED junior -> devon
    const issue = createIssue(db, { title: "flappy rework", assigneeId: devon });
    db.run("UPDATE issues SET status='in_progress', pr_number=19, pr_repo='thecollective/aircade', claimed_by='devon@thecollective.com', claimed_at=? WHERE id=?", now, issue.id);
    // persona dead (no live session): the sweep must NOT undo the rework state
    await req(app, "/api/dispatch/pending");
    const row = db.get<{ status: string; claimed_by: string | null; assignee_id: number | null; pr_number: number | null }>(
      "SELECT status, claimed_by, assignee_id, pr_number FROM issues WHERE id = ?", issue.id)!;
    expect(row.status).toBe("in_progress"); // stays in the lane
    expect(row.claimed_by).toBeNull();       // claim released for re-dispatch
    expect(row.assignee_id).toBe(devon);     // escalation NOT undone (rank sweep must not re-junior)
    expect(row.pr_number).toBe(19);          // same PR
  });

  it("recovery sweep returns a stale claim to todo for reprocessing", async () => {
    const { db, devon } = seedDb();
    const { app } = createApp(db, { git: null });
    const issue = createIssue(db, { title: "Crashed work", assigneeId: devon });
    db.run("UPDATE issues SET spec='written', spec_rank='senior' WHERE id=?", issue.id);
    // claim it, then leave NO live session (simulates a worker crash with no heartbeat)
    await req(app, "/api/dispatch/claim", { body: { identity: "devon@thecollective.com", issueId: issue.id } });
    let row = db.get<{ status: string; claimed_by: string | null }>("SELECT status, claimed_by FROM issues WHERE id = ?", issue.id)!;
    expect(row.status).toBe("in_progress");
    // dispatch poll triggers the sweep: persona not working (no session at all) -> back to todo
    await req(app, "/api/dispatch/pending");
    row = db.get<{ status: string; claimed_by: string | null }>("SELECT status, claimed_by FROM issues WHERE id = ?", issue.id)!;
    expect(row.status).toBe("todo");
    expect(row.claimed_by).toBeNull();
  });

  it("session end does NOT advance a claimed in_progress item (review is entered only by open_pr)", async () => {
    const { db, devon } = seedDb();
    const { app } = createApp(db, { git: null });
    const issue = createIssue(db, { title: "Done-but-no-PR", assigneeId: devon });
    db.run("UPDATE issues SET spec='written', spec_rank='senior' WHERE id=?", issue.id);
    await req(app, "/api/dispatch/claim", { body: { identity: "devon@thecollective.com", issueId: issue.id } });
    const sess = await (await req(app, "/api/agent/session", { body: { identity: "devon@thecollective.com" } })).json();
    await req(app, "/api/agent/session/end", { method: "POST", token: sess.token });
    const row = db.get<{ status: string; claimed_by: string | null }>("SELECT status, claimed_by FROM issues WHERE id = ?", issue.id)!;
    // A session ending is NOT a state transition: no PR was opened, so the item
    // stays in_progress for claim recovery to re-dispatch the same dev — never a
    // PR-less ghost in review (which froze the dispatcher's review hold-off).
    expect(row.status).toBe("in_progress");
    expect(row.claimed_by).toBe("devon@thecollective.com");
  });

  it("dispatch/pending deterministically reassigns a rank-mismatched todo (the manager-assigned-before-spec case)", async () => {
    const { db } = seedDb();
    const now = Date.now();
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES ('JuniorBot','juniorbot@thecollective.com','junior','agent',?)", now);
    const junior = db.get<{ id: number }>("SELECT id FROM users WHERE role='junior'")!.id;
    const devon = db.get<{ id: number }>("SELECT id FROM users WHERE email='devon@thecollective.com'")!.id;
    // #79-style: assigned to devon BEFORE the spec existed; archi then ranked it junior.
    const issue = createIssue(db, { title: "Frogger key handling", assigneeId: devon });
    db.run("UPDATE issues SET spec='## Spec', spec_rank='junior' WHERE id=?", issue.id);
    const { app } = createApp(db, { git: null });
    await req(app, "/api/dispatch/pending");
    const row = db.get<{ assignee_id: number | null }>("SELECT assignee_id FROM issues WHERE id=?", issue.id)!;
    expect(row.assignee_id).toBe(junior);
  });

  it("feature-request form creates a real todo issue on a public project (issue #63)", async () => {
    const { db } = seedDb();
    const now = Date.now();
    db.run("INSERT INTO projects (name, deployable, created_at, updated_at) VALUES ('Aircade',1,?,?)", now, now);
    db.run("INSERT INTO projects (name, deployable, created_at, updated_at) VALUES ('Internal',0,?,?)", now, now);
    const { app } = createApp(db);

    // unknown project -> 422
    const bad = await req(app, "/api/feature-requests", { body: { projectId: 999, description: "A brand new feature worth adding here" } });
    expect(bad.status).toBe(422);

    // non-deployable project -> still accepted (feature intake is not restricted to deployable projects)
    const internal = db.get<{ id: number }>("SELECT id FROM projects WHERE name='Internal'")!.id;
    const notPublic = await req(app, "/api/feature-requests", { body: { projectId: internal, description: "A brand new feature worth adding here" } });
    expect(notPublic.status).toBe(201);

    // description too short -> 422
    const pub = db.get<{ id: number }>("SELECT id FROM projects WHERE name='Aircade'")!.id;
    const short = await req(app, "/api/feature-requests", { body: { projectId: pub, description: "hi" } });
    expect(short.status).toBe(422);

    // honeypot filled -> 422
    const bot = await req(app, "/api/feature-requests", { body: { projectId: pub, description: "A brand new feature worth adding here", company: "spam" } });
    expect(bot.status).toBe(422);

    // valid submission -> creates a todo issue, unassigned, medium priority
    const res = await req(app, "/api/feature-requests", { body: {
      projectId: pub, description: "Add dark mode to the whole app", requesterName: "Ada", requesterEmail: "ada@x.com",
    } });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.id).toBeTruthy();
    const issue = db.get<{ status: string; priority: string; assignee_id: number | null; project_id: number; title: string; description: string }>("SELECT * FROM issues WHERE id = ?", body.id)!;
    expect(issue.status).toBe("todo");
    expect(issue.priority).toBe("medium");
    expect(issue.assignee_id).toBeNull();
    expect(issue.project_id).toBe(pub);
    expect(issue.title).toContain("Feature request");
    expect(issue.description).toContain("Ada <ada@x.com>");
    expect(issue.description).toContain("Add dark mode");

    // throttle: repeated rapid submissions from the same IP are blocked gracefully
    let throttled = 0;
    for (let i = 0; i < 10; i++) {
      const r = await req(app, "/api/feature-requests", { body: { projectId: pub, description: "Another brand new feature worth adding" } });
      if (r.status === 429) throttled++;
    }
    expect(throttled).toBeGreaterThan(0);
  });

  it("emits board-change events on feature request / issue / idea mutations (issue #167)", async () => {
    const { db } = seedDb();
    const now = Date.now();
    db.run("INSERT INTO projects (name, deployable, created_at, updated_at) VALUES ('Aircade',1,?,?)", now, now);
    const { app } = createApp(db);

    const events: any[] = [];
    const unsub = subscribeBoard((e) => events.push(e));

    // feature request -> issue.created
    const pub = db.get<{ id: number }>("SELECT id FROM projects WHERE name='Aircade'");
    const fr = await req(app, "/api/feature-requests", { body: { projectId: pub!.id, description: "Add dark mode to the whole app" } });
    expect(fr.status).toBe(201);

    // plain ticket create + state change -> issue.created + issue.updated
    const created = await req(app, "/api/issues", { body: { title: "New ticket" } });
    const id = (await created.json()).id;
    await req(app, `/api/issues/${id}`, { method: "PATCH", body: { status: "in_progress" } });

    // seeded idea -> idea.seeded
    await req(app, "/api/ideas", { body: { title: "A brand new idea" } });

    unsub();

    expect(events.some((e) => e.reason === "issue.created")).toBe(true);
    expect(events.some((e) => e.reason === "issue.updated")).toBe(true);
    expect(events.some((e) => e.reason === "idea.seeded")).toBe(true);
  });

  it("GET /api/events/board streams board-change events (SSE) (issue #167)", async () => {
    const { db } = seedDb();
    const { app } = createApp(db);
    const res = await app.request("/api/events/board");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
  });

  it("activity feed: global feed + per-project changelog (issue #197)", async () => {
    const { db } = seedDb();
    const { app } = createApp(db);
    // A project + a project-scoped issue; creating both logs activity entries.
    const projRes = await req(app, "/api/projects", { body: { name: "Aircade", deployable: false } });
    const proj = (await projRes.json()) as { id: number; name: string };
    const issueRes = await req(app, "/api/issues", { body: { title: "New ticket", projectId: proj.id } });
    const issue = (await issueRes.json()) as { id: number };
    // A status move logs an issue.moved entry.
    await req(app, `/api/issues/${issue.id}`, { method: "PATCH", body: { status: "in_progress" } });

    // Global feed has the project.created + issue.created + issue.moved entries.
    const globalRes = await req(app, "/api/activity?limit=50");
    expect(globalRes.status).toBe(200);
    const global = (await globalRes.json()) as { action: string; issue_id: number | null; project_id: number | null }[];
    expect(global.some((e) => e.action === "project.created")).toBe(true);
    expect(global.some((e) => e.action === "issue.created" && e.issue_id === issue.id)).toBe(true);
    expect(global.some((e) => e.action === "issue.moved" && e.issue_id === issue.id)).toBe(true);

    // Per-project changelog filters to this project and resolves issue titles.
    const feedRes = await req(app, `/api/projects/${proj.id}/activity`);
    expect(feedRes.status).toBe(200);
    const feed = (await feedRes.json()) as { projectId: number; project: string; entries: { action: string; issue_id: number | null; project_id: number | null; issue_title: string | null }[] };
    expect(feed.project).toBe("Aircade");
    const moved = feed.entries.find((e) => e.action === "issue.moved");
    expect(moved?.issue_id).toBe(issue.id);
    expect(moved?.issue_title).toBe("New ticket");
    // Every entry is scoped to this project only.
    expect(feed.entries.every((e) => e.project_id === proj.id)).toBe(true);

    // Unknown project -> 404.
    const missing = await req(app, "/api/projects/999999/activity");
    expect(missing.status).toBe(404);
  });

  it("GET /api/agents/health returns the roster with status + endpoint utilization (issue #215)", async () => {
    const { db } = seedDb();
    ensureAgentUsers(db);
    const { app } = createApp(db);

    // Empty-roster degradation is covered by the unit test; here we seed a live
    // session for Devon and confirm the endpoint reflects it as busy on its endpoint.
    const sessionRes = await req(app, "/api/agent/session", { body: { identity: "devon@thecollective.com" } });
    expect(sessionRes.status).toBe(200);
    const { token } = (await sessionRes.json()) as { token: string };
    // A fresh tool call stamps last_activity_at -> Devon shows busy, not idle.
    const toolRes = await req(app, "/api/agent/tool", { token, body: { name: "list_issues", args: {} } });
    expect(toolRes.status).toBe(200);

    const res = await req(app, "/api/agents/health");
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      agents: { name: string; role: string; status: string; taskIssueId: number | null }[];
      summary: Record<string, number>;
      endpoints: { key: string; active: number; maxPerEndpoint: number }[];
    };
    const devon = body.agents.find((a) => a.name === "Devon");
    expect(devon).toBeTruthy();
    expect(devon!.status).toBe("busy");
    // The roster is the standard agent set (not zeroed out).
    expect(body.agents.length).toBeGreaterThan(0);
    // Summary counts sum to the roster size.
    const total = Object.values(body.summary).reduce((a, b) => a + b, 0);
    expect(total).toBe(body.agents.length);
    // Endpoint utilization reflects the live session.
    expect(body.endpoints.some((e) => e.active >= 1)).toBe(true);
    expect(body.endpoints.every((e) => e.maxPerEndpoint > 0)).toBe(true);
  });
});

describe("team analytics (issue #223)", () => {
  it("GET /api/analytics returns cycle-time / throughput / workload metrics", async () => {
    const { db } = seedDb();
    const { app } = createApp(db);
    const res = await app.request("/api/analytics?days=30");
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      cycleTime: { count: number; medianMs: number | null; p95Ms: number | null; recent: unknown[] };
      throughput: { windowStart: number; bucketMs: number; series: { bucketStart: number; count: number }[]; total: number };
      workload: { agentId: number; name: string; open: number; completed: number; share: number }[];
      generatedAt: number;
    };
    expect(typeof body.generatedAt).toBe("number");
    expect(body.throughput.bucketMs).toBe(24 * 3600 * 1000);
    expect(Array.isArray(body.throughput.series)).toBe(true);
    expect(body.throughput.series.length).toBeGreaterThan(0);
    expect(Array.isArray(body.cycleTime.recent)).toBe(true);
    expect(Array.isArray(body.workload)).toBe(true);
    // Roster agents are surfaced even with no work (graceful empty state).
    expect(body.workload.length).toBeGreaterThan(0);
    for (const a of body.workload) {
      expect(typeof a.open).toBe("number");
      expect(typeof a.completed).toBe("number");
      expect(a.share).toBeGreaterThanOrEqual(0);
      expect(a.share).toBeLessThanOrEqual(1);
    }
  });
});

describe("cross-project global search (issue #278)", () => {
  it("GET /api/search returns grouped, ranked results across projects", async () => {
    const { db } = seedDb();
    const { app } = createApp(db);
    const now = Date.now();
    db.run("INSERT INTO projects (name, description, status, created_at, updated_at) VALUES (?, ?, 'in_progress', ?, ?)", "Global Search Platform", "Cross-project search", now, now);
    const pid = db.get<{ id: number }>("SELECT id FROM projects WHERE name='Global Search Platform'")!.id;
    db.run("INSERT INTO issues (project_id, title, description, status, created_at, updated_at) VALUES (?, ?, ?, 'todo', ?, ?)", pid, "Add global search", "Search across everything", now, now);
    const iid = db.get<{ id: number }>("SELECT id FROM issues WHERE title='Add global search'")!.id;
    db.run("UPDATE issues SET pr_number = 999, pr_repo = 'thecollective/horse-tinder' WHERE id = ?", iid);
    db.run("INSERT INTO releases (project_id, name, description, status, created_at) VALUES (?, ?, ?, 'draft', ?)", pid, "v1.0 launch", "Ship global search", now);

    const res = await app.request("/api/search?q=global%20search");
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.query).toBe("global search");
    expect(body.results.issue.length).toBe(1);
    expect(body.results.issue[0].title).toBe("Add global search");
    expect(body.results.issue[0].projectName).toBe("Global Search Platform");
    expect(body.results.pr.length).toBe(1);
    expect(body.results.pr[0].prNumber).toBe(999);
    expect(body.results.pr[0].url).toContain("horse-tinder/pulls/999");
    expect(body.results.release.length).toBe(1);
    expect(body.results.release[0].title).toBe("v1.0 launch");
    expect(body.results.project.length).toBe(1);
    expect(body.results.project[0].title).toBe("Global Search Platform");
  });

  it("GET /api/search degrades gracefully on an empty query", async () => {
    const { db } = seedDb();
    const { app } = createApp(db);
    const res = await app.request("/api/search?q=");
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    for (const k of ["issue", "project", "release", "pr"] as const) {
      expect(body.results[k]).toEqual([]);
      expect(body.counts[k]).toBe(0);
    }
  });
});

describe("recurring scheduled issues API (issue #321)", () => {
  it("creates, lists, pauses, resumes, and deletes a recurrence via the routes", async () => {
    const { db } = seedDb();
    const { app } = createApp(db);

    // Empty list initially.
    let res = await req(app, "/api/recurrences");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);

    // Create a weekly recurrence from the feature template.
    res = await req(app, "/api/recurrences", { method: "POST", body: { templateId: "feature", cadence: "weekly" } });
    expect(res.status).toBe(201);
    const rec = (await res.json()) as any;
    expect(rec.template_id).toBe("feature");
    expect(rec.cadence).toBe("weekly");
    expect(rec.enabled).toBe(1);
    const id = rec.id;

    // Listed.
    res = await req(app, "/api/recurrences");
    const list = (await res.json()) as any[];
    expect(list.length).toBe(1);

    // Pause -> enabled 0.
    res = await req(app, `/api/recurrences/${id}/pause`, { method: "POST" });
    expect((await res.json() as any).enabled).toBe(0);

    // Resume -> enabled 1.
    res = await req(app, `/api/recurrences/${id}/resume`, { method: "POST" });
    expect((await res.json() as any).enabled).toBe(1);

    // Delete.
    res = await req(app, `/api/recurrences/${id}`, { method: "DELETE" });
    expect(res.status).toBe(200);
    expect((await res.json() as any).deleted).toBe(true);
    res = await req(app, "/api/recurrences");
    expect(await res.json()).toEqual([]);
  });

  it("rejects an invalid cadence on create", async () => {
    const { db } = seedDb();
    const { app } = createApp(db);
    const res = await req(app, "/api/recurrences", { method: "POST", body: { templateId: "feature", cadence: "yearly" } });
    expect(res.status).toBe(400);
  });
});

describe("saved named board views API (issue #344)", () => {
  it("creates, lists, applies (via GET), renames, and deletes a view", async () => {
    const { db } = seedDb();
    const { app } = createApp(db);

    // Empty list initially.
    let res = await req(app, "/api/views");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);

    // Create a saved view (serialized filter spec).
    const viewSpec = "priority=high&labels=bug&search=urgent";
    res = await req(app, "/api/views", { method: "POST", body: { name: "Urgent bugs", viewSpec } });
    expect(res.status).toBe(201);
    const view = (await res.json()) as any;
    expect(view.name).toBe("Urgent bugs");
    expect(view.view_spec).toBe(viewSpec);
    const id = view.id;

    // Listed.
    res = await req(app, "/api/views");
    const list = (await res.json()) as any[];
    expect(list.length).toBe(1);
    expect(list[0].view_spec).toBe(viewSpec);

    // Rename.
    res = await req(app, `/api/views/${id}`, { method: "PATCH", body: { name: "High priority" } });
    expect((await res.json() as any).name).toBe("High priority");

    // Delete.
    res = await req(app, `/api/views/${id}`, { method: "DELETE" });
    expect(res.status).toBe(200);
    expect((await res.json() as any).deleted).toBe(true);
    res = await req(app, "/api/views");
    expect(await res.json()).toEqual([]);
  });

  it("rejects a duplicate name and an unparseable spec", async () => {
    const { db } = seedDb();
    const { app } = createApp(db);
    await req(app, "/api/views", { method: "POST", body: { name: "Dup", viewSpec: "priority=high" } });
    // Duplicate name -> 409.
    const dup = await req(app, "/api/views", { method: "POST", body: { name: "Dup", viewSpec: "priority=low" } });
    expect(dup.status).toBe(409);
    // Unparseable spec -> 400.
    const bad = await req(app, "/api/views", { method: "POST", body: { name: "Bad", viewSpec: "assigneeId=abc" } });
    expect(bad.status).toBe(400);
  });
});

describe("issue watchers / Following view (issue #389)", () => {
  it("watch, list watchers, following aggregation, and unwatch", async () => {
    const { db } = seedDb();
    const { app } = createApp(db);
    // Seed a second user (the watcher) and a project-scoped issue.
    db.run("INSERT INTO users (name, email, role, kind, created_at) VALUES ('Ada','ada@thecollective.com','manager','human',1)");
    const adaId = db.get<{ id: number }>("SELECT id FROM users WHERE email='ada@thecollective.com'")!.id;
    db.run("INSERT INTO projects (name, status, created_at, updated_at) VALUES ('Alpha','shipped',1,1)");
    const issue = createIssue(db, { title: "Watchable", projectId: 1 });

    // Watch.
    let res = await req(app, `/api/issues/${issue.id}/watch`, { method: "POST", body: { userId: adaId } });
    expect(res.status).toBe(200);
    expect((await res.json() as any).watching).toBe(true);

    // Duplicate watch is a no-op (still watching).
    res = await req(app, `/api/issues/${issue.id}/watch`, { method: "POST", body: { userId: adaId } });
    expect((await res.json() as any).watching).toBe(true);

    // List watchers.
    res = await req(app, `/api/issues/${issue.id}/watchers`);
    expect(await res.json()).toEqual([adaId]);

    // isWatching.
    res = await req(app, `/api/issues/${issue.id}/watching?userId=${adaId}`);
    expect((await res.json() as any).watching).toBe(true);

    // Following aggregation lists the watched issue.
    res = await req(app, `/api/following?userId=${adaId}`);
    expect(res.status).toBe(200);
    const following = (await res.json() as any);
    expect(following.userId).toBe(adaId);
    expect(following.entries).toHaveLength(1);
    expect(following.entries[0].issue.id).toBe(issue.id);

    // Unwatch removes it.
    res = await req(app, `/api/issues/${issue.id}/unwatch`, { method: "POST", body: { userId: adaId } });
    expect((await res.json() as any).watching).toBe(false);
    res = await req(app, `/api/following?userId=${adaId}`);
    expect((await res.json() as any).entries).toHaveLength(0);
  });

  it("requires a valid userId for the Following view", async () => {
    const { db } = seedDb();
    const { app } = createApp(db);
    const res = await req(app, "/api/following");
    expect(res.status).toBe(400);
  });

  it("404s watching an unknown issue", async () => {
    const { db } = seedDb();
    const { app } = createApp(db);
    const res = await req(app, "/api/issues/999999/watch", { method: "POST", body: { userId: 1 } });
    expect(res.status).toBe(404);
  });
});

describe("GET /api/projects/:id/env-config (issue #327)", () => {
  it("404s for an unknown project", async () => {
    const { db } = seedDb();
    const { app } = createApp(db);
    const res = await req(app, "/api/projects/9999/env-config");
    expect(res.status).toBe(404);
  });

  it("returns the no-repo empty state when the project has no git repo", async () => {
    const { db } = seedDb();
    const { app } = createApp(db);
    const p = createProject(db, { name: "Plain", deployable: true, deployPort: 8088, envVars: { PORT: "8088" } });
    const res = await req(app, `/api/projects/${p.id}/env-config`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { configured: Record<string, string>; expected: unknown[]; emptyState: string };
    expect(body.configured).toEqual({ PORT: "8088" });
    expect(body.expected).toEqual([]);
    expect(body.emptyState).toBe("no-repo");
  });

  it("degrades to no-repo when a git repo exists but no git host is configured", async () => {
    const { db } = seedDb();
    const { app } = createApp(db);
    const p = createProject(db, { name: "Booker", deployable: true, gitHost: "forgejo", gitRepo: "thecollective/booker" });
    const res = await req(app, `/api/projects/${p.id}/env-config`);
    const body = (await res.json()) as { emptyState: string };
    expect(res.status).toBe(200);
    expect(body.emptyState).toBe("no-repo");
  });
});

describe("guarded import of issues from CSV/JSON (issue #367)", () => {
  it("imports valid rows and skips invalid rows via POST /api/issues/import", async () => {
    const { db, devon } = seedDb();
    const proj = createProject(db, { name: "The Collective", description: "d", deployable: false });
    const csv = "title,priority,status,assignee,labels,project\nWrite docs,medium,todo,Devon,feature,The Collective\n,high,todo,,,The Collective\nFix bug,low,review,,bug,The Collective\n";
    const { app } = createApp(db);
    const res = await req(app, "/api/issues/import", { body: { format: "csv", content: csv, projectId: proj.id } });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { total: number; created: number; invalid: number; results: { ok: boolean; issueId?: number; error?: string }[] };
    expect(body.total).toBe(3);
    expect(body.created).toBe(2);
    expect(body.invalid).toBe(1);
    expect(body.results[0].ok).toBe(true);
    expect(body.results[0].issueId).toBeGreaterThan(0);
    expect(body.results[1].ok).toBe(false);
    expect(body.results[2].ok).toBe(true);
  });

  it("accepts a JSON snapshot and reports per-row outcomes", async () => {
    const { db, devon } = seedDb();
    const proj = createProject(db, { name: "P", description: "d", deployable: false });
    const json = JSON.stringify([
      { title: "One", priority: "high", status: "todo" },
      { title: "Two", priority: "nope", status: "todo" },
    ]);
    const { app } = createApp(db);
    const res = await req(app, "/api/issues/import", { body: { format: "json", content: json, projectId: proj.id } });
    const body = (await res.json()) as { created: number; invalid: number; results: { ok: boolean; error?: string }[] };
    expect(res.status).toBe(200);
    expect(body.created).toBe(1);
    expect(body.invalid).toBe(1);
    expect(body.results[1].error).toMatch(/invalid priority/);
  });

  it("rejects an empty / invalid file with 400 and creates nothing", async () => {
    const { db } = seedDb();
    const { app } = createApp(db);
    const res = await req(app, "/api/issues/import", { body: { format: "csv", content: "" } });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; created: number };
    expect(body.error).toMatch(/empty|invalid/);
    expect(body.created).toBe(0);
  });
});
