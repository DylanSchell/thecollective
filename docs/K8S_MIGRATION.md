# Migrating the Collective to the k3s cluster

> Status: **in progress.** The image now **builds and pushes** to the Forgejo
> registry from the home-network k3s cluster's Forgejo Actions runner, but the
> platform is **not yet deploy-ready** on k8s — the code still needs adapting
> to the new runtime. This doc tracks that migration. The **cluster-side**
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

## First bring-up: landmines to watch (from the compose stack)

These are the things most likely to bite when we first run the image on k8s.
Facts verified 2026-12-08 from `docker-compose.yml`, `packages/config/src/index.ts`,
and the live OMV llama-swap aggregator.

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
- `GIT_HOST_BASE_URL: http://forgejo.schell.io:3001` — k8s should use
  `https://forgejo.schell.io` (no port).
- `COLLECTIVE_DEPLOY_DIR` host mount — **moot** (deploy-runner dropped; Flux
  owns the deploy lane).

## Next steps

1. **Adapt the code to the k8s runtime.** The image builds but isn't
   deploy-ready: the `Dockerfile` and entrypoint assume docker-compose
   conventions (e.g. the API + a separate `agents` scheduler container, a
   SQLite volume at `/data`, `host.docker.internal` to reach an LLM). On k8s
   these become separate workloads / a PVC / a Service.
2. **`thecollective-gitops` repo** + Flux `GitRepository`/`Kustomization` for
   app deploys (plan A2). The Collective's apps deploy via Flux from a **separate
   gitops repo**, never the home-network `cluster/` tree.
3. **Model ↔ persona mapping** redesign (plan A3): the LLM endpoint is the OMV
   **llama-swap aggregator** (`https://llama-swap.schell.io`), plus a simpler
   model↔persona mapping (Dylan rotates models).

## Context

This is part of transplanting the Collective (currently self-hosted via docker
compose on the MacStudio) to the k3s cluster on the Turing Pi. See
`docs/DEPLOYMENT.md` for the current compose-based deployment.
