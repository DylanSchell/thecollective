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
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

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

/** Run a git command on the host (the deploy mount), separate from docker. */
function gsh(args, cwd) {
  return new Promise((resolve, reject) => {
    execFile("git", args, { cwd }, (err, stdout, stderr) => {
      if (err) reject(new Error((stderr || err.message).trim()));
      else resolve(stdout.trim());
    });
  });
}

/** ID of the freshly built platform image (host daemon, via the socket mount). */
async function builtImageId() {
  return (await sh(["inspect", "thecollective:latest", "--format", "{{.Id}}"])) ?? "";
}

/** ID of the image the running api container was created from ("" when gone). */
async function apiImageId() {
  try {
    return (await sh(["inspect", "thecollective-api", "--format", "{{.Image}}"])) ?? "";
  } catch {
    return "";
  }
}

/**
 * Deterministic freshness (stale-build fix): the project deploy checkout must
 * reflect origin/main BEFORE a build — a merge may have landed since the last
 * deploy, and building the stale checkout shipped pre-merge code while the
 * HTTP-200 verify marked the issue done (observed: PR #19's flappy bird never
 * reached the site). This workspace is a BUILD SOURCE (dev work happens in
 * per-run worker clones), so reset --hard is safe and correct: fetch, checkout
 * main, align to origin/main. Any divergence from a prior run is discarded.
 */
async function refreshCheckout(workDir) {
  await gsh(["fetch", "origin", "main"], workDir);
  await gsh(["checkout", "main"], workDir);
  await gsh(["reset", "--hard", "origin/main"], workDir);
  return gsh(["rev-parse", "--short", "HEAD"], workDir);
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
    // No deploy_port => not a single-container site (e.g. the platform itself).
    // Leave in deploy: the platform self-deploy path (issue #52) owns it.
    console.log("[deploy-runner] issue #" + issue.id + " project has no deploy_port (" + info.name + ") — leaving for self-deploy");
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
    // Refresh first: never ship a stale checkout (merge may have landed since
    // the last deploy).
    const head = await refreshCheckout(workDir);
    console.log("[deploy-runner] issue #" + issue.id + " building at " + head);
    await sh(["build", "-t", image, workDir]);
    // Recreate the container on the project's host port (container name = repo name).
    guard(name);
    await sh(["rm", "-f", name]).catch(() => undefined);
    await sh(["run", "-d", "--name", name, "--restart", "unless-stopped", "-p", info.port + ":80", image]);
    // Verify with retry: the container may still be starting.
    let code = 0;
    for (let attempt = 0; attempt < 10; attempt++) {
      code = await fetch("http://host.docker.internal:" + info.port + "/").then((r) => r.status).catch(() => 0);
      if (code === 200) break;
      await sleep(2000);
    }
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
  // The project checkout lives under the deploy mount's workspace dir.
  const workDir = DEPLOY_DIR + "/data/workspace/" + name;
  console.log("[deploy-runner] repo=" + repo + " workDir=" + workDir);

  if (RUN_DRY) {
    console.log("[deploy-runner] (dry) would build + up " + repo + " then verify");
    await patch("/api/releases/" + release.id, { status: "deployed" });
    console.log("[deploy-runner] release #" + release.id + " -> deployed (dry)");
    return;
  }

  try {
    // Single-container site convention (aircade/marketing/...): image
    // thecollective/<repo>:local, container <repo>, port from the project.
    const projectsAll = await j("/api/projects");
    const projOfIssue = new Map();
    for (const p of projectsAll) {
      const owned = issues.filter((i) => i.project_id === p.id);
      for (const i of owned) projOfIssue.set(i.id, p);
    }
    const project = ids.map((id) => projOfIssue.get(id)).find((p) => p && p.deployable === true);
    const port = project?.deploy_port ?? null;
    if (!port) throw new Error("release #" + release.id + " project has no deploy_port");
    const image = "thecollective/" + name + ":local";
    const head = await refreshCheckout(workDir);
    console.log("[deploy-runner] release #" + release.id + " building at " + head);
    await sh(["build", "-t", image, workDir]);
    guard(name);
    await sh(["rm", "-f", name]).catch(() => undefined);
    await sh(["run", "-d", "--name", name, "--restart", "unless-stopped", "-p", port + ":80", image]);
    // Verify with retry: the container may still be starting (nginx healthcheck
    // takes a moment) — poll up to ~20s before declaring failure.
    let code = 0;
    for (let attempt = 0; attempt < 10; attempt++) {
      code = await fetch("http://host.docker.internal:" + port + "/").then((r) => r.status).catch(() => 0);
      if (code === 200) break;
      await sleep(2000);
    }
    if (code !== 200) throw new Error("verify failed: HTTP " + code + " on :" + port);
    await patch("/api/releases/" + release.id, { status: "deployed" });
    // Ship complete: close the release's issues (deploy-lane -> done).
    const shipped = await j("/api/releases/" + release.id);
    for (const iss of shipped.issues) {
      if (iss.status === "deploy" || iss.status === "in_progress") {
        await patch("/api/issues/" + iss.id, { status: "done" });
        console.log("[deploy-runner] release #" + release.id + " issue #" + iss.id + " -> done");
      }
    }
    console.log("[deploy-runner] release #" + release.id + " -> deployed");
  } catch (e) {
    console.error("[deploy-runner] deploy of #" + release.id + " FAILED: " + (e.message || e));
    try { await patch("/api/releases/" + release.id, { status: "rolled_back" }); } catch { /* ignore */ }
  }
}

/**
 * Platform self-deploy (issue #52): the platform repo (dylan/thecollective) is
 * the one thing the site convention cannot ship (no deploy_port, protected
 * containers). The guarded runbook:
 *   1. update the COLLECTIVE'S OWN workspace checkout (data/workspace/
 *      thecollective — its regular dev workspace; NEVER the operator's checkout
 *      mounted at /deploy) to main via safe fast-forward only,
 *   2. build the api image into the HOST docker daemon (DOCKER_HOST socket
 *      mount — this is how the built image appears on the host),
 *   3. optionally push the image to a registry (Forgejo container registry —
 *      REGISTRY_PUSH=1) as a durable artifact outside the Collective,
 *   4. NO up here: the host launchd agent (com.thecollective.deploy) runs
 *      foreground "compose up" and recreates services when the image changes,
 *      restarting even the deploy-runner itself (avoids the self-recreate race).
 */
async function deployPlatform() {
  // The Collective's own workspace checkout of the platform repo. The operator
  // checkout (the /deploy mount root) is the human's working tree and is never
  // used as a build source for self-improvement.
  const workDir = DEPLOY_DIR + "/data/workspace/thecollective";
  console.log("[deploy-runner] platform self-deploy triggered (workDir=" + workDir + ")");
  if (RUN_DRY) {
    console.log("[deploy-runner] (dry) would git fetch/ff-merge main + compose build api + optional registry push in " + workDir);
    return true;
  }
  try {
    // Safe fast-forward of the Collective's workspace checkout (never reset
    // --hard: the workspace is a real dev workspace and may hold agent work;
    // an ff-only merge preserves it, and diverged local commits fail loudly).
    await gsh(["fetch", "origin", "main"], workDir);
    await gsh(["checkout", "main"], workDir);
    await gsh(["merge", "--ff-only", "origin/main"], workDir);
    // Build into the HOST daemon (DOCKER_HOST socket mount) so the image
    // appears directly on the host; the compose up below then recreates the
    // services from it.
    await sh(["compose", "-p", "thecollective", "-f", workDir + "/docker-compose.yml", "build", "api"], workDir);
    await pushToRegistry(workDir);
    // Durable deploy (issue #90 class): close issues ONLY when the running api
    // actually runs the freshly built image. The old hand-off ("launchd will
    // apply it") silently failed twice — the api stayed on the previous image
    // until a manual compose up. The runner now applies the image ITSELF
    // (deterministically; every service except deploy-runner, so it never
    // recreates its own container — no self-recreate race) and then verifies
    // the api's running image matches the build before returning true.
    const built = await builtImageId();
    console.log("[deploy-runner] built platform image " + built.slice(7, 19) + " — verifying running api");
    // 1. Already applied by a prior cycle? Then verify passes immediately.
    if ((await apiImageId()) === built) {
      console.log("[deploy-runner] api already on the built image — deploy verified");
      await recordPlatformDeploy(workDir);
      return true;
    }
    // 2. Apply: recreate api/agents/dispatcher from the new image. deploy-runner
    // is deliberately excluded (recreating it would kill this process mid-verify;
    // the host launchd agent still restarts it on its own cadence if alive).
    console.log("[deploy-runner] applying the new image (compose up -d api agents dispatcher)");
    await sh(["compose", "-p", "thecollective", "-f", workDir + "/docker-compose.yml", "--profile", "dispatcher", "up", "-d", "api", "agents", "dispatcher"], workDir);
    // 3. Poll until the api runs the built image (bounded: a broken apply fails
    // loudly — the issues stay in deploy — instead of a false "done").
    const deadline = Date.now() + Number(process.env.DEPLOY_VERIFY_MS || 3 * 60 * 1000);
    while (Date.now() < deadline) {
      await sleep(5000);
      if ((await apiImageId()) === built) {
        console.log("[deploy-runner] api recreated on the built image — deploy verified");
        await recordPlatformDeploy(workDir);
        return true;
      }
    }
    console.error("[deploy-runner] api did NOT come up on the built image within the verify window — leaving issues in deploy (truthful board)");
    return false;
  } catch (e) {
    console.error("[deploy-runner] platform self-deploy FAILED: " + (e.message || e));
    return false;
  }
}

/**
 * Record which origin/main sha the running api ACTUALLY runs (verified before
 * this is called). The marker lives OUTSIDE the git checkout (sibling of the
 * workspace) so the workspace stays clean for ff-only merges; a missing marker
 * simply means "not yet recorded" and triggers one converged deploy.
 */
async function recordPlatformDeploy(workDir) {
  const sha = (await gsh(["rev-parse", "origin/main"], workDir)).trim();
  mkdirSync(DEPLOY_DIR + "/data", { recursive: true });
  writeFileSync(DEPLOY_DIR + "/data/last-platform-deploy.sha", sha + "\n");
  console.log("[deploy-runner] recorded platform deploy " + sha.slice(0, 7));
}

/**
 * Platform convergence guard: the platform must run origin/main HEAD. The
 * deploy-lane route handles ISSUE-linked merges; a PR merged with no issue
 * back-link (infra hotfixes, tooling changes) never becomes a deploy-lane
 * item — this check redeploys on any main drift instead. deployPlatform is
 * idempotent (ff-merge -> build -> apply -> verify -> record), so a converged
 * stack costs one git fetch per tick and nothing else.
 */
async function maybeConvergePlatform() {
  const workDir = DEPLOY_DIR + "/data/workspace/thecollective";
  try {
    await gsh(["fetch", "origin", "main"], workDir);
    const head = (await gsh(["rev-parse", "HEAD"], workDir)).trim();
    const remote = (await gsh(["rev-parse", "origin/main"], workDir)).trim();
    const marker = DEPLOY_DIR + "/data/last-platform-deploy.sha";
    const lastDeployed = existsSync(marker) ? readFileSync(marker, "utf8").trim() : "";
    if (head === remote && lastDeployed === remote) {
      console.log("[deploy-runner] platform converged on " + remote.slice(0, 7) + " (no redeploy needed)");
      return;
    }
    console.log("[deploy-runner] platform drift: deployed=" + (lastDeployed.slice(0, 7) || "none") + " head=" + head.slice(0, 7) + " origin/main=" + remote.slice(0, 7) + " — redeploying");
    await deployPlatform();
  } catch (e) {
    console.error("[deploy-runner] platform convergence check failed: " + (e.message || e));
  }
}

/**
 * Best-effort push of the freshly built platform image to a registry — Forgejo
 * acts as a plain Docker registry (verified /v2/ with basic auth). NOT required
 * for same-host self-deploy (the DOCKER_HOST socket mount already puts the
 * image in the host daemon); it is the durable artifact store outside the
 * Collective for off-host / multi-host rebuilds. Enable with REGISTRY_PUSH=1
 * plus REGISTRY_HOST / REGISTRY_USER / REGISTRY_TOKEN. Never fails the deploy:
 * a registry outage only skips the push.
 */
async function pushToRegistry(workDir) {
  if (process.env.REGISTRY_PUSH !== "1") return;
  const host = process.env.REGISTRY_HOST;   // e.g. forgejo.schell.io:3001
  const user = process.env.REGISTRY_USER;   // e.g. devon
  const token = process.env.REGISTRY_TOKEN; // PAT with write:package
  if (!host || !user || !token) {
    console.warn("[deploy-runner] REGISTRY_PUSH=1 but REGISTRY_HOST/USER/TOKEN not all set — skipping push");
    return;
  }
  try {
    const sha = await gsh(["rev-parse", "--short", "HEAD"], workDir);
    const image = host + "/" + user + "/thecollective:api-" + sha;
    await sh(["tag", "thecollective:latest", image], workDir);
    await sh(["login", host, "-u", user, "-p", token], workDir);
    await sh(["push", image], workDir);
    console.log("[deploy-runner] pushed " + image + " to registry");
  } catch (e) {
    console.error("[deploy-runner] registry push skipped (best-effort): " + (e.message || e));
  }
}
/**
 * Release scheduler (deterministic, no LLM): group deploy-lane issues into
 * releases automatically so shipping is fully automated. Every tick:
 *   1. For each project with deploy-lane issues, find-or-create a draft release.
 *   2. Assign each deploy-lane issue to its project's release (respecting issues
 *      a human already placed in a different release — UI is the escape hatch).
 *   3. Promote a release to 'ready' when all its issues are merged (readiness
 *      counts 'deploy' as ready) + CI green.
 *   4. Auto trigger_deploy -> 'deploying' -> deployRelease ships it.
 */
async function scheduleReleases() {
  const deployIssues = await j("/api/issues?status=deploy");
  const projects = await j("/api/projects");
  let releases = await j("/api/releases");
  const issues = await j("/api/issues");
  const projectOf = new Map(projects.map((p) => [p.id, p]));

  // Group deploy-lane issues by project.
  const byProject = new Map();
  for (const i of deployIssues) {
    if (i.project_id == null) continue;
    if (!byProject.has(i.project_id)) byProject.set(i.project_id, []);
    byProject.get(i.project_id).push(i);
  }

  for (const [projectId, laneIssues] of byProject) {
    const project = projectOf.get(projectId);
    // Platform self-deploy: the platform repo has no deploy_port (not a single-
    // port site) — its deploy-lane items are platform merges awaiting the
    // self-deploy runbook. Run it (idempotent), close issues ONLY on success.
    const isPlatform = project.git_repo === (process.env.PLATFORM_REPO ?? "dylan/thecollective");
    if (isPlatform) {
      console.log("[deploy-runner] project \"" + project.name + "\" is the platform — self-deploy");
      const shipped = await deployPlatform();
      if (!shipped) {
        console.error("[deploy-runner] platform self-deploy failed — leaving " + laneIssues.length + " issue(s) in deploy");
        continue;
      }
      for (const i of laneIssues) {
        await patch("/api/issues/" + i.id, { status: "done" });
        console.log("[deploy-runner] platform issue #" + i.id + " -> done");
      }
      // Mark ship-able releases deployed (draft/ready only: rolled_back is a
      // human override and cannot transition straight to deployed).
      for (const r of releases.filter((x) => x.project_id === projectId && (x.status === "draft" || x.status === "ready"))) {
        await patch("/api/releases/" + r.id, { status: "deployed" });
        console.log("[deploy-runner] platform release #" + r.id + " -> deployed (self-deploy)");
      }
      // The new image was applied + verified inside deployPlatform (api runs
      // the built image before it returned true) — nothing more to do here.
      continue;
    }
    if (!project || project.deployable !== true) {
      // Non-deployable project: no release needed — mark lane items done.
      for (const i of laneIssues) {
        console.log("[deploy-runner] issue #" + i.id + " on non-deployable project — done");
        await patch("/api/issues/" + i.id, { status: "done" });
      }
      continue;
    }
    // Find-or-create the project's reusable release: any that has not been
    // deployed yet (draft/ready/rolled_back) — a rolled-back release can be
    // re-targeted instead of creating a fresh duplicate every tick.
    let rel = releases.find((r) => r.project_id === projectId && r.status !== "deployed");
    if (!rel) {
      const name = project.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") + "-" + new Date().toISOString().slice(0, 10);
      console.log("[deploy-runner] auto-creating release \"" + name + "\" for " + project.name);
      const created = await fetch(API + "/api/releases", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, projectId }),
      });
      if (!created.ok) throw new Error("create release -> " + created.status + " " + (await created.text()));
      rel = await created.json();
      releases = await j("/api/releases");
    }
    // Assign each deploy-lane issue to this release. An issue placed in a release
    // of a DIFFERENT project is a genuine human override — leave it. An issue in
    // this project's release is fine (we may just be re-confirming / moving it
    // onto the reusable release).
    const thisProjectsReleaseIds = new Set(releases.filter((r) => r.project_id === projectId).map((r) => r.id));
    for (const i of laneIssues) {
      const placed = issues.find((x) => x.id === i.id);
      if (placed && placed.release_id != null && !thisProjectsReleaseIds.has(placed.release_id)) {
        console.log("[deploy-runner] issue #" + i.id + " in release #" + placed.release_id + " (other project) — human override, leaving");
        continue;
      }
      if (!placed || placed.release_id !== rel.id) {
        await patch("/api/issues/" + i.id, { releaseId: rel.id });
        console.log("[deploy-runner] issue #" + i.id + " -> release #" + rel.id);
      }
    }
    // Promote when ready (all merged + CI green assumed) and auto-trigger deploy.
    const detail = await j("/api/releases/" + rel.id);
    let relFresh = rel;
    if (detail.readiness.ready && (relFresh.status === "draft" || relFresh.status === "rolled_back")) {
      console.log("[deploy-runner] release #" + rel.id + " ready — promoting + deploying");
      await patch("/api/releases/" + rel.id, { status: "ready" });
      relFresh = await j("/api/releases/" + rel.id);
    }
    if (relFresh.status === "ready") {
      try {
        const resp = await fetch(API + "/api/releases/" + rel.id + "/deploy", { method: "POST" });
        if (!resp.ok) throw new Error("trigger deploy -> " + resp.status + " " + (await resp.text()));
        console.log("[deploy-runner] release #" + rel.id + " deploy triggered");
      } catch (e) {
        console.error("[deploy-runner] trigger deploy #" + rel.id + " failed: " + (e.message || e));
      }
    }
  }
}

async function tick() {
  try {
    // Queue 0: auto-schedule releases from the deploy lane (deterministic).
    await scheduleReleases();
    // Queue 0b: converge the platform on origin/main — catches merged PRs with
    // no issue back-link that the deploy lane never sees (idempotent no-op when
    // converged).
    await maybeConvergePlatform();
    // Queue 1: releases in 'deploying'
    const releases = await j("/api/releases?status=deploying");
    for (const r of releases) await deployRelease(r);
    // Queue 2: deploy-lane issues NOT in a release (every-merge-ships fallback)
    const deployIssues = await j("/api/issues?status=deploy");
    const issues = await j("/api/issues");
    for (const i of deployIssues) {
      const placed = issues.find((x) => x.id === i.id);
      if (placed && placed.release_id != null) continue; // handled via its release
      await deployLaneIssue(i);
    }
  } catch (e) {
    console.error("[deploy-runner] tick error: " + (e.message || e));
  }
}

console.log("[deploy-runner] running | api=" + API + " tick=" + TICK + "ms dry=" + RUN_DRY + " deployDir=" + DEPLOY_DIR);
while (true) {
  await tick();
  await sleep(TICK);
}
