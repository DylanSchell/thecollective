// Execution-role dispatcher: launches agent-worker containers for identities
// with dispatchable work, one per ENDPOINT (Spec 05 per-endpoint serialization):
// agents on DIFFERENT endpoints (devon on llama-swap, junior on mac-mini qwen)
// run in parallel; agents on the SAME endpoint serialize. The API's connect
// gate is the authoritative per-endpoint arbiter; this launch gate mirrors it
// so we never spawn a worker that will 409 immediately — and the docker-ps
// check covers the launch-to-connect window (a container that is up but whose
// session has not connected yet).
// Polls GET /api/dispatch/pending; needs host docker (socket mount) + the deploy
// checkout (compose project + .env). See spec 06 / docs/specs/01 + docs/specs/05.
import { execFile, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

// Only run the dispatch loop when executed directly (not when imported by a
// test, which needs identityToken without entering the infinite loop).
const isMain = process.argv[1] != null && import.meta.url === pathToFileURL(process.argv[1]).href;

const API = process.env.DSH_API ?? "http://api:3000";
const TICK = Number(process.env.DISPATCH_TICK_MS ?? 30 * 1000);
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

/**
 * Resolve the token for ONE dispatched identity from the dispatcher's mounted
 * tokens file (FORGEJO_TOKENS_FILE — the dispatcher is trusted infra with no
 * LLM, so it holds the file; workers never do). Returns exactly the identity's
 * OWN token, or "" when absent/unreadable. The dispatcher injects ONLY this
 * single token into the worker as FG_TOKEN — a worker can never read another
 * identity's token (issue #110).
 */
export function identityToken(identity, tokensFile = process.env.FORGEJO_TOKENS_FILE) {
  if (!tokensFile) return "";
  try {
    const tokens = JSON.parse(readFileSync(tokensFile, "utf8"));
    return tokens[String(identity).split("@")[0]] || "";
  } catch {
    return "";
  }
}

function workerRunning() {
  return new Promise((resolve) => {
    execFile("docker", ["ps", "-q", "--filter", "name=agent-worker-run", "--filter", "name=devops-worker-run"], (err, stdout) => {
      resolve(err ? false : stdout.trim().split("\n").filter(Boolean).length > 0);
    });
  });
}

/** Names of the running worker containers (agent + devops). */
function runningWorkers() {
  return new Promise((resolve) => {
    execFile("docker", ["ps", "--format", "{{.Names}}", "--filter", "name=agent-worker-run", "--filter", "name=devops-worker-run"], (err, stdout) => {
      resolve(err ? [] : stdout.trim().split("\n").filter(Boolean));
    });
  });
}

/**
 * Endpoints of the running worker containers, read from the DSH_DISPATCH_ENDPOINT
 * env the dispatcher stamps at launch. Unknown/missing (e.g. a container launched
 * before this fix) is skipped: its session HAS connected by now, so the API's
 * per-worker endpointBusy flag already accounts for it.
 */
function endpointsOfRunning(names) {
  return Promise.all(names.map((n) => new Promise((resolve) => {
    execFile("docker", ["inspect", n, "--format", "{{range .Config.Env}}{{println .}}{{end}}"], (err, stdout) => {
      if (err) return resolve(null);
      const line = stdout.split("\n").find((l) => l.startsWith("DSH_DISPATCH_ENDPOINT="));
      resolve(line ? line.slice("DSH_DISPATCH_ENDPOINT=".length) : null);
    });
  }))).then((eps) => eps.filter(Boolean));
}

/**
 * Identity of a running worker container (the DSH_DISPATCH_IDENTITY stamp).
 * Null when unreadable or pre-stamp — those are never matched by the watchdog.
 */
function identityOfRunning(name) {
  return new Promise((resolve) => {
    execFile("docker", ["inspect", name, "--format", "{{range .Config.Env}}{{println .}}{{end}}"], (err, stdout) => {
      if (err) return resolve(null);
      const line = stdout.split("\n").find((l) => l.startsWith("DSH_DISPATCH_IDENTITY="));
      resolve(line ? line.slice("DSH_DISPATCH_IDENTITY=".length) : null);
    });
  });
}

/** Kill a worker container (the 30-min no-tokens watchdog). */
function killWorker(name) {
  return new Promise((resolve) => {
    execFile("docker", ["kill", name], (err) => resolve(err ? false : true));
  });
}

if (isMain) {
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

function launch(identity, repo, role, issueId, reviewPr, reworkPr, endpoint, reworkPrBranch) {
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
  // Rework task: the worker checks out the PR's EXISTING feature branch so it
  // pushes fixes there (never a fresh branch / new PR).
  if (reworkPr) args.push("-e", "REWORK_PR=" + reworkPr);
  // The PR's real head branch (resolved by the API from the git host): the
  // rework prompt uses it verbatim — removes the pull-ref ambiguity that let a
  // rework worker push to refs/pull/<n>/head and auto-create phantom PRs.
  if (reworkPrBranch) args.push("-e", "REWORK_PR_BRANCH=" + reworkPrBranch);
  // Endpoint stamp: lets the per-endpoint launch gate read a running worker's
  // endpoint via docker inspect (startup window before its session connects).
  if (endpoint) args.push("-e", "DSH_DISPATCH_ENDPOINT=" + endpoint);
  // Per-identity git secret (issue #110): inject ONLY this identity's token as
  // FG_TOKEN. The all-identities tokens file is not mounted into the worker, so
  // the worker's sole credential is its own identity's token — impersonation is
  // structurally impossible.
  const token = identityToken(identity);
  if (token) args.push("-e", "FG_TOKEN=" + token);
  // Identity stamp: lets the 30-min no-tokens watchdog (stalled flag in the
  // pending payload) find + kill the exact container for a stalled worker.
  args.push("-e", "DSH_DISPATCH_IDENTITY=" + identity);
  args.push(service, "/app/apps/workers/agent-entrypoint.sh", identity);
  console.log("[dispatcher] launching " + identity + " via " + service + (repo ? " (repo " + repo + ")" : "") + (issueId ? " (issue " + issueId + ")" : "") + (reviewPr ? " (review PR #" + reviewPr + ")" : "") + (reworkPr ? " (rework PR #" + reworkPr + ")" : "") + (endpoint ? " (endpoint " + endpoint + ")" : ""));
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
    // 30-min no-tokens watchdog: identities flagged `stalled` have a LIVE session
    // whose session-file mtime (real token flow) went quiet beyond the stall
    // window — the worker's model stream is stuck. Kill the matching container:
    // its session then dies, the claim recovers, and the rotation relaunches.
    // Liveness is NOT the signal (heartbeats stay fresh while the LLM is stuck).
    for (const r of rows) {
      if (!r.stalled) continue;
      const names = await runningWorkers();
      for (const n of names) {
        if ((await identityOfRunning(n)) === r.identity) {
          const ok = await killWorker(n);
          console.log("[watchdog] " + (ok ? "killed" : "FAILED to kill") + " stalled worker " + n + " (" + r.identity + ") — no tokens for the stall window; the rotation will relaunch");
        }
      }
    }
    // Skip identities whose resolved endpoint is busy (another live session at
    // the per-endpoint cap) — launching them would 409 immediately.
    const workers = rows.filter((r) => r.work > 0 && !r.endpointBusy && !r.identityBusy);
    // Review-lane dispatch: reviews are now dispatched work (archi's review
    // worker gets the repo checked out). While anything sits in review, the
    // dispatcher runs ONLY the review worker so the pipeline (review -> merge)
    // completes; other execution resumes once the review column drains.
    const reviewWorkers = workers.filter((r) => r.role === "architect" && r.issueId != null && r.reviewPr != null);
    const execWorkers = workers.filter((r) => !(r.role === "architect" && r.issueId != null));
    // Review backlog: while a PR-backed review item sits in the review column the
    // dispatcher prefers the review worker so the pipeline (dispatch -> review ->
    // merge) completes instead of being starved by back-to-back devon runs. When
    // the review worker is NOT available (archi busy/at endpoint cap) execution is
    // allowed again — per-endpoint parallelism (Spec 05) means a junior run on the
    // mac-mini endpoint never delays archi's review on llama-swap; the launch gate
    // below still keeps same-endpoint work off the busy review slot.
    const eligible = reviewBacklog > 0
      ? (reviewWorkers.length > 0 ? reviewWorkers : execWorkers)
      : execWorkers;
    if (reviewBacklog > 0 && reviewWorkers.length === 0 && execWorkers.length > 0) {
      console.log("[dispatcher] " + reviewBacklog + " item(s) in review — review worker not available; execution allowed on other endpoints");
    } else if (reviewBacklog > 0 && reviewWorkers.length === 0) {
      console.log("[dispatcher] " + reviewBacklog + " item(s) in review — no review worker and no execution work; waiting");
    } else if (eligible.length === 0) {
      console.log("[dispatcher] no dispatchable work — waiting");
    }
    if (eligible.length > 0) {
      // Rotate: prefer an identity other than the one we just launched. If we
      // come back around to the same identity, that's fine — it means everyone
      // else had no work (or busy endpoints) this cycle.
      const others = eligible.filter((r) => r.identity !== lastIdentity);
      const job = (others.length > 0 ? others : eligible)[0];
      lastIdentity = job.identity;
      // Per-endpoint launch gate (Spec 05): mirror the API's connect gate. A
      // worker may launch only while fewer than maxPerEndpoint RUNNING containers
      // are on its endpoint (the launch-to-connect window the API cannot see
      // yet). There is no global cap — capacity is per endpoint; different
      // endpoints always run in parallel.
      const running = await runningWorkers();
      const runningEndpoints = await endpointsOfRunning(running);
      const maxPerEndpoint = Number(res.maxPerEndpoint ?? 2);
      const onEndpoint = runningEndpoints.filter((e) => e === job.endpoint).length;
      if (onEndpoint >= maxPerEndpoint) {
        console.log("[dispatcher] not launching " + job.identity + " (" + (job.endpoint ?? "?") + "): " +
          onEndpoint + " worker(s) already on this endpoint (cap " + maxPerEndpoint + ") — waiting");
        waitMs = RETRY_AFTER_FAILURE_MS;
      } else {
        // Claim the picked item BEFORE launching, so the board shows it in_progress
        // (deterministic, no LLM) and the worker is scoped to exactly that issue.
        if (await claim(job.identity, job.issueId)) {
          launch(job.identity, job.repo ?? REPO_MAP[job.identity] ?? "", job.role, job.issueId, job.reviewPr ?? null, job.reworkPr ?? null, job.endpoint, job.reworkPrBranch ?? null);
          // Fire-and-forget launch. A worker that fails fast (endpoint busy 409,
          // auth error) exits within seconds; check shortly after and if nothing
          // is running, treat it as a failed attempt and retry the next identity
          // soon instead of sleeping a full tick. Long-running workers are left
          // alone — the next poll picks up after they finish.
          await sleep(WORKER_MIN_RUN_MS);
          const running2 = await workerRunning();
          if (!running2) {
            console.log("[dispatcher] " + job.identity + " worker not running after " + Math.round(WORKER_MIN_RUN_MS / 1000) + "s — likely failed; retrying next identity in " + Math.round(RETRY_AFTER_FAILURE_MS / 1000) + "s");
            waitMs = RETRY_AFTER_FAILURE_MS;
          } else {
            console.log("[dispatcher] " + job.identity + " worker is running — normal cycle, next poll in " + Math.round(TICK / 1000) + "s");
          }
        } else {
          waitMs = RETRY_AFTER_FAILURE_MS;
        }
      }
    }
  } catch (e) {
    console.error("[dispatcher] " + (e instanceof Error ? e.message : String(e)));
    waitMs = RETRY_AFTER_FAILURE_MS; // transient API error: retry soon, not a full tick
  }
  await sleep(waitMs);
}
}

