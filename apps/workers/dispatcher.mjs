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

console.log("[dispatcher] running | api=" + API + " tick=" + TICK + "ms");
// Round-robin across identities with work: a single identity with a long queue
// (e.g. devon: 9 items) must not starve everyone else (devopsbot deploys,
// support triage). We rotate through ALL identities with work — even ones whose
// last attempt failed — so every role eventually gets a turn.
//
// Failure handling: a worker that dies quickly (endpoint busy 409, launch error)
// is a "failed attempt". We do NOT burn a full tick on it: after a failed
// attempt we retry the next identity with a short backoff instead of sleeping
// TICK. This is what makes the rotation truly reach every role even when some
// attempts fail — the old code slept TICK after every launch decision, so five
// consecutive failures took 25 minutes to cycle.
let lastIdentity = "";
const RETRY_AFTER_FAILURE_MS = Number(process.env.DISPATCH_RETRY_MS ?? 15 * 1000);
const WORKER_MIN_RUN_MS = Number(process.env.DISPATCH_MIN_RUN_MS ?? 60 * 1000);

function launch(identity, repo, role, issueId, reviewPr) {
  // Devops work (deploy/release of in-flight work) needs the HOST docker socket,
  // so route devops identities to the devops-worker service; everything else gets
  // the standard agent-worker. Fire-and-forget: the worker runs detached; quick
  // failures are detected by polling workerRunning() shortly after launch.
  const service = role === "devops" ? "devops-worker" : "agent-worker";
  const profile = role === "devops" ? "devops" : "workers";
  const args = ["compose", "-f", COMPOSE + "/docker-compose.yml", "--profile", profile, "run", "--rm"];
  if (repo) args.push("-e", "WORKSPACE_REPO=" + repo);
  // Scoped work (deterministic): the API claimed THE item; the worker implements
  // exactly that issue instead of picking its own (no LLM judgment in the pick).
  if (issueId) args.push("-e", "ISSUE_ID=" + issueId);
  // Review task: the worker checks out the PR head (entrypoint) and the bridge
  // runs the review contract — the only outcome is a formal review comment.
  if (reviewPr) args.push("-e", "REVIEW_PR=" + reviewPr);
  args.push(service, "/app/apps/workers/agent-entrypoint.sh", identity);
  console.log("[dispatcher] launching " + identity + " via " + service + (repo ? " (repo " + repo + ")" : "") + (issueId ? " (issue " + issueId + ")" : "") + (reviewPr ? " (review PR #" + reviewPr + ")" : ""));
  const child = spawn("docker", args, { cwd: COMPOSE, stdio: ["ignore", "inherit", "inherit"], detached: true });
  child.on("error", (e) => console.error("[dispatcher] spawn error: " + e.message));
  child.unref();
}

/** Deterministic claim (no LLM): atomically mark the picked item in_progress. */
async function claim(identity, issueId) {
  if (!issueId) return true;
  const res = await fetch(API + "/api/dispatch/claim", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ identity, issueId }),
  });
  if (!res.ok) {
    const body = await res.text();
    console.error("[dispatcher] claim failed for " + identity + " issue " + issueId + ": " + res.status + " " + body.slice(0, 200));
    return false;
  }
  return true;
}

while (true) {
  let waitMs = TICK;
  try {
    const res = await pending();
    const rows = res.pending ?? res;
    const reviewBacklog = res.reviewBacklog ?? 0;
    // Skip identities whose resolved endpoint is busy (another live session at
    // the per-endpoint cap) — launching them would 409 immediately.
    const workers = rows.filter((r) => r.work > 0 && !r.endpointBusy && !r.identityBusy);
    // Review-lane dispatch: reviews are now dispatched work (archi's review
    // worker gets the repo checked out). While anything sits in review, the
    // dispatcher runs ONLY the review worker so the pipeline (review -> merge)
    // completes; other execution resumes once the review column drains.
    const reviewWorkers = workers.filter((r) => r.role === "architect" && r.issueId != null && r.reviewPr != null);
    const execWorkers = workers.filter((r) => !(r.role === "architect" && r.issueId != null));
    const eligible = reviewBacklog > 0 ? (reviewWorkers.length > 0 ? reviewWorkers : []) : execWorkers;
    if (reviewBacklog > 0 && reviewWorkers.length === 0) {
      console.log("[dispatcher] " + reviewBacklog + " item(s) in review — review worker not available (busy?); holding off execution work");
    } else if (eligible.length > 0 && !(await workerRunning())) {
      // Rotate: prefer an identity other than the one we just launched. If we
      // come back around to the same identity, that's fine — it means everyone
      // else had no work (or busy endpoints) this cycle.
      const others = eligible.filter((r) => r.identity !== lastIdentity);
      const job = (others.length > 0 ? others : eligible)[0];
      lastIdentity = job.identity;
      // Claim the picked item BEFORE launching, so the board shows it in_progress
      // (deterministic, no LLM) and the worker is scoped to exactly that issue.
      if (await claim(job.identity, job.issueId)) {
        launch(job.identity, job.repo ?? REPO_MAP[job.identity] ?? "", job.role, job.issueId, job.reviewPr ?? null);
        // Fire-and-forget launch. A worker that fails fast (endpoint busy 409,
        // auth error) exits within seconds; check shortly after and if nothing
        // is running, treat it as a failed attempt and retry the next identity
        // soon instead of sleeping a full tick. Long-running workers are left
        // alone — the next poll picks up after they finish.
        await sleep(WORKER_MIN_RUN_MS);
        const running = await workerRunning();
        if (!running) {
          console.log("[dispatcher] " + job.identity + " worker not running after " + Math.round(WORKER_MIN_RUN_MS / 1000) + "s — likely failed; retrying next identity in " + Math.round(RETRY_AFTER_FAILURE_MS / 1000) + "s");
          waitMs = RETRY_AFTER_FAILURE_MS;
        } else {
          console.log("[dispatcher] " + job.identity + " worker is running — normal cycle, next poll in " + Math.round(TICK / 1000) + "s");
        }
      } else {
        waitMs = RETRY_AFTER_FAILURE_MS;
      }
    } else if (workers.length > 0) {
      console.log("[dispatcher] work available but a worker is already running — waiting");
    }
  } catch (e) {
    console.error("[dispatcher] " + (e instanceof Error ? e.message : String(e)));
    waitMs = RETRY_AFTER_FAILURE_MS; // transient API error: retry soon, not a full tick
  }
  await sleep(waitMs);
}
