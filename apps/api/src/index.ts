import { verifyBunRuntime } from "./runtime/verify-bun.js";

// Fail fast if we are not running on Bun — BEFORE any other boot logic runs.
// The Collective is built for and depends on Bun; running it under Node.js
// risks undefined behavior, so we refuse to start (no env load, no DB open,
// no server/listener) when the runtime is wrong.
verifyBunRuntime();

// Load the rest of the app lazily so the guard above is truly the first thing
// that runs (ESM static imports are hoisted and would execute side-effectful
// modules like env.ts / db.ts before the guard).
const { db } = await import("./db.js");
const { createApp, BUILD_MARKER } = await import("./app.js");
const { ensureChannel } = await import("@collective/chat");
const { ensureAgentUsers } = await import("./agent-users.js");
const { expireStaleSessions } = await import("@collective/core");
const { seedJuniorConfig } = await import("@collective/config");

// Provision the support channel (idempotent) so humans and agents can report findings.
ensureChannel(db, "support");
// Ensure standard agent identities exist (idempotent; covers agents added post-seed).
ensureAgentUsers(db);
// Seed the junior role row from JUNIOR_LLM_* env (Spec 05) so the Settings UI can
// edit it; an operator-configured row is never overwritten.
seedJuniorConfig(db);

const { app, websocket } = createApp(db);

const port = Number(process.env.PORT || 3000);
Bun.serve({ fetch: app.fetch, port, websocket });
console.log(`The Collective API on http://localhost:${port} [build: ${BUILD_MARKER}]`);

// Housekeeping: expire stale agent sessions (persisted rows) every 15 minutes.
const TTL = Number(process.env.SESSION_TTL_MS || 24 * 3600 * 1000);
setInterval(() => {
  const n = expireStaleSessions(db, TTL);
  if (n > 0) console.log(`expired ${n} stale session(s)`);
}, 15 * 60 * 1000).unref();
