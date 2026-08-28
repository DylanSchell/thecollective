// Deterministic deploy-runner (Spec 06 §3 + deploy-lane bridge): a long-running
// service with NO LLM in the deploy path. It watches TWO queues:
//   1. releases in 'deploying'  (spec 06 release lifecycle)
//   2. issues in the DEPLOY lane (every-merge-ships: merged work on a deployable
//      project is built, run on its port, verified over HTTP, then moved to done)
// and executes the guarded runbook (build -> up -> verify) for each.
//
// The deploy lane is FULLY owned by this runner — there is no devops agent
// (removed 2025-08). Coverage:
//   - platform self-deploy  -> deployPlatform()   (thecollective repo)
//   - site project releases -> deployRelease()    (deployable + deploy_port)
//   - stray deploy-lane     -> deployLaneIssue()  (not in a release)
//
// Needs host docker (socket mount) + a deploy checkout of the project repos
// (see Spec 02 for the guarded docker wrapper / protected-container rules).
// Set RUN_DRY=1 to transition without touching docker (for CI/tests).
import { execFile } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import type { IssueDto, ProjectDto, ReleaseDetailDto, ReleaseDto } from "@collective/contracts";

const API = process.env.DSH_API ?? "http://api:3000";
const TICK = Number(process.env.DEPLOY_TICK_MS ?? 30 * 1000);
const DEPLOY_DIR = process.env.COLLECTIVE_DEPLOY_DIR ?? "/deploy";
const RUN_DRY = process.env.RUN_DRY === "1";
const PLATFORM_REPO = process.env.PLATFORM_REPO ?? "thecollective/thecollective";
const GIT_HOST_BASE = process.env.GIT_HOST_BASE_URL ?? "http://forgejo.schell.io:3001";
const PROTECTED = ["thecollective-api", "thecollective-agents", "thecollective-dispatcher", "docker_dind", "runner"];

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function j<T>(path: string): Promise<T> {
  const res = await fetch(API + path);
  if (!res.ok) throw new Error("GET " + path + " -> " + res.status);
  return (await res.json()) as T;
}

async function patch(path: string, body: Record<string, unknown>): Promise<unknown> {
  const res = await fetch(API + path, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error("PATCH " + path + " -> " + res.status + " " + (await res.text()));
  return res.json();
}

function sh(args: string[], cwd?: string): Promise<string> {
  return new Promise((resolve2, reject) => {
    execFile("docker", args, { encoding: "utf8", cwd }, (err, stdout, stderr) => {
      if (err) reject(new Error((stderr || err.message).trim()));
      else resolve2(stdout.trim());
    });
  });
}

/** Run a git command on the host (the deploy mount), separate from docker. */
function gsh(args: string[], cwd?: string): Promise<string> {
  return new Promise((resolve2, reject) => {
    execFile("git", args, { encoding: "utf8", cwd }, (err, stdout, stderr) => {
      if (err) reject(new Error((stderr || err.message).trim()));
      else resolve2(stdout.trim());
    });
  });
}

/** ID of the freshly built platform image (host daemon, via the socket mount). */
async function builtImageId(): Promise<string> {
  return (await sh(["inspect", "thecollective:latest", "--format", "{{.Id}}"])) ?? "";
}

/** ID of the image the running api container was created from ("" when gone). */
async function apiImageId(): Promise<string> {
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
async function refreshCheckout(workDir: string): Promise<string> {
  await gsh(["fetch", "origin", "main"], workDir);
  await gsh(["checkout", "main"], workDir);
  await gsh(["reset", "--hard", "origin/main"], workDir);
  return gsh(["rev-parse", "--short", "HEAD"], workDir);
}

/** Pure: clone URL for a repo (e.g. "thecollective/horse-tinder") on the git host. */
export function cloneUrl(repo: string, base: string): string {
  return base.replace(/\/+$/, "") + "/" + repo + ".git";
}

/** Pure: docker ExposedPorts JSON (e.g. {"80/tcp":{}}) -> numeric container port. */
export function exposedPortOf(exposedJson: string | null | undefined, fallback = 80): number {
  if (!exposedJson) return fallback;
  try {
    const keys = Object.keys(JSON.parse(exposedJson));
    const port = keys.length ? Number(keys[0].split("/")[0]) : NaN;
    return Number.isInteger(port) && port > 0 ? port : fallback;
  } catch {
    return fallback;
  }
}

/**
 * Clone the project checkout when it is missing (new-project bootstrap). The
 * deployer's refresh step only updates EXISTING checkouts, so a brand-new repo
 * that was never manually cloned into data/workspace used to loop forever on
 * `ENOENT: posix_spawn 'git'` (git fetch with a nonexistent cwd).
 */
async function ensureCheckout(repo: string, workDir: string): Promise<void> {
  try {
    await gsh(["rev-parse", "--is-inside-work-tree"], workDir);
    return; // already a checkout
  } catch {
    /* missing — clone it */
  }
  const url = cloneUrl(repo, GIT_HOST_BASE);
  console.log("[deploy-runner] checkout missing for " + repo + " — cloning " + url);
  await gsh(["clone", "--branch", "main", url, workDir]);
}

/**
 * Port the image listens on inside the container (its EXPOSE), defaulting to
 * the site convention (80). Reads the freshly built image so projects that bind
 * a custom port (e.g. horse-tinder :8086) get the right host->container map
 * instead of the hardcoded `-p <port>:80` that broke custom-port deploys.
 */
async function imageExposedPort(image: string): Promise<number> {
  try {
    const exposed = await sh(["image", "inspect", image, "--format", "{{json .Config.ExposedPorts}}"]);
    return exposedPortOf(exposed);
  } catch {
    return 80;
  }
}

/** Guarded docker wrapper: refuse operations that target protected containers. */
function guard(containerName: string): void {
  if (PROTECTED.includes(containerName)) {
    throw new Error("refusing to touch protected container: " + containerName);
  }
}

/** Resolve issue -> project -> git repo + deployable flag + port + env vars. */
async function issueProject(issueId: number): Promise<{ repo: string | null; deployable: boolean; port: number | null; name: string; envVars: Record<string, string> } | null> {
  const projects = await j<ProjectDto[]>("/api/projects");
  const issues = await j<IssueDto[]>("/api/issues");
  const issue = issues.find((i) => i.id === issueId);
  if (!issue) return null;
  const project = projects.find((p) => p.id === issue.project_id);
  if (!project) return null;
  return { repo: project.git_repo, deployable: project.deployable === true, port: project.deploy_port ?? null, name: project.name, envVars: project.env_vars ?? {} };
}

/** Pure: project env var map -> flat docker `run` flags (`-e`, `KEY=VALUE`, ...).
 *  Empty env -> empty array so the run command stays unchanged. */
export function envArgs(envVars: Record<string, string> | null | undefined): string[] {
  if (!envVars) return [];
  const out: string[] = [];
  for (const [k, v] of Object.entries(envVars)) {
    if (!k) continue;
    out.push("-e", k + "=" + String(v));
  }
  return out;
}

/** Pure: site-container name / image slug from a project name (single-container
 *  convention — image `thecollective/<repo>:local`, container `<repo>`). */
export function slugify(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "project";
}

/**
 * Deploy a single-container site project (aircade, marketing, ...):
 * build image -> recreate container on its port -> verify HTTP -> done.
 * Convention: image `thecollective/<repo>:local`, container `<repo>`, port from
 * the project's deploy_port (e.g. aircade=8084, marketing=8081).
 */
async function deployLaneIssue(issue: IssueDto): Promise<void> {
  const info = await issueProject(issue.id);
  if (!info || !info.deployable) {
    // Not deployable: the issue should never have been parked here — move it done.
    console.log("[deploy-runner] issue #" + issue.id + " project not deployable — moving to done");
    await patch("/api/issues/" + issue.id, { status: "done" });
    return;
  }
  if (!info.repo || !info.port) {
    // No deploy_port => not a single-container site (e.g. the platform itself).
    // The platform path is handled in scheduleReleases (PLATFORM_REPO check) —
    // leave the item here rather than wrongly close it.
    console.log("[deploy-runner] issue #" + issue.id + " project has no deploy_port (" + info.name + ") — leaving in deploy (platform path)");
    return;
  }
  const name = info.repo.split("/", 2)[1] ?? slugify(info.name);
  const image = "thecollective/" + name + ":local";
  const workDir = DEPLOY_DIR + "/data/workspace/" + name;
  const env = envArgs(info.envVars);
  console.log("[deploy-runner] deploy-lane issue #" + issue.id + " (" + info.name + ") image=" + image + " port=" + info.port + " workDir=" + workDir + " dry=" + RUN_DRY);

  if (RUN_DRY) {
    console.log("[deploy-runner] (dry) would build " + image + " + run on :" + info.port + " + verify");
    await patch("/api/issues/" + issue.id, { status: "done" });
    return;
  }

  try {
    // Build from the project checkout (deploy mount is ro — docker reads it).
    // Clone when missing (new-project bootstrap), then refresh first: never
    // ship a stale checkout (merge may have landed since the last deploy).
    await ensureCheckout(info.repo ?? name, workDir);
    const head = await refreshCheckout(workDir);
    console.log("[deploy-runner] issue #" + issue.id + " building at " + head);
    await sh(["build", "-t", image, workDir]);
    // Recreate the container on the project's host port (container name = repo name).
    guard(name);
    await sh(["rm", "-f", name]).catch(() => undefined);
    const exposed = await imageExposedPort(image);
    await sh(["run", "-d", "--name", name, "--restart", "unless-stopped", "-p", String(info.port) + ":" + exposed, ...env, image]);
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
    console.error("[deploy-runner] deploy of issue #" + issue.id + " FAILED: " + ((e as Error).message || e));
    // Leave it in deploy so it surfaces on the board; a later tick retries.
  }
}

async function deployRelease(release: ReleaseDto): Promise<void> {
  console.log("[deploy-runner] deploying release #" + release.id + " \"" + release.name + "\" (dry=" + RUN_DRY + ")");
  const detail = await j<ReleaseDetailDto>("/api/releases/" + release.id);
  const ids = detail.issues.map((i) => i.id);
  const projects = await j<ProjectDto[]>("/api/projects");
  const issues = await j<IssueDto[]>("/api/issues");
  const projOf = new Map<number, string | null>();
  for (const p of projects) {
    const owned = issues.filter((i) => i.project_id === p.id);
    for (const i of owned) projOf.set(i.id, p.git_repo);
  }
  let repo: string | null = null;
  for (const id of ids) {
    if (projOf.get(id)) {
      repo = projOf.get(id) ?? null;
      break;
    }
  }
  if (!repo) {
    console.log("[deploy-runner] release #" + release.id + " has no project repo — rolling back");
    await patch("/api/releases/" + release.id, { status: "rolled_back" });
    return;
  }
  const name = repo.split("/", 2)[1] ?? "";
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
    const projectsAll = await j<ProjectDto[]>("/api/projects");
    const projOfIssue = new Map<number, ProjectDto>();
    for (const p of projectsAll) {
      const owned = issues.filter((i) => i.project_id === p.id);
      for (const i of owned) projOfIssue.set(i.id, p);
    }
    const project = ids.map((id) => projOfIssue.get(id)).find((p) => p && p.deployable === true);
    const port = project?.deploy_port ?? null;
    if (!port) throw new Error("release #" + release.id + " project has no deploy_port");
    const env = envArgs(project?.env_vars ?? {});
    const image = "thecollective/" + name + ":local";
    await ensureCheckout(repo, workDir);
    const head = await refreshCheckout(workDir);
    console.log("[deploy-runner] release #" + release.id + " building at " + head);
    await sh(["build", "-t", image, workDir]);
    guard(name);
    await sh(["rm", "-f", name]).catch(() => undefined);
    const exposed = await imageExposedPort(image);
    await sh(["run", "-d", "--name", name, "--restart", "unless-stopped", "-p", String(port) + ":" + exposed, ...env, image]);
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
    const shipped = await j<ReleaseDetailDto>("/api/releases/" + release.id);
    for (const iss of shipped.issues) {
      if (iss.status === "deploy" || iss.status === "in_progress") {
        await patch("/api/issues/" + iss.id, { status: "done" });
        console.log("[deploy-runner] release #" + release.id + " issue #" + iss.id + " -> done");
      }
    }
    console.log("[deploy-runner] release #" + release.id + " -> deployed");
  } catch (e) {
    console.error("[deploy-runner] deploy of #" + release.id + " FAILED: " + ((e as Error).message || e));
    try {
      await patch("/api/releases/" + release.id, { status: "rolled_back" });
    } catch {
      /* ignore */
    }
  }
}

/**
 * Platform self-deploy (issue #52): the platform repo (thecollective/thecollective) is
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
async function deployPlatform(): Promise<boolean> {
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
    // Clone when missing (fresh workspace), then safe fast-forward of the
    // Collective's workspace checkout (never reset --hard: the workspace is a
    // real dev workspace and may hold agent work; an ff-only merge preserves
    // it, and diverged local commits fail loudly).
    await ensureCheckout(PLATFORM_REPO, workDir);
    await gsh(["fetch", "origin", "main"], workDir);
    await gsh(["checkout", "main"], workDir);
    await gsh(["merge", "--ff-only", "origin/main"], workDir);
    const head = await gsh(["rev-parse", "HEAD"], workDir);
    // Marker: the commit the CURRENT thecollective:latest tag was built from.
    // Written after every successful build so a later tick can tell whether a
    // rebuild is needed WITHOUT rebuilding (docker image IDs are nondeterministic
    // across builds of identical source — comparing a fresh build id against the
    // running api image NEVER matches and would hand off to launchd every tick).
    const marker = DEPLOY_DIR + "/data/.platform-built-sha";
    let builtSha = "";
    try {
      builtSha = (await readFile(marker, "utf8")).trim();
    } catch {
      // no marker yet (first self-deploy on this host)
    }
    // Verify WITHOUT rebuilding: is the api running the current tag, and was that
    // tag built from this exact commit? If yes, the self-update already happened
    // (a prior hand-off) — close issues and return.
    const tagId = await builtImageId();
    if (builtSha === head && (await apiImageId()) === tagId) {
      console.log("[deploy-runner] api already on the built image " + tagId.slice(7, 19) + " (commit " + head.slice(0, 7) + ") — deploy verified");
      return true;
    }
    if (builtSha !== head) {
      // New commit(s) since the last build — rebuild the tag from origin/main.
      console.log("[deploy-runner] commit " + head.slice(0, 7) + " not built yet (last built " + (builtSha.slice(0, 7) || "none") + ") — building");
      await sh(["compose", "-p", "thecollective", "-f", workDir + "/docker-compose.yml", "build", "api"], workDir);
      await writeFile(marker, head);
      console.log("[deploy-runner] built platform image from " + head.slice(0, 7) + " — handed to launchd");
    } else {
      console.log("[deploy-runner] tag " + tagId.slice(7, 19) + " built from " + head.slice(0, 7) + " but api runs " + ((await apiImageId()).slice(7, 19) || "<none>") + " — handing off to launchd");
    }
    await pushToRegistry(workDir);
    // Hand off to launchd: self-stop. The host launchd agent
    // (com.thecollective.deploy) runs foreground `compose up --abort-on-container-exit
    // api agents dispatcher deploy-runner`; when THIS container exits it aborts and
    // KeepAlive restarts the job, and the fresh compose up recreates every service
    // from the new image (the proven self-update loop, STATE.md). The runner must
    // NEVER run compose up itself: a runner-side apply races the launchd compose for
    // the same container_names — the api recreate triggers launchd's abort mid-verify,
    // leaving orphaned Created containers and a dead stack (observed 2026-08-28).
    //
    // docker stop (not kill/exit) also defeats the daemon's unless-stopped restart
    // policy, so the OLD container stays down until launchd's fresh up recreates it.
    // Issues stay in deploy: the restarted runner (now on the new image) verifies
    // apiImageId === tag next tick and only then closes them.
    console.log("[deploy-runner] handing off to launchd — self-stopping (fresh compose up will recreate all services from the new image)");
    await sh(["stop", "thecollective-deploy-runner"]);
    // Unreachable: self-stop kills this process; the restarted runner closes issues.
    return false;
  } catch (e) {
    console.error("[deploy-runner] platform self-deploy FAILED: " + ((e as Error).message || e));
    return false;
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
async function pushToRegistry(workDir: string): Promise<void> {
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
    console.error("[deploy-runner] registry push skipped (best-effort): " + ((e as Error).message || e));
  }
}

/** Pure: is this project the platform repo itself (self-deploy target)? */
export function isPlatformProject(project: Pick<ProjectDto, "git_repo"> | null | undefined, platformRepo: string): boolean {
  return project?.git_repo === platformRepo;
}

/** Pure: group deploy-lane issues by project id (null project ids skipped). */
export function groupDeployIssuesByProject(issues: IssueDto[]): Map<number, IssueDto[]> {
  const byProject = new Map<number, IssueDto[]>();
  for (const i of issues) {
    if (i.project_id == null) continue;
    const list = byProject.get(i.project_id) ?? [];
    list.push(i);
    byProject.set(i.project_id, list);
  }
  return byProject;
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
async function scheduleReleases(): Promise<void> {
  const deployIssues = await j<IssueDto[]>("/api/issues?status=deploy");
  const projects = await j<ProjectDto[]>("/api/projects");
  let releases = await j<ReleaseDto[]>("/api/releases");
  const issues = await j<IssueDto[]>("/api/issues");
  const projectOf = new Map(projects.map((p) => [p.id, p]));

  const byProject = groupDeployIssuesByProject(deployIssues);

  for (const [projectId, laneIssues] of byProject) {
    const project = projectOf.get(projectId);
    // Platform self-deploy: the platform repo has no deploy_port (not a single-
    // port site) — its deploy-lane items are platform merges awaiting the
    // self-deploy runbook. Run it (idempotent), close issues ONLY on success.
    if (isPlatformProject(project, PLATFORM_REPO)) {
      console.log("[deploy-runner] project \"" + project?.name + "\" is the platform — self-deploy");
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
      const name = slugify(project.name) + "-" + new Date().toISOString().slice(0, 10);
      console.log("[deploy-runner] auto-creating release \"" + name + "\" for " + project.name);
      const created = await fetch(API + "/api/releases", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, projectId }),
      });
      if (!created.ok) throw new Error("create release -> " + created.status + " " + (await created.text()));
      rel = (await created.json()) as ReleaseDto;
      releases = await j<ReleaseDto[]>("/api/releases");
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
    const detail = await j<ReleaseDetailDto>("/api/releases/" + rel.id);
    let relFresh = rel;
    if (detail.readiness.ready && (relFresh.status === "draft" || relFresh.status === "rolled_back")) {
      console.log("[deploy-runner] release #" + rel.id + " ready — promoting + deploying");
      await patch("/api/releases/" + rel.id, { status: "ready" });
      relFresh = (await j<ReleaseDetailDto>("/api/releases/" + rel.id)).release;
    }
    if (relFresh.status === "ready") {
      try {
        const resp = await fetch(API + "/api/releases/" + rel.id + "/deploy", { method: "POST" });
        if (!resp.ok) throw new Error("trigger deploy -> " + resp.status + " " + (await resp.text()));
        console.log("[deploy-runner] release #" + rel.id + " deploy triggered");
      } catch (e) {
        console.error("[deploy-runner] trigger deploy #" + rel.id + " failed: " + ((e as Error).message || e));
      }
    }
  }
}

async function tick(): Promise<void> {
  try {
    // Queue 0: auto-schedule releases from the deploy lane (deterministic).
    await scheduleReleases();
    // Queue 1: releases in 'deploying'
    const releases = await j<ReleaseDto[]>("/api/releases?status=deploying");
    for (const r of releases) await deployRelease(r);
    // Queue 2: deploy-lane issues NOT in a release (every-merge-ships fallback)
    const deployIssues = await j<IssueDto[]>("/api/issues?status=deploy");
    const issues = await j<IssueDto[]>("/api/issues");
    for (const i of deployIssues) {
      const placed = issues.find((x) => x.id === i.id);
      if (placed && placed.release_id != null) continue; // handled via its release
      await deployLaneIssue(i);
    }
  } catch (e) {
    console.error("[deploy-runner] tick error: " + ((e as Error).message || e));
  }
}

// The main loop runs only when executed directly (bun src/deploy-runner.ts),
// never when the pure helpers above are imported by tests.
const isMain = !!process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  console.log("[deploy-runner] running | api=" + API + " tick=" + TICK + "ms dry=" + RUN_DRY + " deployDir=" + DEPLOY_DIR);
  while (true) {
    await tick();
    await sleep(TICK);
  }
}
