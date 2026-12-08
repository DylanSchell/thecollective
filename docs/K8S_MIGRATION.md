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

### Container topology (5 services, not 2)

`docker-compose.yml` defines **five** services (plus the `collective-data`
volume), though only `api` + `agents` run by default:

| Service | Profile | Role | k8s concern |
|---|---|---|---|
| `api` | default | Hono API + web UI, port 3000 | the main Deployment/Service |
| `agents` | default | continuous scheduler → `api` | second Deployment, or a CronJob |
| `agent-worker` | `workers` | ephemeral pi-based worker, **per-run** `docker compose run --rm` | needs a Job-per-task model; uses host docker socket via dispatcher |
| `dispatcher` | `dispatcher` | launches `agent-worker` containers | **needs host docker socket** (`/var/run/docker-host.sock`) — won't exist on k8s; must become a Job/controller |
| `deploy-runner` | `deploy-runner` | deterministic deploy watch | **needs host docker socket** + a deploy checkout; the k8s equivalent is Flux (the collective-gitops repo) |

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
- **Junior model change.** The junior role should move off `qwen36-35b` on
  mac-mini-desktop to the **newer qwen4-35b** on that machine, all reached via
  the OMV aggregator. Available ids on OMV: `desktop/splash-qwen4-35b`,
  `studio/qwen4-35b`, `studio/splash-qwen4-35b`. Confirm which is the intended
  junior model before setting `JUNIOR_LLM_MODEL`.
- **Endpoint key = `base_url`.** The per-endpoint concurrency gate keys on
  `base_url` (`MAX_ACTIVE_PER_ENDPOINT`), so putting everyone on the same OMV
  aggregator URL means they all share one endpoint cap. That's fine, but note
  the old design deliberately put devon (llama-swap) and junior (mac-mini)
  on **different** endpoints so they ran in parallel — collapsing onto a single
  OMV URL removes that parallelism unless the aggregator itself is the
  intended single endpoint.

### Other compose-only assumptions to audit

- `extra_hosts: host.docker.internal` (agents/worker reach host services) — no
  k8s equivalent; replaced by the OMV aggregator URL.
- `FORGEJO_TOKENS_FILE` per-identity token mount + `FG_TOKEN` injection —
  becomes a Secret per identity on k8s.
- `GIT_HOST_BASE_URL: http://forgejo.schell.io:3001` — k8s should use
  `https://forgejo.schell.io` (no port).
- `COLLECTIVE_DEPLOY_DIR` / `WORKSPACE_DIR` host mounts — become PVCs.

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
