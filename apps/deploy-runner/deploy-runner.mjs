// Deterministic deploy-runner (Spec 06 §3 + deploy-lane bridge): a long-running
// service with NO LLM in the deploy path. It watches TWO queues:
//   1. releases in 'deploying'  (spec 06 release lifecycle)
//   2. issues in the DEPLOY lane (every-merge-ships: merged work on a deployable
//      project is built, run on its port, verified over HTTP, then moved to done)
// and executes the guarded runbook (build -> up -> verify) for each.
//
// Needs host docker (socket mount) + a deploy checkout of the project repos
// (see Spec 02 for the guarded docker wrapper / protected-container rules).
// Set RUN_DRY=1 to transition without touching docker (for CI/tests).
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

/** Resolve issue -> project -> git repo + deployable flag + port. */
async function issueProject(issueId) {
  const projects = await j("/api/projects");
  const issues = await j("/api/issues");
  const issue = issues.find((i) => i.id === issueId);
  if (!issue) return null;
  const project = projects.find((p) => p.id === issue.project_id);
  if (!project) return null;
  return { repo: project.git_repo, deployable: project.deployable === true, port: project.deploy_port ?? null, name: project.name };
}

/**
 * Deploy a single-container site project (aircade, marketing, ...):
 * build image -> recreate container on its port -> verify HTTP -> done.
 * Convention: image `thecollective/<repo>:local`, container `<repo>`, port from
 * the project's deploy_port (e.g. aircade=8084, marketing=8081).
 */
async function deployLaneIssue(issue) {
  const info = await issueProject(issue.id);
  if (!info || !info.deployable) {
    // Not deployable: the issue should never have been parked here — move it done.
    console.log("[deploy-runner] issue #" + issue.id + " project not deployable — moving to done");
    await patch("/api/issues/" + issue.id, { status: "done" });
    return;
  }
  if (!info.repo || !info.port) {
    console.error("[deploy-runner] issue #" + issue.id + " missing repo/port — leaving in deploy (project: " + info.name + ")");
    return;
  }
  const [owner, name] = info.repo.split("/", 2);
  const image = "thecollective/" + name + ":local";
  const workDir = DEPLOY_DIR + "/data/workspace/" + name;
  console.log("[deploy-runner] deploy-lane issue #" + issue.id + " (" + info.name + ") image=" + image + " port=" + info.port + " workDir=" + workDir + " dry=" + RUN_DRY);

  if (RUN_DRY) {
    console.log("[deploy-runner] (dry) would build " + image + " + run on :" + info.port + " + verify");
    await patch("/api/issues/" + issue.id, { status: "done" });
    return;
  }

  try {
    // Build from the project checkout (deploy mount is ro — docker reads it).
    await sh(["build", "-t", image, workDir]);
    // Recreate the container on the project's host port (container name = repo name).
    guard(name);
    await sh(["rm", "-f", name]).catch(() => undefined);
    await sh(["run", "-d", "--name", name, "--restart", "unless-stopped", "-p", info.port + ":80", image]);
    // Verify: HTTP 200 on the host port.
    const code = await fetch("http://127.0.0.1:" + info.port + "/").then((r) => r.status).catch(() => 0);
    if (code !== 200) throw new Error("verify failed: HTTP " + code + " on :" + info.port);
    await patch("/api/issues/" + issue.id, { status: "done" });
    console.log("[deploy-runner] issue #" + issue.id + " -> done (HTTP " + code + ")");
  } catch (e) {
    console.error("[deploy-runner] deploy of issue #" + issue.id + " FAILED: " + (e.message || e));
    // Leave it in deploy so it surfaces; the stuck-work detector can escalate.
  }
}

async function deployRelease(release) {
  console.log("[deploy-runner] deploying release #" + release.id + " \"" + release.name + "\" (dry=" + RUN_DRY + ")");
  const detail = await j("/api/releases/" + release.id);
  const ids = detail.issues.map((i) => i.id);
  const projects = await j("/api/projects");
  const issues = await j("/api/issues");
  const projOf = new Map();
  for (const p of projects) {
    const owned = issues.filter((i) => i.project_id === p.id);
    for (const i of owned) projOf.set(i.id, p.git_repo);
  }
  let repo = null;
  for (const id of ids) { if (projOf.get(id)) { repo = projOf.get(id); break; } }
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
    const composeFile = workDir + "/docker-compose.yml";
    await sh(["compose", "-f", composeFile, "build"], workDir);
    await sh(["compose", "-f", composeFile, "up", "-d"], workDir);
    const containers = await sh(["compose", "-f", composeFile, "ps", "-q"], workDir).catch(() => "");
    if (!containers.trim()) throw new Error("no containers running after deploy of " + repo);
    for (const line of containers.split("\n").filter(Boolean)) {
      guard(line);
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
    // Queue 1: releases in 'deploying'
    const releases = await j("/api/releases?status=deploying");
    for (const r of releases) await deployRelease(r);
    // Queue 2: deploy-lane issues (every-merge-ships bridge)
    const deployIssues = await j("/api/issues?status=deploy");
    for (const i of deployIssues) await deployLaneIssue(i);
  } catch (e) {
    console.error("[deploy-runner] tick error: " + (e.message || e));
  }
}

console.log("[deploy-runner] running | api=" + API + " tick=" + TICK + "ms dry=" + RUN_DRY + " deployDir=" + DEPLOY_DIR);
while (true) {
  await tick();
  await sleep(TICK);
}
