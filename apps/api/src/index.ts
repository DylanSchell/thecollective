import { serve } from "@hono/node-server";
import { createNodeWebSocket } from "@hono/node-ws";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { zValidator } from "@hono/zod-validator";
import { db } from "./db.js";
import * as chat from "@collective/chat";
import * as projects from "@collective/projects";
import { ROLES } from "@collective/auth";
import { CreateChannelInput, CreateMessageInput, CreateIdeaInput, CreateProjectInput } from "@collective/contracts";

const app = new Hono();
app.use("*", cors());
const { injectWebSocket, upgradeWebSocket } = createNodeWebSocket({ app });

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

// ---------- Chat ----------
app.get("/api/channels", (c) => c.json(chat.listChannels(db)));
app.post("/api/channels", zValidator("json", CreateChannelInput), (c) => {
  const { name, kind } = c.req.valid("json");
  return c.json(chat.createChannel(db, name, kind), 201);
});
app.get("/api/channels/:id/messages", (c) => c.json(chat.listMessages(db, Number(c.req.param("id")))));
app.post("/api/messages", zValidator("json", CreateMessageInput), (c) => {
  const { channelId, body, threadRootId } = c.req.valid("json");
  // Milestone 1: a single acting human (Ada). Multi-identity auth comes next.
  return c.json(chat.postMessage(db, { channelId, body, authorId: 1, threadRootId }), 201);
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