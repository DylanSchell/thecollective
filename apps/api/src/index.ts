import "./env.js";
import { serve } from "@hono/node-server";
import { db } from "./db.js";
import { createApp } from "./app.js";
import { ensureChannel } from "@collective/chat";
import { ensureAgentUsers } from "./agent-users.js";
import { expireStaleSessions } from "@collective/core";
import { seedJuniorConfig } from "@collective/config";

// Provision the support channel (idempotent) so humans and agents can report findings.
ensureChannel(db, "support");
// Ensure standard agent identities exist (idempotent; covers agents added post-seed).
ensureAgentUsers(db);
// Seed the junior role row from JUNIOR_LLM_* env (Spec 05) so the Settings UI can
// edit it; an operator-configured row is never overwritten.
seedJuniorConfig(db);

const { app, injectWebSocket } = createApp(db);

const port = Number(process.env.PORT || 3000);
const server = serve({ fetch: app.fetch, port });
injectWebSocket(server);
console.log(`The Collective API on http://localhost:${port} [build: self-deploy-v2]`);

// Housekeeping: expire stale agent sessions (persisted rows) every 15 minutes.
const TTL = Number(process.env.SESSION_TTL_MS || 24 * 3600 * 1000);
setInterval(() => {
  const n = expireStaleSessions(db, TTL);
  if (n > 0) console.log(`expired ${n} stale session(s)`);
}, 15 * 60 * 1000).unref();
