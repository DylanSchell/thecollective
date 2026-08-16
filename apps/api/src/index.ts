import { serve } from "@hono/node-server";
import { createNodeWebSocket } from "@hono/node-ws";
import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import { zValidator } from "@hono/zod-validator";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { db } from "./db.js";
import * as chat from "@collective/chat";
import * as projects from "@collective/projects";
import { ROLES, ROLE_CAPABILITIES } from "@collective/auth";
import { TOOLS, callTool } from "@collective/mcp";
import * as issues from "@collective/issues";
import { gitHostFromEnv } from "@collective/gitproviders";
import { roleSystemPrompt } from "@collective/agentkit";
import type { Role } from "@collective/core";
import { CreateChannelInput, CreateMessageInput, CreateIdeaInput, CreateProjectInput, CreateIssueInput, UpdateIssueInput } from "@collective/contracts";

const app = new Hono();
app.use("*", cors());
const { injectWebSocket, upgradeWebSocket } = createNodeWebSocket({ app });

// ---------- Agent sessions (identity -> role -> tools) ----------
interface Session { userId: number; role: Role; }
const SESSIONS = new Map<string, Session>(); // token -> session

function bearer(c: Context): Session | null {
  const auth = c.req.header("Authorization");
  const token = auth?.replace(/^Bearer\s+/i, "");
  return token ? SESSIONS.get(token) ?? null : null;
}

app.get("/health", (c) => c.json({ ok: true, service: "thecollective" }));
app.get("/api/roles", (c) => c.json(ROLES));

// ---------- Ideas ----------
app.get("/api/ideas", (c) => c.json(projects.listIdeas(db)));
app.post("/api/ideas", zValidator("json", CreateIdeaInput), (c) => {
  const { title, description, submittedBy } = c.req.valid("json");
  return c.json(projects.createIdea(db, { title, description, submittedBy }), 201);
});

// ---------- Projects ----------
app.get("/api/projects", (c) => c.json(projects.listProjects(db)));
app.get("/api/projects/:id", (c) => {
  const p = projects.getProject(db, Number(c.req.param("id")));
  return p ? c.json(p) : c.json({ error: "not found" }, 404);
});
app.post("/api/projects", zValidator("json", CreateProjectInput), (c) => {
  const input = c.req.valid("json");
  return c.json(projects.createProject(db, input), 201);
});

// ---------- File / git store ----------
// Provision a repository on the configured git host (Forgejo/Gitea or GitHub)
// and attach it to a project. This is the git-backed file store for specs/docs.
app.post("/api/projects/:id/git-repo", async (c) => {
  const project = projects.getProject(db, Number(c.req.param("id")));
  if (!project) return c.json({ error: "not found" }, 404);
  const host = gitHostFromEnv();
  if (!host) {
    return c.json({ error: "no git host configured", hint: "set GIT_HOST_KIND, GIT_HOST_TOKEN (and GIT_HOST_BASE_URL for forgejo)" }, 400);
  }
  try {
    const repo = await host.createRepo({ name: project.name.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "project-" + project.id });
    const updated = projects.updateProjectGit(db, project.id, host.kind, repo.fullName);
    return c.json({ project: updated, repo });
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : String(err) }, 502);
  }
});

// ---------- Issues + Board ----------
app.get("/api/issues", (c) => c.json(issues.listIssues(db, {
  projectId: c.req.query("projectId") ? Number(c.req.query("projectId")) : undefined,
  status: c.req.query("status") ?? undefined,
})));
app.get("/api/board", (c) => c.json(issues.listBoard(db, c.req.query("projectId") ? Number(c.req.query("projectId")) : undefined)));
app.get("/api/issues/:id", (c) => {
  const i = issues.getIssue(db, Number(c.req.param("id")));
  return i ? c.json(i) : c.json({ error: "not found" }, 404);
});
app.post("/api/issues", zValidator("json", CreateIssueInput), (c) => c.json(issues.createIssue(db, c.req.valid("json")), 201));
app.patch("/api/issues/:id", zValidator("json", UpdateIssueInput), (c) => {
  const { status, assigneeId } = c.req.valid("json");
  const id = Number(c.req.param("id"));
  let out;
  if (status) out = issues.updateIssueStatus(db, id, status);
  else if (assigneeId != null) out = issues.assignIssue(db, id, assigneeId);
  return out ? c.json(out) : c.json({ error: "not found" }, 404);
});

// ---------- Chat ----------
app.get("/api/channels", (c) => c.json(chat.listChannels(db)));
app.post("/api/channels", zValidator("json", CreateChannelInput), (c) => {
  const { name, kind } = c.req.valid("json");
  return c.json(chat.createChannel(db, name, kind), 201);
});
app.get("/api/channels/:id/messages", (c) => c.json(chat.listMessages(db, Number(c.req.param("id")))));
app.post("/api/messages", zValidator("json", CreateMessageInput), (c) => {
  const { channelId, body, threadRootId } = c.req.valid("json");
  return c.json(chat.postMessage(db, { channelId, body, authorId: 1, threadRootId }), 201);
});

// ---------- Agent interface: identity sessions + tools ----------
app.post("/api/agent/session", zValidator("json", z.object({ identity: z.string().min(1) })), (c) => {
  const { identity } = c.req.valid("json");
  const user = db.get<{ id: number; name: string; email: string | null; role: string; kind: string }>(
    "SELECT * FROM users WHERE email = ? OR name = ?", identity, identity,
  );
  if (!user) return c.json({ error: "unknown identity: " + identity }, 404);
  const role = user.role as Role;
  const token = randomUUID();
  SESSIONS.set(token, { userId: user.id, role });
  return c.json({
    token,
    identity,
    userId: user.id,
    name: user.name,
    role,
    kind: user.kind,
    systemPrompt: roleSystemPrompt(role),
    capabilities: ROLE_CAPABILITIES[role],
    tools: TOOLS.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })),
  });
});

app.get("/api/agent/inbox", (c) => {
  const s = bearer(c);
  if (!s) return c.json({ error: "unauthorized" }, 401);
  const msgs = db.query<{ id: number; channel_id: number; channel: string; author: string; body: string; created_at: number }>(
    "SELECT m.id, m.channel_id, ch.name AS channel, u.name AS author, m.body, m.created_at FROM messages m JOIN channels ch ON ch.id = m.channel_id JOIN users u ON u.id = m.author_id ORDER BY m.created_at DESC LIMIT 20",
  );
  return c.json(msgs);
});

app.get("/api/agent/work", (c) => {
  const s = bearer(c);
  if (!s) return c.json({ error: "unauthorized" }, 401);
  return c.json(projects.getPendingWork(db, s.role));
});

app.post("/api/agent/tool", zValidator("json", z.object({ name: z.string().min(1), args: z.record(z.any()).optional() })), async (c) => {
  const s = bearer(c);
  if (!s) return c.json({ error: "unauthorized" }, 401);
  const { name, args } = c.req.valid("json");
  const result = await callTool(name, args ?? {}, { db, actorId: s.userId, actorRole: s.role });
  return c.json({ name, result });
});

app.post("/api/agent/session/end", (c) => {
  const auth = c.req.header("Authorization");
  const token = auth?.replace(/^Bearer\s+/i, "");
  if (token) SESSIONS.delete(token);
  return c.json({ ok: true });
});

// ---------- Realtime chat ----------
app.get("/ws/chat", upgradeWebSocket(() => {
  let unsub: (() => void) | undefined;
  return {
    onOpen(_e, ws) {
      unsub = chat.subscribeChat((ev) => {
        ws.send(JSON.stringify(ev));
      });
      ws.send(JSON.stringify({ type: "hello", service: "thecollective" }));
    },
    onClose() { unsub?.(); },
    onError(_e, ws) { ws.close(); },
  };
}));

const port = Number(process.env.PORT || 3000);
const server = serve({ fetch: app.fetch, port });
injectWebSocket(server);
console.log(`The Collective API on http://localhost:${port}`);