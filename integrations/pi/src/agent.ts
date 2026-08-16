import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { connectSession, removeSession, writeSession } from "./session.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const EXTENSION = join(HERE, "extension.ts");
const BASE = process.env.DSH_API ?? "http://localhost:3000";
const identity = process.env.IDENTITY ?? process.argv[2] ?? "bob@thecollective.com";

async function authed<T>(token: string, path: string): Promise<T> {
  const res = await fetch(BASE + path, { headers: { Authorization: "Bearer " + token } });
  if (!res.ok) throw new Error("request failed " + res.status + " on " + path);
  return res.json() as Promise<T>;
}

const session = await connectSession(BASE, identity);
const inbox = await authed<unknown[]>(session.token, "/api/agent/inbox");
const work = await authed<unknown[]>(session.token, "/api/agent/work");

console.log("== Collective pi agent ==");
console.log("identity:", identity, "| role:", session.role);
console.log("inbox:", inbox.length, "messages | pending work:", work.length, "items");

const sessionFile = writeSession(session);

const instruction =
  "You are the " + session.role + " of The Collective. " +
  "Run your standard work cycle now. " +
  "Inbox: " + JSON.stringify(inbox) + ". " +
  "Pending work: " + JSON.stringify(work) + ". " +
  "Take one useful, permitted action using your Collective tools (e.g. post a message reporting your review, create a project from an idea, or move an issue), then summarize what you did.";

// Point pi's config dir into a temp workspace path so it runs without touching ~/.pi.
const piHome = join(tmpdir(), "collective-pi-agent-" + process.pid);
mkdirSync(piHome, { recursive: true });

console.log("--- invoking pi ---");
const piArgs = ["-e", EXTENSION, "--system-prompt", session.systemPrompt ?? "", "-p", instruction, "--no-session"];
if (process.env.PI_PROVIDER) { piArgs.push("--provider", process.env.PI_PROVIDER); }
if (process.env.PI_MODEL) { piArgs.push("--model", process.env.PI_MODEL); }
if (process.env.PI_API_KEY) { piArgs.push("--api-key", process.env.PI_API_KEY); }
if (piArgs.some((x) => x.startsWith("--provider") || x.startsWith("--model"))) {
  console.log("pi provider:", process.env.PI_PROVIDER ?? "(pi default)", "| model:", process.env.PI_MODEL ?? "(pi default)");
}
const pi = spawn("pi", piArgs, {
  stdio: "inherit",
  env: {
    ...process.env,
    COLLECTIVE_SESSION: sessionFile,
    PI_CODING_AGENT_DIR: piHome,
    PI_CODING_AGENT_SESSION_DIR: join(piHome, "sessions"),
  },
});

pi.on("error", (err) => {
  console.error("failed to start pi:", err.message);
  cleanup();
  process.exit(1);
});
pi.on("close", (code) => {
  cleanup();
  if (code !== 0) console.warn("pi exited with code", code);
  process.exit(code ?? 0);
});

function cleanup() {
  removeSession(sessionFile);
  // end the Collective session
  fetch(BASE + "/api/agent/session/end", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + session.token },
    body: "{}",
  }).catch(() => {});
  console.log("session ended. bye, " + identity + ".");
}