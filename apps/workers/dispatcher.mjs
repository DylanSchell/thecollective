// Execution-role dispatcher: launches an agent-worker container for the first
// identity with dispatchable work, one at a time (the API gate serializes runs).
// Polls GET /api/dispatch/pending; needs host docker (socket mount) + the deploy
// checkout (compose project + .env). See spec 06 / docs/specs/01.
import { execFile, spawn } from "node:child_process";

const API = process.env.DSH_API ?? "http://api:3000";
const TICK = Number(process.env.DISPATCH_TICK_MS ?? 5 * 60 * 1000);
const COMPOSE = process.env.COLLECTIVE_DEPLOY_DIR ?? "/deploy/thecollective";
const REPO_MAP = Object.fromEntries(
  (process.env.DISPATCH_REPO_MAP ?? "")
    .split(",")
    .filter(Boolean)
    .map((kv) => kv.split("=")),
);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function pending() {
  const res = await fetch(API + "/api/dispatch/pending");
  if (!res.ok) throw new Error("dispatch/pending " + res.status);
  return res.json();
}

function workerRunning() {
  return new Promise((resolve) => {
    execFile("docker", ["ps", "-q", "--filter", "name=agent-worker-run", "--filter", "name=devops-worker-run"], (err, stdout) => {
      resolve(err ? false : stdout.trim().split("\n").filter(Boolean).length > 0);
    });
  });
}

function launch(identity, repo, role) {
  // Devops work (deploy/release of in-flight work) needs the HOST docker socket,
  // so route devops identities to the devops-worker service; everything else gets
  // the standard agent-worker.
  const service = role === "devops" ? "devops-worker" : "agent-worker";
  const profile = role === "devops" ? "devops" : "workers";
  const args = ["compose", "-f", COMPOSE + "/docker-compose.yml", "--profile", profile, "run", "--rm"];
  if (repo) args.push("-e", "WORKSPACE_REPO=" + repo);
  args.push(service, "/app/apps/workers/agent-entrypoint.sh", identity);
  console.log("[dispatcher] launching " + identity + " via " + service + (repo ? " (repo " + repo + ")" : ""));
  // Stream the worker's stdout/stderr so launch failures (e.g. compose errors) are
  // visible in the dispatcher log instead of being silently swallowed.
  const child = spawn("docker", args, { cwd: COMPOSE, stdio: ["ignore", "inherit", "inherit"], detached: true });
  child.on("error", (e) => console.error("[dispatcher] spawn error: " + e.message));
  child.unref();
}

console.log("[dispatcher] running | api=" + API + " tick=" + TICK + "ms");
while (true) {
  try {
    const res = await pending();
    const rows = res.pending ?? res;
    const reviewBacklog = res.reviewBacklog ?? 0;
    const job = rows.find((r) => r.work > 0);
    if (reviewBacklog > 0) {
      // Leave the slot to the manager + architect so the review pipeline
      // (dispatch -> formal review -> merge) can complete; resume execution
      // work once the review column drains.
      console.log("[dispatcher] " + reviewBacklog + " item(s) in review — holding off execution work");
    } else if (job && !(await workerRunning())) {
      // Prefer the repo of the first dispatchable item (per-project routing);
      // fall back to the static per-identity map.
      launch(job.identity, job.repo ?? REPO_MAP[job.identity] ?? "", job.role);
    } else if (job) {
      console.log("[dispatcher] work for " + job.identity + " but a worker is already running — waiting");
    }
  } catch (e) {
    console.error("[dispatcher] " + (e instanceof Error ? e.message : String(e)));
  }
  await sleep(TICK);
}
