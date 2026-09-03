// Execution-role dispatcher: launches agent-worker containers for identities
// with dispatchable work, one per ENDPOINT (Spec 05 per-endpoint serialization):
// agents on DIFFERENT endpoints (devon on llama-swap, junior on mac-mini qwen)
// run in parallel; agents on the SAME endpoint serialize. The API's connect
// gate is the authoritative per-endpoint arbiter; this launch gate mirrors it
// so we never spawn a worker that will 409 immediately — and the docker-ps
// check covers the launch-to-connect window (a container that is up but whose
// session has not connected yet).
//
// Deploys are NOT dispatched work: the deploy lane is owned end-to-end by the
// deterministic deploy-runner (platform self-deploy, releases, and
// every-merge-ships site deploys). The devops role/worker were removed — this
// dispatcher only launches agent-worker (developer/junior/support/architect).
//
// Polls GET /api/dispatch/pending; needs host docker (socket mount) + the deploy
// checkout (compose project + .env). See spec 06 / docs/specs/01 + docs/specs/05.
import { execFile, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import type { DispatchPendingResponse, DispatchPendingRow } from "@collective/contracts";

const API = process.env.DSH_API ?? "http://api:3000";
const TICK = Number(process.env.DISPATCH_TICK_MS ?? 30 * 1000);
const COMPOSE = process.env.COLLECTIVE_DEPLOY_DIR ?? "/deploy/thecollective";
const REPO_MAP: Record<string, string> = Object.fromEntries(
  (process.env.DISPATCH_REPO_MAP ?? "")
    .split(",")
    .filter(Boolean)
    .map((kv) => kv.split("=")),
);

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Raw JSON of GET /api/dispatch/pending (array = older API shape fallback). */
type PendingPayload = DispatchPendingResponse | DispatchPendingRow[];

async function pending(): Promise<PendingPayload> {
  const res = await fetch(API + "/api/dispatch/pending");
  if (!res.ok) throw new Error("dispatch/pending " + res.status);
  return (await res.json()) as PendingPayload;
}

function docker(args: string[]): Promise<string> {
  return new Promise((resolve) => {
    execFile("docker", args, { encoding: "utf8" }, (err, stdout) => resolve(err ? "" : stdout.trim()));
  });
}

function workerRunning(): Promise<boolean> {
  return docker(["ps", "-q", "--filter", "name=agent-worker-run"]).then(
    (out) => out.split("\n").filter(Boolean).length > 0,
  );
}

/** Names of the running worker containers (agent workers only). */
function runningWorkers(): Promise<string[]> {
  return docker(["ps", "--format", "{{.Names}}", "--filter", "name=agent-worker-run"]).then(
    (out) => out.split("\n").filter(Boolean),
  );
}

/** Env value of a running worker container (endpoint stamp) or null. */
async function envOf(name: string, key: string): Promise<string | null> {
  const out = await docker(["inspect", name, "--format", "{{range .Config.Env}}{{println .}}{{end}}"]);
  const line = out.split("\n").find((l) => l.startsWith(key + "="));
  return line ? line.slice(key.length + 1) : null;
}

/**
 * Endpoints of the running worker containers, read from the DSH_DISPATCH_ENDPOINT
 * env the dispatcher stamps at launch. Unknown/missing (e.g. a container launched
 * before this fix) is skipped: its session HAS connected by now, so the API's
 * per-worker endpointBusy flag already accounts for it.
 */
function endpointsOfRunning(names: string[]): Promise<string[]> {
  return Promise.all(names.map((n) => envOf(n, "DSH_DISPATCH_ENDPOINT"))).then(
    (eps) => eps.filter((e): e is string => e != null),
  );
}

/** Kill a worker container (the 30-min no-tokens watchdog). */
function killWorker(name: string): Promise<boolean> {
  return new Promise((resolve) => {
    execFile("docker", ["kill", name], { encoding: "utf8" }, (err) => resolve(err ? false : true));
  });
}

/**
 * Resolve the token for ONE dispatched identity from the dispatcher's mounted
 * tokens file (FORGEJO_TOKENS_FILE — the dispatcher is trusted infra with no
 * LLM, so it holds the file; workers never do). Returns exactly the identity's
 * OWN token, or "" when absent/unreadable. The dispatcher injects ONLY this
 * single token into the worker as FG_TOKEN — a worker can never read another
 * identity's token (issue #110).
 */
export function identityToken(identity: string, tokensFile: string | undefined = process.env.FORGEJO_TOKENS_FILE): string {
  if (!tokensFile) return "";
  try {
    const tokens = JSON.parse(readFileSync(tokensFile, "utf8")) as Record<string, string>;
    return tokens[identity.split("@")[0]] || "";
  } catch {
    return "";
  }
}

/**
 * Pure dispatch decision (no docker / no network): split dispatchable rows into
 * the review worker (architect with a PR-backed review item) and execution
 * workers. While a PR-backed review item sits in the review lane the dispatcher
 * prefers the review worker so the pipeline (dispatch -> review -> merge)
 * completes instead of being starved by back-to-back execution runs. When the
 * review worker is NOT available (archi busy/at endpoint cap) execution is
 * allowed again — per-endpoint parallelism (Spec 05) means a junior run on the
 * mac-mini endpoint never delays archi's review on llama-swap.
 */
export function selectEligible(
  rows: DispatchPendingRow[],
  reviewBacklog: number,
): { reviewWorkers: DispatchPendingRow[]; execWorkers: DispatchPendingRow[]; eligible: DispatchPendingRow[] } {
  // Skip identities whose resolved endpoint is busy (another live session at
  // the per-endpoint cap) — launching them would 409 immediately. Freshly
  // killed identities (issue #485) are also skipped so the operator's kill is
  // not immediately undone by a respawn mid-task.
  const workers = rows.filter((r) => r.work > 0 && !r.endpointBusy && !r.identityBusy && !r.killed);
  const reviewWorkers = workers.filter((r) => r.role === "architect" && r.issueId != null && r.reviewPr != null);
  const execWorkers = workers.filter((r) => !(r.role === "architect" && r.issueId != null));
  const eligible = reviewBacklog > 0
    ? (reviewWorkers.length > 0 ? reviewWorkers : execWorkers)
    : execWorkers;
  return { reviewWorkers, execWorkers, eligible };
}

/**
 * Round-robin across identities with work: a single identity with a long queue
 * (e.g. devon: 9 items) must not starve everyone else. Prefer an identity other
 * than the one we just launched; falling back to the same one is fine — it
 * means everyone else had no work (or busy endpoints) this cycle.
 */
export function pickRotated(eligible: DispatchPendingRow[], lastIdentity: string): DispatchPendingRow {
  const others = eligible.filter((r) => r.identity !== lastIdentity);
  return (others.length > 0 ? others : eligible)[0];
}

/** Per-endpoint launch gate (Spec 05): a worker may launch only while fewer than
 *  maxPerEndpoint RUNNING containers are on its endpoint (the launch-to-connect
 *  window the API cannot see yet). There is no global cap — capacity is per
 *  endpoint; different endpoints always run in parallel. */
export function endpointCapacity(
  job: DispatchPendingRow,
  runningEndpoints: string[],
  maxPerEndpoint: number,
): { ok: boolean; onEndpoint: number } {
  const onEndpoint = runningEndpoints.filter((e) => e === job.endpoint).length;
  return { ok: onEndpoint < maxPerEndpoint, onEndpoint };
}

console.log("[dispatcher] running | api=" + API + " tick=" + TICK + "ms");

// The main loop runs only when executed directly (bun src/dispatcher.ts), never
// when the pure decision helpers above are imported by tests. argv[1] may be
// relative (bun runs the script with the app dir as cwd), so resolve it.
const isMain = !!process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
let lastIdentity = "";
const RETRY_AFTER_FAILURE_MS = Number(process.env.DISPATCH_RETRY_MS ?? 15 * 1000);
const WORKER_MIN_RUN_MS = Number(process.env.DISPATCH_MIN_RUN_MS ?? 60 * 1000);

function launch(identity: string, repo: string, issueId: number | null, reviewPr: number | null, reworkPr: number | null, endpoint: string | null, reworkPrBranch: string | null): void {
  const args = ["compose", "-f", COMPOSE + "/docker-compose.yml", "--profile", "workers", "run", "--rm"];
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
  args.push("agent-worker", "/app/apps/workers/agent-entrypoint.sh", identity);
  console.log("[dispatcher] launching " + identity + " via agent-worker" + (repo ? " (repo " + repo + ")" : "") + (issueId ? " (issue " + issueId + ")" : "") + (reviewPr ? " (review PR #" + reviewPr + ")" : "") + (reworkPr ? " (rework PR #" + reworkPr + ")" : "") + (endpoint ? " (endpoint " + endpoint + ")" : ""));
  const child = spawn("docker", args, { cwd: COMPOSE, stdio: ["ignore", "inherit", "inherit"], detached: true });
  child.on("error", (e) => console.error("[dispatcher] spawn error: " + e.message));
  child.unref();
}

/** Deterministic claim (no LLM): atomically mark the picked item in_progress. */
async function claim(identity: string, issueId: number | null): Promise<boolean> {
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
    const rows: DispatchPendingRow[] = Array.isArray(res) ? res : res.pending;
    const reviewBacklog: number = Array.isArray(res) ? 0 : res.reviewBacklog ?? 0;
    // 30-min no-tokens watchdog: identities flagged `stalled` have a LIVE session
    // whose session-file mtime (real token flow) went quiet beyond the stall
    // window — the worker's model stream is stuck. Kill the matching container:
    // its session then dies, the claim recovers, and the rotation relaunches.
    // Liveness is NOT the signal (heartbeats stay fresh while the LLM is stuck).
    for (const r of rows) {
      if (!r.stalled && !r.killed) continue;
      const names = await runningWorkers();
      for (const n of names) {
        if ((await envOf(n, "DSH_DISPATCH_IDENTITY")) === r.identity) {
          const ok = await killWorker(n);
          if (r.killed) {
            console.log("[kill] " + (ok ? "terminated" : "FAILED to terminate") + " worker container " + n + " (" + r.identity + ") — operator kill; held off for the kill cooldown");
          } else {
            console.log("[watchdog] " + (ok ? "killed" : "FAILED to kill") + " stalled worker " + n + " (" + r.identity + ") — no tokens for the stall window; the rotation will relaunch");
          }
        }
      }
    }
    const { reviewWorkers, execWorkers, eligible } = selectEligible(rows, reviewBacklog);
    if (reviewBacklog > 0 && reviewWorkers.length === 0 && execWorkers.length > 0) {
      console.log("[dispatcher] " + reviewBacklog + " item(s) in review — review worker not available; execution allowed on other endpoints");
    } else if (reviewBacklog > 0 && reviewWorkers.length === 0) {
      console.log("[dispatcher] " + reviewBacklog + " item(s) in review — no review worker and no execution work; waiting");
    } else if (eligible.length === 0) {
      console.log("[dispatcher] no dispatchable work — waiting");
    }
    if (eligible.length > 0) {
      const job = pickRotated(eligible, lastIdentity);
      lastIdentity = job.identity;
      const running = await runningWorkers();
      const runningEndpoints = await endpointsOfRunning(running);
      const maxPerEndpoint = Array.isArray(res) ? 1 : res.maxPerEndpoint ?? 1;
      const gate = endpointCapacity(job, runningEndpoints, maxPerEndpoint);
      if (!gate.ok) {
        console.log("[dispatcher] not launching " + job.identity + " (" + (job.endpoint ?? "?") + "): " +
          gate.onEndpoint + " worker(s) already on this endpoint (cap " + maxPerEndpoint + ") — waiting");
        waitMs = RETRY_AFTER_FAILURE_MS;
      } else {
        // Claim the picked item BEFORE launching, so the board shows it in_progress
        // (deterministic, no LLM) and the worker is scoped to exactly that issue.
        if (await claim(job.identity, job.issueId)) {
          launch(job.identity, job.repo ?? REPO_MAP[job.identity] ?? "", job.issueId, job.reviewPr, job.reworkPr, job.endpoint, job.reworkPrBranch);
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
