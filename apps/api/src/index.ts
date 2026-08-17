import "./env.js";
import { serve } from "@hono/node-server";
import { db } from "./db.js";
import { createApp } from "./app.js";

const { app, injectWebSocket } = createApp(db);

const port = Number(process.env.PORT || 3000);
const server = serve({ fetch: app.fetch, port });
injectWebSocket(server);
console.log(`The Collective API on http://localhost:${port}`);
