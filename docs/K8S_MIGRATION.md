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
