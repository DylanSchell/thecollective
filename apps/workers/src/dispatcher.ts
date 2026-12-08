// Execution-role dispatcher: launches agent-worker k8s Jobs for identities with
// dispatchable work, one per ENDPOINT (Spec 05 per-endpoint serialization):
// agents on DIFFERENT endpoints run in parallel; agents on the SAME endpoint
// serialize. The API's connect gate is the authoritative per-endpoint arbiter;
// this launch gate mirrors it so we never spawn a Job that will 409 immediately,
// and the running-Job count covers the launch-to-connect window.
//
// Deploys are NOT dispatched work: the deploy lane is owned end-to-end by Flux
// (the old deploy-runner was dropped). This dispatcher only launches
// agent-worker Jobs (developer/junior/support/architect/review).
//
// Polls GET /api/dispatch/pending. On k8s it is a controller (a Deployment) that
// creates Jobs in the cluster instead of `docker compose run` — no docker
// socket. Each agent-worker Job is ephemeral (emptyDir workspace, no docker
// socket), references its OWN identity's Forgejo token via a per-identity Secret
// (secretKeyRef), and is deleted by the stall/operator-kill watchdog.
// See docs/K8S_MIGRATION.md (dispatcher -> k8s Job controller).
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { KubeConfig, BatchV1Api } from "@kubernetes/client-node";
import type { DispatchPendingResponse, DispatchPendingRow } from "@collective/contracts";

const API = process.env.DSH_API ?? "http://thecollective:3000";
const TICK = Number(process.env.DISPATCH_TICK_MS ?? 30 * 1000);
const NAMESPACE = process.env.DISPATCH_NAMESPACE ?? "thecollective";
const WORKER_IMAGE = process.env.AGENT_WORKER_IMAGE ?? "forgejo.schell.io/thecollective/thecollective:main";
const WORKER_LABEL = "app.kubernetes.io/component";
const WORKER_LABEL_VALUE = "agent-worker";
const REPO_MAP: Record<string, string> = Object.fromEntries(
  (process.env.DISPATCH_REPO_MAP ?? "")
    .split(",")
    .filter(Boolean)
    .map((kv) => kv.split("=")),
);

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

// ---------- k8s client (in-cluster) ----------
let batch: BatchV1Api | null = null;
function jobs(): BatchV1Api {
  if (!batch) {
    const kc = new KubeConfig();
    kc.loadFromCluster();
    batch = kc.makeApiClient(BatchV1Api);
  }
  return batch;
}

/** Raw JSON of GET /api/dispatch/pending (array = older API shape fallback). */
type PendingPayload = DispatchPendingResponse | DispatchPendingRow[];

async function pending(): Promise<PendingPayload> {
  const res = await fetch(API + "/api/dispatch/pending");
  if (!res.ok) throw new Error("dispatch/pending " + res.status);
  return (await res.json()) as PendingPayload;
}

/** Deterministic, unique Job name for a dispatched item. */
function jobNameFor(identity: string, issueId: number | null, reviewPr: number | null, reworkPr: number | null): string {
  const user = identity.split("@")[0];
  const suffix = issueId ?? reviewPr ?? reworkPr ?? "x";
  return `agent-worker-${user}-${suffix}-${Date.now()}`.slice(0, 63).toLowerCase();
}

/** Identity local-part -> per-identity Secret name (created by ESO from Vault). */
export function tokenSecretName(identity: string): string {
  return "forgejo-token-" + identity.split("@")[0];
}

/** Running (not finished) agent-worker Jobs. Excludes both succeeded and
 *  failed Jobs — a failed Job has no completionTime, so check the Failed
 *  condition too, or a backoffLimit:0 worker that died would count as "running"
 *  and block the endpoint until ttlSecondsAfterFinished cleans it up. */
async function runningWorkerJobs(): Promise<any[]> {
  const res = await jobs().listNamespacedJob({
    namespace: NAMESPACE,
    labelSelector: `${WORKER_LABEL}=${WORKER_LABEL_VALUE}`,
  });
  return (res.items ?? []).filter((j) => {
    if (j.status?.completionTime) return false; // succeeded
    const failed = j.status?.conditions?.find((c: any) => c.type === "Failed");
    if (failed?.status === "True") return false; // failed
    return true; // still running/pending
  });
}

/** Endpoints of the running worker Jobs, read from the endpoint annotation. */
async function runningEndpoints(): Promise<string[]> {
  const jobsList = await runningWorkerJobs();
  return jobsList
    .map((j) => j.metadata?.annotations?.["collective/endpoint"])
    .filter((e): e is string => e != null);
}

/** Delete an agent-worker Job (the stall/operator-kill watchdog). */
async function deleteWorkerJob(name: string): Promise<boolean> {
  try {
    await jobs().deleteNamespacedJob({ name, namespace: NAMESPACE });
    return true;
  } catch {
    return false;
  }
}

/**
 * Build the agent-worker Job spec. Carries the full agent-worker env (the
 * compose agent-worker service block) plus the per-run overrides, and injects
 * FG_TOKEN from the identity's own Secret (never a map, never another identity).
 */
export function workerJobSpec(job: {
  identity: string; repo: string | null; issueId: number | null; reviewPr: number | null;
  reworkPr: number | null; reworkPrBranch: string | null; endpoint: string | null;
}): any {
  const name = jobNameFor(job.identity, job.issueId, job.reviewPr, job.reworkPr);
  const env: any[] = [
    { name: "DSH_API", value: API },
    { name: "WORKSPACE_DIR", value: "/workspace" },
    { name: "PI_PROJECT_DIR", value: "/workspace" },
    { name: "CONTEXT_MODE_PROJECT_DIR", value: "/workspace" },
    { name: "PI_APPROVE", value: "1" },
    { name: "LLAMA_SWAP_URL", value: process.env.LLAMA_SWAP_URL ?? "https://llama-swap.schell.io" },
    { name: "LLM_MODEL", value: process.env.LLM_MODEL ?? "desktop/splash-qwen4-35b" },
    { name: "PI_PROVIDER", value: "llama-swap" },
    { name: "PI_MODEL", value: process.env.PI_MODEL ?? process.env.LLM_MODEL ?? "desktop/splash-qwen4-35b" },
    { name: "PI_STACK_CONFIG", value: "1" },
    { name: "GIT_HOST_KIND", value: "forgejo" },
    { name: "GIT_HOST_BASE_URL", value: process.env.GIT_HOST_BASE_URL ?? "https://forgejo.schell.io" },
    { name: "GIT_HOST_DEFAULT_OWNER", value: "thecollective" },
    { name: "COLLECTIVE_TRACES_DIR", value: "/collective-traces" },
  ];
  // Per-run scoped work (deterministic: the API claimed THE item).
  if (job.repo) env.push({ name: "WORKSPACE_REPO", value: job.repo });
  if (job.issueId) env.push({ name: "ISSUE_ID", value: String(job.issueId) });
  if (job.reviewPr) env.push({ name: "REVIEW_PR", value: String(job.reviewPr) });
  if (job.reworkPr) env.push({ name: "REWORK_PR", value: String(job.reworkPr) });
  if (job.reworkPrBranch) env.push({ name: "REWORK_PR_BRANCH", value: job.reworkPrBranch });
  if (job.endpoint) env.push({ name: "DSH_DISPATCH_ENDPOINT", value: job.endpoint });
  env.push({ name: "DSH_DISPATCH_IDENTITY", value: job.identity });
  // Per-identity git secret (issue #110): inject ONLY this identity's token via
  // its own Secret. A worker can never read another identity's token.
  env.push({
    name: "FG_TOKEN",
    valueFrom: {
      secretKeyRef: { name: tokenSecretName(job.identity), key: "token" },
    },
  });

  // Labels must be k8s-valid (no '@', '/', ':'), so the full identity email and
  // the endpoint URL go in ANNOTATIONS; labels carry sanitized values for
  // filtering/counting.
  const labels: Record<string, string> = {
    [WORKER_LABEL]: WORKER_LABEL_VALUE,
    "app.kubernetes.io/part-of": "thecollective",
    "collective/identity": job.identity.split("@")[0],
  };
  const annotations: Record<string, string> = { "collective/identity": job.identity };
  if (job.endpoint) annotations["collective/endpoint"] = job.endpoint;

  return {
    apiVersion: "batch/v1",
    kind: "Job",
    metadata: { name, namespace: NAMESPACE, labels, annotations },
    spec: {
      backoffLimit: 0,
      ttlSecondsAfterFinished: 300,
      template: {
        metadata: { labels, annotations },
        spec: {
          restartPolicy: "Never",
          containers: [{
            name: "agent-worker",
            image: WORKER_IMAGE,
            imagePullPolicy: "Always",
            command: ["sh", "-c", "/app/apps/workers/agent-entrypoint.sh " + job.identity],
            env,
            volumeMounts: [
              { name: "workspace", mountPath: "/workspace" },
              { name: "traces", mountPath: "/collective-traces" },
            ],
          }],
          volumes: [
            { name: "workspace", emptyDir: {} },
            { name: "traces", emptyDir: {} },
          ],
        },
      },
    },
  };
}

/** Create the agent-worker Job (replaces `docker compose run`). */
async function createWorkerJob(job: {
  identity: string; repo: string | null; issueId: number | null; reviewPr: number | null;
  reworkPr: number | null; reworkPrBranch: string | null; endpoint: string | null;
}): Promise<string> {
  const spec = workerJobSpec(job);
  await jobs().createNamespacedJob({ namespace: NAMESPACE, body: spec });
  console.log("[dispatcher] launched Job " + spec.metadata.name + " for " + job.identity + (job.repo ? " (repo " + job.repo + ")" : "") + (job.issueId ? " (issue " + job.issueId + ")" : "") + (job.reviewPr ? " (review PR #" + job.reviewPr + ")" : "") + (job.reworkPr ? " (rework PR #" + job.reworkPr + ")" : ""));
  return spec.metadata.name;
}

/**
 * Pure dispatch decision (no k8s / no network): split dispatchable rows into
 * the review worker (architect with a PR-backed review item) and execution
 * workers. While a PR-backed review item sits in the review lane the dispatcher
 * prefers the review worker so the pipeline (dispatch -> review -> merge)
 * completes instead of being starved by back-to-back execution runs.
 */
export function selectEligible(
  rows: DispatchPendingRow[],
  reviewBacklog: number,
): { reviewWorkers: DispatchPendingRow[]; execWorkers: DispatchPendingRow[]; eligible: DispatchPendingRow[] } {
  // Skip identities whose resolved endpoint is busy or who are already running
  // / freshly killed — launching them would 409 immediately.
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
 * must not starve everyone else.
 */
export function pickRotated(eligible: DispatchPendingRow[], lastIdentity: string): DispatchPendingRow {
  const others = eligible.filter((r) => r.identity !== lastIdentity);
  return (others.length > 0 ? others : eligible)[0];
}

/** Per-endpoint launch gate (Spec 05): a worker may launch only while fewer than
 *  maxPerEndpoint RUNNING Jobs are on its endpoint. */
export function endpointCapacity(
  job: DispatchPendingRow,
  runningEndpoints: string[],
  maxPerEndpoint: number,
): { ok: boolean; onEndpoint: number } {
  const onEndpoint = runningEndpoints.filter((e) => e === job.endpoint).length;
  return { ok: onEndpoint < maxPerEndpoint, onEndpoint };
}

console.log("[dispatcher] k8s controller | api=" + API + " tick=" + TICK + "ms ns=" + NAMESPACE);

// The main loop runs only when executed directly (bun src/dispatcher.ts).
const isMain = !!process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
let lastIdentity = "";
const RETRY_AFTER_FAILURE_MS = Number(process.env.DISPATCH_RETRY_MS ?? 15 * 1000);
const WORKER_MIN_RUN_MS = Number(process.env.DISPATCH_MIN_RUN_MS ?? 60 * 1000);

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
    // 30-min no-tokens watchdog + operator kill: delete the Job for the stalled
    // or killed identity. Its session then dies, the claim recovers, and the
    // rotation relaunches. Liveness is NOT the signal (heartbeats stay fresh
    // while the LLM is stuck).
    const runningJobs = await runningWorkerJobs();
    for (const r of rows) {
      if (!r.stalled && !r.killed) continue;
      for (const j of runningJobs) {
        if (j.metadata?.annotations?.["collective/identity"] === r.identity) {
          const ok = await deleteWorkerJob(j.metadata.name as string);
          if (r.killed) {
            console.log("[kill] " + (ok ? "deleted" : "FAILED to delete") + " Job " + j.metadata.name + " (" + r.identity + ") — operator kill; held off for the kill cooldown");
          } else {
            console.log("[watchdog] " + (ok ? "deleted" : "FAILED to delete") + " stalled Job " + j.metadata.name + " (" + r.identity + ") — no tokens for the stall window; the rotation will relaunch");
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
      const runEndpoints = await runningEndpoints();
      const maxPerEndpoint = Array.isArray(res) ? 1 : res.maxPerEndpoint ?? 1;
      const gate = endpointCapacity(job, runEndpoints, maxPerEndpoint);
      if (!gate.ok) {
        console.log("[dispatcher] not launching " + job.identity + " (" + (job.endpoint ?? "?") + "): " +
          gate.onEndpoint + " worker(s) already on this endpoint (cap " + maxPerEndpoint + ") — waiting");
        waitMs = RETRY_AFTER_FAILURE_MS;
      } else {
        // Claim the picked item BEFORE launching, so the board shows it in_progress.
        if (await claim(job.identity, job.issueId)) {
          await createWorkerJob({
            identity: job.identity,
            repo: job.repo ?? REPO_MAP[job.identity] ?? null,
            issueId: job.issueId,
            reviewPr: job.reviewPr,
            reworkPr: job.reworkPr,
            reworkPrBranch: job.reworkPrBranch,
            endpoint: job.endpoint,
          });
          // Fire-and-forget. A Job that fails fast (endpoint busy 409, auth
          // error) exits within seconds; check shortly after and if nothing is
          // running, treat it as a failed attempt and retry the next identity.
          await sleep(WORKER_MIN_RUN_MS);
          const running2 = (await runningWorkerJobs()).length;
          if (!running2) {
            console.log("[dispatcher] no worker Job running after " + Math.round(WORKER_MIN_RUN_MS / 1000) + "s — likely failed; retrying next identity in " + Math.round(RETRY_AFTER_FAILURE_MS / 1000) + "s");
            waitMs = RETRY_AFTER_FAILURE_MS;
          } else {
            console.log("[dispatcher] worker Job running — normal cycle, next poll in " + Math.round(TICK / 1000) + "s");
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
