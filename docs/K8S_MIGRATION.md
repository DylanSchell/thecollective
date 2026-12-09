# Migrating the Collective to the k3s cluster

> Status: **complete (2026-12-09).** The image **builds and pushes** to the
> Forgejo registry from the home-network k3s cluster's Forgejo Actions runner.
> The docker-compose stack was retired: `docker-compose.yml`, `deploy/`, and
> `collective.sh` were removed from this repo. This doc remains as the migration
> record; current cluster manifests live in `thecollective-gitops`. **All
> six collective apps are live on k8s** — built by CI, deployed by Flux from
> `thecollective-gitops`, served at `*.schell.io` (aircade, public-marketing-site,
> aipedia, news-researcher, booker, horse-tinder). **The platform `api` slice
> is now live on k8s at `https://thecollective.schell.io`** (deployed 2026-12-08)
> — UI + REST + SQLite, git config + per-identity tokens wired via Vault, and
> the **existing DB migrated from the local compose volume** (board shows all
> 516 issues). The **`agents` scheduler is now deployed** (coordination + review
> roles: managerbot/archi/vitruvius). The **dispatcher + agent-worker runtime
> is now a k8s Job controller** — the dispatcher Deployment creates ephemeral
> agent-worker Jobs (no docker socket), and per-identity Forgejo tokens are
> individual k8s Secrets (no identity→token map).
> This doc tracks that migration. The **cluster-side**
> infrastructure (runner, BuildKit daemon, dockerless build mechanics) is
> documented in the **home-network** repo:
> [`docs/k8s-build-handoff.md`](https://git.schell.io/dylan/home-network/src/branch/main/docs/k8s-build-handoff.md)
> and [`docs/k8s-cluster.md`](https://git.schell.io/dylan/home-network/src/branch/main/docs/k8s-cluster.md).

## What's done

The Collective now builds a container image on the k3s cluster's Forgejo
Actions runner and pushes it to the Forgejo registry — no docker daemon in the
job pod, no privileged job pods.

| Piece | Value | Status |
|---|---|---|
| Build workflow | `.forgejo/workflows/docker.yml` | **works** |
| Image | `forgejo.schell.io/thecollective/thecollective` | **pushed** (tags `latest`/`main`/`sha-*`) |
| CI workflow | `.forgejo/workflows/ci.yml` (`runs-on: ubuntu-latest`) | **passes** on the k3s runner |
| Registry creds | Forgejo **org** secrets `REGISTRY_USERNAME` / `REGISTRY_PASSWORD` | set on the `thecollective` org |

### How the image build works (dockerless)

1. The job runs in a k8s pod (`docker.gitea.com/runner-images:ubuntu-*`). No
   docker daemon in the pod.
2. `docker/setup-buildx-action@v4` uses `driver: remote`,
   `endpoint: ${{ env.BUILDKIT_HOST }}` → connects to the cluster's **central
   BuildKit daemon** (injected into every job by the runner's
   `runner.envs.BUILDKIT_HOST`).
3. `docker/build-push-action` builds and pushes (BuildKit pushes directly; no
   local image store, so `load: true` / `docker push` won't work).
4. `docker/login-action` works daemonless (writes creds; buildx hands them to
   BuildKit for push).

BuildKit builds `linux/arm64` (matches the RK3588 cluster nodes).

### Registry credentials

- **`cluster` account is an owner of the `thecollective` org**, so its PAT can
  push to the org's package. (The automatic workflow token can't write
  packages, and a mere collaborator/admin can't push to the owner's package.)
- The creds live at the **org level**, not per-repo, so every repo in the org
  inherits them. Set via:
  `PUT /api/v1/orgs/{org}/actions/secrets/{name}` for `REGISTRY_USERNAME` and
  `REGISTRY_PASSWORD`. Repo-level secrets override org-level ones, so only set
  repo-level to override.
- **The PAT alone is NOT enough.** Verified 2026-12-08 against
  `v2/thecollective/thecollective`: PAT-as-only-credential → `401`, PAT-as-bearer
  → `401`, anonymous → `401`, but `username=cluster` + `password=<PAT>` → `200`.
  The Forgejo registry requires a username even for an org owner, so keep both
  secrets.
- The `cluster` PAT is stored in Vault at `secret/cluster/forgejo-registry`
  (property `dockerconfigjson`). Do **not** commit secret values.

### CI on the k3s runner

`ci.yml` originally ran on `runs-on: self-hosted`, which no runner matched, so
the required `CI / build (pull_request)` check hung. It now runs on
`ubuntu-latest`, which the k3s runner picks up. The job pod image ships
`sh`/`tar`/`tail`/`env`/`node`; bun is installed via `oven-sh/setup-bun`.

### `main` branch protection is temporarily DISABLED

**The PR gate on `main` is removed until the migration completes.** Normally it
should guard the platform's stability, but the platform is not running at all
right now and we're migrating to a new environment — so the gate protects
nothing and only adds friction. Direct pushes to `main` are allowed, with no
required status check and no approvals.

> **Restore the gate after the migration.** Once the platform is running on
> k8s, re-add the `main` branch protection: no direct push, require
> `CI / build (pull_request)`, 1 approval. (The approval must come from a
> non-author owner — e.g. `cluster` or an agent bot — since a PR author can't
> approve their own PR.)

## First bring-up: landmines to watch (historical, from the retired compose stack)

These were the things most likely to bite when the image first ran on k8s.
Facts verified 2026-12-08 from the then-current `docker-compose.yml` (removed
since), `packages/config/src/index.ts`, and the live OMV llama-swap aggregator.

### Container topology (4 services on k8s; deploy-runner is dropped)

`docker-compose.yml` defines **five** services (plus the `collective-data`
volume), though only `api` + `agents` run by default:

| Service | Profile | Role | k8s concern |
|---|---|---|---|
| `api` | default | Hono API + web UI, port 3000 | the main Deployment/Service |
| `agents` | default | continuous scheduler → `api` | second Deployment, or a CronJob |
| `agent-worker` | `workers` | ephemeral pi-based worker, **per-run** `docker compose run --rm` | needs a Job-per-task model; uses host docker socket via dispatcher |
| `dispatcher` | `dispatcher` | launches `agent-worker` containers | **needs host docker socket** (`/var/run/docker-host.sock`) — won't exist on k8s; must become a Job/controller |
| `deploy-runner` | `deploy-runner` | deterministic deploy watch | **DROPPED (decided 2026-12-08)** — its deploy job is handled by Flux |

**`deploy-runner` is dropped entirely (decided 2026-12-08).** Its whole job —
watch releases in `deploying`, run the guarded runbook, rebuild via host
docker — is exactly what Flux does declaratively via `thecollective-gitops`
(plan A2). No k8s equivalent is needed; the platform's deploy lane becomes
Flux. This also removes the last host-docker-socket dependency from the
long-running services (only the dispatcher still needs one, to spawn workers).

The `api`/`agents` split is the easy part. The **dispatcher + agent-worker**
combo is the hard part — it spawns ephemeral workers via `docker compose run`
on the host daemon, which is a fundamentally different model from k8s Jobs.
This is likely the largest chunk of runtime adaptation.

### Agent runtime → k8s primitives (scaling design)

The compose stack has **two** distinct agent execution paths, and they map to
k8s differently:

| Runtime | What it is | Compose | k8s primitive | Scaling unit |
|---|---|---|---|---|
| **`agents` scheduler** | coordination + review roles (managerbot, archi, vitruvius). A long-running loop: peek fingerprint, run a pi cycle per identity on a `TICK_MS`/`COOLDOWN_MS` schedule. | one container, runs 3 identities sequentially | **Deployment** (or CronJob if we want per-tick scheduling). The in-process loop keeps its own timing/cooldown state, so a Deployment is the faithful port. | fixed, small (3 identities) |
| **`dispatcher`** | execution-role launcher. Polls `/api/dispatch/pending`, claims ONE item, spawns an `agent-worker` per identity. | one container + host docker | **controller** (a Deployment that watches the pending queue and creates Jobs) | 1 dispatcher; concurrency = Jobs it creates |
| **`agent-worker`** | the actual per-task pi worker (developer/junior/support/architect execution + review/rework). Ephemeral, per-run. | `docker compose run --rm` | **Job** (one per dispatched item) | per-identity concurrency = number of Jobs |

**Key insight:** the `agent-worker` is already *almost* a k8s Job — it's
transient, one-shot, container-local workspace, and torn down on exit. The
only reason it's not already a Job is that the **dispatcher** creates it via
`docker compose run` instead of a k8s Job API call. The dispatcher's
`launch()` (spawn docker → set `WORKSPACE_REPO`/`ISSUE_ID`/`REVIEW_PR`/
`FG_TOKEN`/endpoint-stamp envs) maps to creating a Job with those as env
vars. Its `claim()` step and the endpoint gate are API-side logic that stays
as-is.

**Concurrency controls map to:**

| Compose | k8s | Notes |
|---|---|---|
| `MAX_ACTIVE_PER_ENDPOINT` (default 1) | **Job count per endpoint** — the dispatcher's endpoint gate, or a label-selector count. This is the real scaling knob. | Per-endpoint cap; the API's connect gate is authoritative. |
| `MAX_ACTIVE_AGENTS` (global cap, default 2) | **`maxConcurrentJobs` / a count** | Only honored when > 0. |
| per-endpoint serialization (Spec 05) | keep in the API (sessions) — it's about LLM endpoint contention, not pod count | The dispatcher already mirrors this. |

**Open design questions (defer to runtime-adaptation phase):**

1. **Does the dispatcher become a k8s controller** (a Deployment that
   creates Jobs via the API/SDK) — the most faithful port — or do we replace
   the poll-and-spawn loop with a **queue + worker** pattern (e.g. a k8s Job
   queue like `jobset`/`kueue`, or the API enqueues and a Job-creator
   controller drains it)?
2. **How do we bound concurrency?** Per-endpoint caps are the natural unit
   (they map to LLM contention, which is the real bottleneck). But on a
   single aggregator endpoint (see LLM routing above) the per-endpoint cap
   becomes a single global cap — the same deferral as the model↔persona
   redesign.
3. **Job lifecycle:** the 30-min no-tokens watchdog (stalled kill) and the
   operator-kill cooldown are currently docker-`kill` based. On k8s these
   become Job deletion / `ttlSecondsAfterFinished` / a kill annotation the
   controller watches.
4. **`agents` scheduler vs `dispatcher` overlap.** Both drive pi cycles. In
   the compose model the scheduler handles coordination/review roles and the
   dispatcher handles execution roles. On k8s we could keep both as-is, or
   unify them — but that's a bigger refactor, so probably keep the split
   initially.

**Recommendation:** keep the faithful port (dispatcher as a controller
creating Jobs, `agent-worker` as a Job, `agents` as a Deployment), defer
concurrency design (Q3) until the platform is running. The per-endpoint cap
stays the natural scaling unit.

### Do agent workers build docker images?

**The agents are pi agents and have the full standard toolset (edit, bash,
etc.), so they *can* run `docker`.** The docker CLI is baked into the image
(`Dockerfile`: static docker client + compose plugin). So the question is not
"can they" — it's **whether a worker can reach a daemon**.

**Verified from `docker-compose.yml` (2026-12-08): only the dispatcher and
(now-dropped) deploy-runner mount the host docker socket.** The
`agent-worker` does **not** — the compose comment is explicit: *"no ports; no
docker socket"*. The old `devops-worker` service (which had socket access) was
removed 2025-08. So today:

- The `agent-worker` has the docker **CLI** but **no reachable daemon** —
  `docker build` would fail (`cannot connect to the Docker daemon`). It is
  structurally unable to build an image.
- The **dispatcher** has the socket, but only uses it to spawn workers
  (`docker compose run`), not to build.
- The **deploy lane** builds images — `trigger_deploy` → `deploy-runner` in
  compose, **Flux** on k8s (builds from git via the BuildKit path).

So in the current compose model, **no agent builds an image**. The pipeline
is: agent writes code → `submit_change` (PR) → merge → deploy lane builds the
image. Agents are deliberately sandboxed away from the docker socket.

**Image building belongs to CI (decided 2026-12-08).** This is the clean
framing and matches what's already built: the `.forgejo/workflows/docker.yml`
workflow builds the image on push to `main` (via the k3s runner's central
BuildKit) and pushes to `forgejo.schell.io/thecollective/thecollective`.
The deploy-runner's self-deploy path (`compose build api + registry push`) was
the old way of doing exactly this — and it's now redundant with CI + Flux.

So the pipeline maps cleanly:

1. **Agent** writes code → `submit_change` (PR) → review → merge.
2. **CI** (Forgejo Actions + central BuildKit) builds the image on merge to
   `main` and pushes to the registry. *(Already working — the docker.yml gate.)*
3. **Flux** (via `thecollective-gitops`) sees the new image and rolls it out.

**Migration decision: keep agents sandboxed from the builder.** Don't mount a
docker socket (or a BuildKit endpoint) into `agent-worker` Jobs. If an agent
needs to build/test an image locally in its workspace, that's a **separate,
deliberate** decision (e.g. a dind sidecar or a remote BuildKit endpoint in a
Job) — not something to do by default. The deploy lane stays Flux.

**Consequence:** no agent worker needs a docker socket or BuildKit access.
The dispatcher's only docker need was spawning workers (`docker compose
run`) — on k8s that becomes creating a Job, so the host-docker-socket
dependency disappears from the agent path. Only the deploy lane talks to a
builder, and that's Flux.

### App repos (aircade, booker, …) have NO image build in CI — gap to close

Verified 2026-12-08 by inspecting every collective-managed app workspace
(`data/workspace/<app>`):

| App | CI workflow | Image build in CI? |
|---|---|---|
| `aircade` | `.forgejo/workflows/ci.yml` (test/build) | **no** |
| `aipedia` | `.forgejo/workflows/ci.yml` (typecheck/lint/test) | **no** |
| `public-marketing-site` | `.forgejo/workflows/ci.yml` (build) | **no** |
| `booker` | none | **no** |
| `horse-tinder` | none | **no** |
| `news-researcher` | none | **no** |

**All app CI is test/build only — none builds an image.** Today the app images
are built at **deploy time by the deploy-runner** (`docker build -t
thecollective/<repo>:local` from the deploy checkout, then `compose up` on the
host). They are run as local containers, never pulled from a registry.

**DECIDED 2026-12-08: image build moves to CI, on merge to `main`.** Each
repo gets a `.forgejo/workflows/docker.yml` that builds the image via the
central BuildKit and pushes to `forgejo.schell.io/thecollective/<app>` on
push to `main` (same as the collective's own `docker.yml`). No image is built
at deploy time anymore — Flux deploys the CI-built image.

So per app repo the migration work is:
1. Add `.forgejo/workflows/docker.yml` (build via BuildKit → push to
   `forgejo.schell.io/thecollective/<app>`, tags `latest`/`main`/`sha-*`).
2. Switch the existing `ci.yml` from `runs-on: self-hosted` to
   `ubuntu-latest` (aircade, aipedia, public-marketing-site currently use
   `self-hosted`, which the k3s runner doesn't match).
3. Add the registry creds — the `thecollective` org already has
   `REGISTRY_USERNAME`/`REGISTRY_PASSWORD` as **org secrets**, so every org
   repo inherits them. No per-repo secrets needed.
4. Flux deploys the pushed image via `thecollective-gitops`.

This is per-app work, not cluster work — likely the bulk of the app-migration
effort.

**aircade (first app done, 2026-12-08):** `docker.yml` added + `ci.yml` →
`ubuntu-latest`, pushed to `main` (branch unprotected). The image builds and
pushes to `forgejo.schell.io/thecollective/aircade` (verified, run 1244).

> **Known issue for the Collective to fix (not a migration blocker):** aircade's
> CI unit-test step (`bun run test:unit`) fails on the k3s runner with
> `TypeError: undefined is not an object (evaluating 'window.location.origin')`
> in `src/lib/scoreCard.ts:84` (`resolveUrl`). The code guards with
> `typeof window !== 'undefined'`, and the test passes locally (bun 1.4.5,
> `window` undefined), so this is an environment-specific test issue — likely
> the runner-image job env exposing a `window` global that lacks `location`.
> The image build is unaffected; this is a unit-test-env bug for the Collective
> agents to fix. (It didn't surface before because aircade's CI ran on
> `self-hosted`, which no runner matched.)

> **Known issue for the Collective to fix (not a migration blocker):** aipedia's
> article endpoint has **no in-flight deduplication** — concurrent requests for
> an uncached slug each fire their own LLM generation (cache-miss stampede).
> Observed 2026-12-08: navigating to `eiffel-tower` spawned 3+ identical
> generation requests (same prompt, input 286/cache 256) that landed on the
> desktop llama-swap, serialized by splash and completing ~60s apart. It also
> causes the intermittent "Generating this article hit a problem" client error
> (the first requests are slow; the client fetch `.catch()` fires). Fix: add a
> per-slug singleflight so concurrent requests await the same in-flight
> generation instead of each calling the LLM. Not a migration blocker — the
> article renders once cached — but it wastes LLM resources during migration.

### Database & configuration (SQLite, not a service)

- The DB is a **single SQLite file** at `DSH_DB` (`/data/thecollective.db` in
  compose) on a volume — no separate DB service. On k8s that's a PVC.
- **`bun:sqlite`** is built into bun 1.4 (no `node:sqlite`), so no extra deps.
- Config lives in two places:
  - **`agent_config` table** (role/global rows) — the highest-precedence source.
    **The current `data/thecollective.db` has NO `agent_config` table yet**
    (older schema), so on first boot it will seed the junior row from
    `JUNIOR_LLM_*` env (or the built-in defaults) — see below.
  - **env vars** (`LLM_MODEL`, `LLM_BASE_URL`, `JUNIOR_LLM_*`, …) and the
    built-in defaults.
- Resolution chain (highest → lowest): **role row → global row → env → built-in**.
  So a Settings-UI edit (writes a role row) will override env vars. If we set
  the model via env, be aware a future role row overrides it.

### LLM model routing — the swapping trap

The OMV **llama-swap aggregator** (`https://llama-swap.schell.io`) prefixes
**every** model id with its peer name (`studio/`, `desktop/`, `server/`,
`deepseek/`, `anthropic/`). **The Collective's code uses bare model ids** and
its built-in endpoints point at local hosts, so they will NOT resolve on OMV:

| Config | Current built-in value | Problem on OMV |
|---|---|---|
| `BUILTIN_MODEL` | `deepseek-v4-flash-0731` | OMV id is **`studio/deepseek-v4-flash-0731`** |
| `BUILTIN_BASE_URL` | `http://host.docker.internal:8080` | compose-only; must become `https://llama-swap.schell.io` |
| `JUNIOR_DEFAULT_MODEL` | `qwen36-35b` | OMV id is **`desktop/qwen36-35b`** (or the newer `desktop/splash-qwen4-35b`) |
| `JUNIOR_DEFAULT_BASE_URL` | `http://mac-mini-desktop.local:8080` | must become `https://llama-swap.schell.io` |

- **Model swapping is the real risk.** The main model should stay
  `deepseek-v4-flash-0731` (the model this session uses) — i.e. **
  `studio/deepseek-v4-flash-0731`** on OMV. If the platform selects any other
  model, llama-swap has to **unload/reload** the resident model on the host,
  which slows everything down dramatically. Keep the persona→model mapping
  pinned to exactly this id.
- **Junior model change (DECIDED 2026-12-08).** The junior role moves off
  `qwen36-35b` on mac-mini-desktop to **`desktop/splash-qwen4-35b`** — the
  newer qwen4-35b on that machine, reached via the OMV aggregator. Set
  `JUNIOR_LLM_MODEL=desktop/splash-qwen4-35b` and
  `JUNIOR_LLM_BASE_URL=https://llama-swap.schell.io`.
- **Endpoint key = `base_url`.** The per-endpoint concurrency gate keys on
  `base_url` (`MAX_ACTIVE_PER_ENDPOINT`), so putting everyone on the same OMV
  aggregator URL means they all share one endpoint cap. This is a known
  **tradeoff, deferred** (2026-12-08): the old design's per-identity endpoints
  weren't right, and we'll redesign the model↔persona mapping (A3) later. For
  now, all identities route through the single OMV aggregator and share one
  cap.

### Workspace model — ephemeral, NOT a shared checkout (good news)

Verified from `docker-compose.yml` + `apps/workers/agent-entrypoint.sh`
(2026-12-08).

1. **Execution-agent workspaces (`agent-worker`) are per-run, container-local,
   ephemeral.** The compose file is explicit: *"no /workspace volume. Every run
   gets a FRESH container-local workspace."* The entrypoint clones
   `WORKSPACE_REPO` into `/workspace/<repo>` each run, pristinely resets it
   (fetch + checkout -f main + reset --hard + clean -fdx + prune stale
   branches), and it is torn down with the container. Workspaces are never
   shared between agents/runs. The `data/workspace` dir on the host is a
   **leftover** from an older model — `WORKSPACE_HOST_DIR` is referenced
   nowhere in code.
   - **k8s: trivial.** A Job with an `emptyDir` at `/workspace` (or none at
     all — the entrypoint does `mkdir -p $WORKSPACE_DIR`). No PVC. The agent
     workspace is genuinely stateless.
2. **`deploy-runner`'s project checkouts are moot** — that service is
   **dropped** (its deploy job moves to Flux via `thecollective-gitops`). So
   there is no persistent workspace checkout to carry over at all.

**The real migration concern is not a volume — it's the dispatcher.** It
spawns workers via `docker compose run` on the host docker daemon. On k8s that
becomes "create a k8s Job," an architectural change (see the container
topology table above). That's the design work, not a storage problem.

### Other compose-only assumptions to audit

- `extra_hosts: host.docker.internal` (agents/worker reach host services) — no
  k8s equivalent; replaced by the OMV aggregator URL.
- `FORGEJO_TOKENS_FILE` per-identity token mount + `FG_TOKEN` injection —
  becomes a Secret per identity on k8s.
- `GIT_HOST_BASE_URL: https://forgejo.schell.io` — Forgejo moved off plain
  HTTP `:3001` to HTTPS on the default port; compose and k8s both use the
  HTTPS base.
- `COLLECTIVE_DEPLOY_DIR` host mount — **moot** (deploy-runner dropped; Flux
  owns the deploy lane).

## Next steps

**Status of the plan (2026-12-08):** items 2 & 3 are **DONE** (all six apps
built by CI + deployed by Flux via `thecollective-gitops`). Item 4
(model↔persona) is **deferred** by decision. **Item 1 (the platform itself) is
next** — this is the actual goal of the migration.

### 1. Deploy the platform's `api` slice first — **DONE (2026-12-08)**

The platform image already builds + pushes
(`forgejo.schell.io/thecollective/thecollective`). The `api`
(UI + REST + SQLite) is now running on k8s as a vertical slice at
`https://thecollective.schell.io` (deployed by Flux via
`thecollective-gitops/apps/thecollective`), deferring the hard parts
(dispatcher/agent-worker). Done:

1. Add a `thecollective` app to `thecollective-gitops` (mirror the aircade
   pattern): `api` Deployment + a **PVC for the SQLite DB** (`/data`, via
   `DSH_DB`), Service, Ingress, and a `forgejo-registry` ExternalSecret for the
   imagePullSecret.
2. env config on the Deployment:
   - `LLM_BASE_URL=https://llama-swap.schell.io/v1`,
     `LLM_MODEL=desktop/splash-qwen4-35b` (keeps studio free during migration)
   - `GIT_HOST_KIND=forgejo`, `GIT_HOST_BASE_URL=https://forgejo.schell.io`,
     `GIT_HOST_DEFAULT_OWNER=thecollective`, `GIT_HOST_TOKEN`
   - `FORGEJO_TOKENS_FILE` — the per-identity token map becomes a Secret
   - `WEB_DIST=/app/apps/web/dist`, `PORT=3000`
3. Wire it through Flux (add `apps/thecollective` to the gitops root
   kustomization), verify the API + UI come up and the DB seeds on first boot.
   **Verified live**: seed ran (`users/channels/ideas/issues`), UI serves at `/`,
   cert issued (`thecollective-tls`), external HTTPS `200`.
4. **Then** the `agents` scheduler (a Deployment, simpler) — gets the platform
   working the backlog once the API is up. **DONE (2026-12-08)** — deployed as a
   separate Deployment (`thecollective-agents`) in the same app/namespace,
   sharing the image but running `@collective/agents`. Verified it connects to
   the api (`DSH_API=http://thecollective:3000`) and ticks. **Note:** the
   scheduler only drives coordination/review roles and writes specs for
   **spec-less** todos; a **spec'd** todo (e.g. #430, junior-ranked) needs the
   **dispatcher** to spawn a coding worker. The scheduler's board-event SSE
   stream dropped once at startup (`ECONNRESET`) and fell back to timer-only
   (60s latency on board changes) — graceful, not fatal.

**Landmines hit (fixed 2026-12-08):**

- **`/run/secrets` collides with the kubelet's SA-token mount.** The kubelet
  always mounts the service-account token at
  `/var/run/secrets/kubernetes.io/serviceaccount`, and on Debian `/var/run` →
  `/run`. Mounting the `forgejo-tokens` Secret at `/run/secrets` made that path
  a read-only mount, so kubelet failed at OCI init with `EROFS` while creating
  the SA-token mountpoint. **`/run/secrets` is a docker-compose convention — do
  not use it on k8s.** The token map is now mounted at `/etc/forgejo`
  (`FORGEJO_TOKENS_FILE=/etc/forgejo/forgejo-tokens.json`).
- **RWO PVC + `kubectl rollout restart` contention.** A rolling restart while
  the old pod still held the RWO Longhorn volume left the new pod stuck
  `ContainerCreating` (Waiting for detach); delete the stale pod to free the
  volume. The API is single-replica (RWO), so avoid overlapping restarts.

**Vault paths created for the API (2026-12-08):**

- `secret/cluster/forgejo-git-token` — property `token` (the `cluster` PAT,
  used as `GIT_HOST_TOKEN`).
- `secret/cluster/forgejo-agent-tokens` — property `tokens` (the per-identity
  Forgejo token map, mounted as `FORGEJO_TOKENS_FILE`).

### DB migrated from the local compose volume (2026-12-08)

The board was empty because the k8s `api` seeded a fresh DB on first boot. The
real DB was migrated from the local `thecollective_collective-data` compose
volume into the k8s PVC (`collective-data`, grown to **5Gi**):

- **~807MB** SQLite, `DSH_DB=/data/thecollective.db`. **VACUUM did NOT shrink it**
  (genuinely ~807MB).
- Data present: 13 users, 516 issues, 830 messages, 8 projects, 269 releases,
  `agent_config` 11 rows.
- The compose stack was stopped and its DB was WAL-checkpointed (`.db-wal` = 0),
  so a straight file copy is consistent.
- **`agent_config` rewritten for the OMV runtime (decided 2026-12-08):**
  **during migration the Collective uses only `desktop/splash-qwen4-35b`.** All
  role-row `provider`/`model`/`base_url`/`api_key` overrides were cleared (set
  NULL) so every role inherits the global `*` row, which was pinned to
  `provider=llama-swap`, `model=desktop/splash-qwen4-35b`,
  `base_url=https://llama-swap.schell.io/v1`. (The old rows pinned bare ids like
  `qwen38-flash-next` that don't resolve on the OMV aggregator; `junior` also
  had a stale LAN base_url. The per-role model↔persona mapping is still deferred
  — A3.)
- Migration mechanics: `kubectl scale` the api to 0, run a temp pod mounting
  the PVC, remove the fresh DB files, `kubectl cp` the DB in, delete the temp
  pod, scale back to 1. Seed skips (users exist). Verified live: board shows the
  516 issues; `/api/projects` and `/api/issues` return the migrated rows.

### 2. Dispatcher → k8s Job controller — **DONE (2026-12-08)**

The dispatcher is now a native k8s Job controller (a Deployment) that creates
`agent-worker` Jobs instead of `docker compose run`. No docker socket anywhere.
Verified live: a worker Job for issue #430 ran the pi agent (identity `rex`,
endpoint OMV `desktop/splash-qwen4-35b`, workspace cloned, traces exported).

**Design decisions made:**
- **Native controller**: the dispatcher Deployment creates Jobs via the k8s API
  (`@kubernetes/client-node`), with a ServiceAccount + Role (create/get/list/
  delete jobs). Decision logic (`selectEligible`/`pickRotated`/`endpointCapacity`/
  `claim`) is unchanged — only the docker launch/kill/list swapped to Job ops.
- **Per-identity token Secrets (no map)**: the `FORGEJO_TOKENS_FILE` map is
  gone. Each identity's token is its own k8s Secret (`forgejo-token-<localpart>`)
  from Vault (`secret/cluster/forgejo-token/<localpart>`). The worker Job
  references ONLY its own Secret via `FG_TOKEN` secretKeyRef. The API's
  `actorGit` reads `FORGEJO_TOKENS_DIR/<localpart>` (per-identity files mounted
  as a projected volume). `gitOpsFromTokensFile`/`identityToken` removed.

**Pitfalls hit (fixed):**
- `@kubernetes/client-node` HTTP client doesn't trust the in-cluster k3s CA under
  bun → set `NODE_EXTRA_CA_CERTS=/var/run/secrets/kubernetes.io/serviceaccount/ca.crt`.
- k8s label values can't contain `@`/`/` → put identity email + endpoint URL in Job
  **annotations**; labels carry sanitized values (identity local-part).
- A failed Job (backoffLimit 0) has no `completionTime`, so it counted as
  "running" → also exclude the `Failed` condition from the running count.
- Worker git URLs hardcoded `http://`; k8s Forgejo is `https://` (port 80
  redirects to `/#/404`) → derive the scheme from `GIT_HOST_BASE_URL` in the
  entrypoint.
- `imagePullPolicy: Always` on api/agents/dispatcher AND the worker Jobs, so the
  moving `:main` tag is re-pulled (the nodes cache `:main` otherwise).

**Known behavior (same as compose):** a worker that crashes leaves its API
session active until expiry, so the endpoint stays busy and the identity won't
be re-dispatched until the session idles. Not a k8s issue.

### 3. Model ↔ persona mapping redesign (plan A3, deferred)

LLM endpoint is the OMV aggregator; simpler model↔persona mapping (Dylan
rotates models). Deferred until the platform is running.

## Project host-port / env-var retirement (2026-12-09)

The dashboard project editor's `deploy_port` + `env_vars` fields were compose-era
host-port assignments. They are meaningless on k8s (each app is its own
Deployment/Service) and every live setting was validated against
`thecollective-gitops` + the app image defaults:

| Project | DB port | Flux/image port | DB env vars → Flux/image |
| --- | --- | --- | --- |
| Public marketing site | 8081 | **80** | — (nginx image) |
| Aircade | 8084 | **80** | — (nginx image) |
| AIPedia | 8085 | **80** | `PORT=80` → image `ENV PORT=80`; LLM vars → Flux overrides; `CACHE_DIR` → image default `/cache` + volume |
| Horse Tinder | 8086 | **8086** | `PORT=8086` → image `ENV PORT=8086` |
| News researcher | 8087 | **8087** | `PORT`/`HOST` → app defaults; LLM vars → Flux overrides; `LLM_TIMEOUT_MS` → Flux env; `CACHE_DIR`/`CACHE_TTL_MS` → app defaults + volume |
| Booker | 8088 | **8082** | — (image `ENV PORT=8082`) |
| The Collective | — | **3000** | Flux env (`PORT=3000`) |

So no host-port setting survives. The columns (`deploy_port`, `env_vars`) are
dropped on the next API migration (`DROP_COLUMN_SQL`), and the dashboard
project-config editor is gone. Workloads use their stack's default port.

## Known issues (Collective tasks, not migration blockers)

- **aircade CI unit test** fails on the k3s runner (`scoreCard.ts:84`
  `window.location.origin`).
- **aipedia cache-miss stampede** — article endpoint has no in-flight dedup;
  concurrent requests for an uncached slug each fire an LLM generation.

## How to reach the infra (for a fresh session)

- k3s: `kubectl --kubeconfig ~/.kube/config-k3s` from macstudio.
- Flux source for the apps: `thecollective-gitops` repo
  (`ssh://dylan@git.schell.io:2222/thecollective/thecollective-gitops.git`), wired
  into Flux via `cluster/apps/thecollective/` in the home-network repo.
- Registry creds: `thecollective` **org** secrets
  `REGISTRY_USERNAME`/`REGISTRY_PASSWORD` (inherited by all org repos).
- LLM: `https://llama-swap.schell.io/v1`, model `desktop/splash-qwen4-35b`.
- After changing the gitops repo, force Flux reconcile:
  `kubectl annotate gitrepository -n thecollective-gitops thecollective-gitops fluxcd.io/reconcile-at="$(date -u +%Y-%m-%dT%H:%M:%SZ)" --overwrite`
  then the same on the `thecollective-gitops` Kustomization.

## Context

This doc records transplanting the Collective from the MacStudio docker-compose
stack to the k3s cluster on the Turing Pi. The compose stack is retired; current
manifests live in `thecollective-gitops`, and this file remains the migration
record.
