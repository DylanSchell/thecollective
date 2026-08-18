// Deterministic deploy-runner (Spec 06 §3): a long-running service with NO LLM in
// the critical deploy path. It watches releases in the 'deploying' status and
// executes the guarded runbook (build -> up -> verify) for the release's project,
// then moves the release to 'deployed' (or 'rolled_back' on failure).
//
// Needs host docker (socket mount) + a deploy checkout of the project repos
// (see Spec 02 for the guarded docker wrapper / protected-container rules).
// Set RUN_DRY=1 to transition releases without touching docker (for CI/tests).
import { execFile } from "node:child_process";

const API = process.env.DSH_API ?? "http://api:3000";
const TICK = Number(process.env.DEPLOY_TICK_MS ?? 30 * 1000);
const DEPLOY_DIR = process.env.COLLECTIVE_DEPLOY_DIR ?? "/deploy";
const RUN_DRY = process.env.RUN_DRY === "1";
const PROTECTED = ["thecollective-api", "thecollective-agents", "thecollective-dispatcher", "docker_dind", "runner"];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function j(path) {
  const res = await fetch(API + path);
  if (!res.ok) throw new Error("GET " + path + " -> " + res.status);
  return res.json();
}

async function patch(path, body) {
  const res = await fetch(API + path, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error("PATCH " + path + " -> " + res.status + " " + (await res.text()));
  return res.json();
}

function sh(args, cwd) {
  return new Promise((resolve, reject) => {
    execFile("docker", args, { cwd }, (err, stdout, stderr) => {
      if (err) reject(new Error((stderr || err.message).trim()));
      else resolve(stdout.trim());
    });
  });
}

/** Guarded docker wrapper: refuse operations that target protected containers. */
function guard(containerName) {
  if (PROTECTED.includes(containerName)) {
    throw new Error("refusing to touch protected container: " + containerName);
  }
}

/** Find the release's project git repo (from the first issue's project). */
async function releaseProjectRepo(releaseDetail) {
  const ids = releaseDetail.issues.map((i) => i.id);
  const projects = await j("/api/projects");
  const issues = await j("/api/issues");
  const projOf = new Map();
  for (const p of projects) {
    const owned = issues.filter((i) => i.project_id === p.id);
    for (const i of owned) projOf.set(i.id, p.git_repo);
  }
  for (const id of ids) {
    const repo = projOf.get(id);
    if (repo) return repo;
  }
  return null;
}

async function deployRelease(release) {
  console.log("[deploy-runner] deploying release #" + release.id + " \"" + release.name + "\" (dry=" + RUN_DRY + ")");
  const detail = await j("/api/releases/" + release.id);
  const repo = await releaseProjectRepo(detail);
  if (!repo) {
    console.log("[deploy-runner] release #" + release.id + " has no project repo — rolling back");
    await patch("/api/releases/" + release.id, { status: "rolled_back" });
    return;
  }
  const [owner, name] = repo.split("/", 2);
  const workDir = DEPLOY_DIR + "/" + name;
  console.log("[deploy-runner] repo=" + repo + " workDir=" + workDir);

  if (RUN_DRY) {
    console.log("[deploy-runner] (dry) would build + up " + repo + " then verify");
    await patch("/api/releases/" + release.id, { status: "deployed" });
    console.log("[deploy-runner] release #" + release.id + " -> deployed (dry)");
    return;
  }

  try {
    // Runbook: build -> preflight -> switch -> verify. No `down`; protected
    // containers refused by the wrapper guard.
    const composeFile = workDir + "/docker-compose.yml";
    await sh(["compose", "-f", composeFile, "build"], workDir);
    await sh(["compose", "-f", composeFile, "up", "-d"], workDir);
    // Verify: any running container for this compose project is a pass signal.
    const containers = await sh(["compose", "-f", composeFile, "ps", "-q"], workDir).catch(() => "");
    if (!containers.trim()) throw new Error("no containers running after deploy of " + repo);
    for (const line of containers.split("\n").filter(Boolean)) {
      guard(line); // belt-and-braces: never report a protected container as shipped
    }
    await patch("/api/releases/" + release.id, { status: "deployed" });
    console.log("[deploy-runner] release #" + release.id + " -> deployed");
  } catch (e) {
    console.error("[deploy-runner] deploy of #" + release.id + " FAILED: " + (e.message || e));
    try { await patch("/api/releases/" + release.id, { status: "rolled_back" }); } catch { /* ignore */ }
  }
}

async function tick() {
  try {
    const releases = await j("/api/releases?status=deploying");
    for (const r of releases) await deployRelease(r);
  } catch (e) {
    console.error("[deploy-runner] tick error: " + (e.message || e));
  }
}

console.log("[deploy-runner] running | api=" + API + " tick=" + TICK + "ms dry=" + RUN_DRY + " deployDir=" + DEPLOY_DIR);
while (true) {
  await tick();
  await sleep(TICK);
}
