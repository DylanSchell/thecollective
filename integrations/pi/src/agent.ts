import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { connectSession, removeSession, writeSession } from "./session.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const EXTENSION = join(HERE, "extension.ts");
const BASE = process.env.DSH_API ?? "http://localhost:3000";
const identity = process.env.IDENTITY ?? process.argv[2] ?? "bob@thecollective.com";
// Working directory for pi's local coding tools. Point this at a project workspace
// (e.g. a clone of an external project repo) so the agent edits THAT repo, not the
// collective's own source tree. Defaults to the current directory.
const workspaceDir = process.env.WORKSPACE_DIR ?? process.cwd();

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

// Role-dependent tool surface:
//  - coordination-only roles (manager, team-lead) act purely through the Collective's tools
//  - execution roles (developer, architect, marketing, documentation) also keep pi's local
//    coding tools (read/bash/edit/write) so they can write code/sites/docs in the repo
const COORDINATION_ONLY = new Set(["manager", "team-lead"]);
const coordinationOnly = COORDINATION_ONLY.has(session.role);
const BRIDGE_GUIDANCE = coordinationOnly
  ? "\n\nIMPORTANT — You are connected to The Collective as a remote coordination agent through its tools interface. " +
    "Operate ONLY through the Collective tools provided to you (list_issues, update_issue_status, post_message, " +
    "list_projects, list_board, list_ideas, etc.). Do not use local coding or bash tools. " +
    "Read your work, act on it, and report back — all through those tools."
  : "\n\nIMPORTANT — You are connected to The Collective as an agent. Use your local coding tools " +
    "(read/bash/edit/write) to do hands-on work in the repository when needed, and use the Collective tools " +
    "(list_issues, update_issue_status, post_message, list_projects, list_board, etc.) to read your assigned " +
    "work, coordinate with the team, and report back on what you did.";

const systemPrompt = (session.systemPrompt ?? "") + BRIDGE_GUIDANCE;

const workspaceHint = workspaceDir !== process.cwd()
  ? " Your local coding tools operate on the project workspace at " + workspaceDir +
    ". Use them to do the hands-on work: inspect the repo, implement the issue, commit, push, " +
    "and open a pull request with the open_pr Collective tool when the change is ready for review. " +
    "Prefer real work over status messages."
  : "";
const instruction =
  "You are the " + session.role + " of The Collective. " +
  "Run your standard work cycle now. " +
  "Inbox: " + JSON.stringify(inbox) + ". " +
  "Pending work: " + JSON.stringify(work) + ". " +
  "Working in the project workspace, pick the highest-priority pending work item that is assigned to you " +
  "and IMPLEMENT it hands-on (edit files, commit, push, open a PR). If nothing can be implemented, take a " +
  "useful coordination action (post a report, move an issue). Then summarize what you did." +
  workspaceHint;

// NOTE: do not override PI_CODING_AGENT_DIR here. pi's local-model / provider config
// lives in its config dir (default ~/.pi/agent); redirecting it would discard the
// user's model setup and make pi fall back to its default (credit-based) provider.
console.log("--- invoking pi ---");
const piArgs = ["-e", EXTENSION, "--system-prompt", systemPrompt, "-p", instruction, "--no-session"];
// Execution roles get hands-on local tools (read/bash/edit/write). Without
// --approve, pi runs in a cautious "investigate" mode and refuses to edit files
// or run commands — so approve project-local files for the run.
if (!coordinationOnly && process.env.PI_APPROVE !== "0") piArgs.push("--approve");
// coordination roles: disable pi's local read/bash/edit/write so pi must use the
// Collective tools (opt out with PI_BUILTIN_TOOLS=1)
if (coordinationOnly) {
  if (process.env.PI_BUILTIN_TOOLS !== "1") piArgs.push("--no-builtin-tools");
} else if (process.env.PI_BUILTIN_TOOLS === "0") {
  piArgs.push("--no-builtin-tools");
}
if (process.env.PI_PROVIDER) { piArgs.push("--provider", process.env.PI_PROVIDER); }
if (process.env.PI_MODEL) { piArgs.push("--model", process.env.PI_MODEL); }
if (process.env.PI_API_KEY) { piArgs.push("--api-key", process.env.PI_API_KEY); }
if (piArgs.some((x) => x.startsWith("--provider") || x.startsWith("--model"))) {
  console.log("pi provider:", process.env.PI_PROVIDER ?? "(pi default)", "| model:", process.env.PI_MODEL ?? "(pi default)", "| builtin tools:", coordinationOnly ? "off (coordination role)" : "on");
}
const pi = spawn("pi", piArgs, {
  cwd: workspaceDir,
  stdio: "inherit",
  env: {
    ...process.env,
    COLLECTIVE_SESSION: sessionFile,
    // Tell extensions (context-mode in particular) that the project root IS the
    // workspace. Without this they resolve the project from the wrapper's cwd and
    // deny pi's file/bash tools as "outside the project root" — the tools then
    // silently return nothing and pi exits early.
    PI_PROJECT_DIR: workspaceDir,
    CONTEXT_MODE_PROJECT_DIR: workspaceDir,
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