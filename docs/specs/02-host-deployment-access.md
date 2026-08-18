# Spec 02 — Host deployment access for the devops role (second docker socket)

> Status: **Draft** · Area: runtime/deployment · Owner: platform
> Companion to [Spec 01](01-in-stack-agent-runtime.md) — the devops worker builds on
> the in-stack worker with one extra capability: the host docker socket.

## Problem

Deploy/release work (building images, running/updating containers for external
projects, release verification) currently requires running the agent **on the host** —
the Collective inside docker cannot influence host docker at all. The special case of
redeploying the Collective itself is the hairiest: the API container cannot rebuild and
recreate its own container, so it has been manual. The devops role (#35) exists in the
RBAC but has no execution path that can actually touch deployments.

## Goals

- **This is the core problem of the "inside agent"** (Spec 01): every role is just pi in
  an ephemeral container — **except** the roles that need the host docker socket for
  special operations such as deployments. The devops agent runs inside the stack (like
  every other agent) yet can manage **host** docker for external projects: build/run/
  update containers, verify releases over HTTP, stop failed ones.
- A **guarded, documented self-redeploy flow** for the Collective itself: pull new
  code → build → pre-flight check → recreate only `thecollective-api` → verify →
  rollback on failure.
- Enforcement that **no other role/worker ever gets host docker** (compose-level
  isolation + a devops-only capability).
- Full audit trail: every deploy action is logged (activity + management channel) and
  tracked as a board issue.

## Non-goals

- Production cluster management (k8s, remote hosts) — single self-hosted host.
- Secret management — env-only credentials, no registry logins baked in.
- Granting the API container itself host docker (the API stays unprivileged; deploy
  execution lives in the devops worker).

## Design

### New compose service: `devops-worker`

Same worker image as Spec 01, plus:

```yaml
  devops-worker:
    build: .
    image: thecollective:latest
    container_name: thecollective-devops-worker
    restart: unless-stopped
    depends_on: [api]
    profiles: ["devops"]          # opt-in; default deployments unaffected
    extra_hosts: ["host.docker.internal:host-gateway"]
    environment:
      DSH_API: http://api:3000
      WORKSPACE_DIR: /workspace
      PI_PROJECT_DIR: /workspace
      CONTEXT_MODE_PROJECT_DIR: /workspace
      PI_APPROVE: "1"
      # model resolution identical to Spec 01 (role config -> global -> env -> built-in)
      LLM_BASE_URL: ${LLM_BASE_URL:-http://host.docker.internal:8080/v1}
      LLM_MODEL: ${LLM_MODEL:-deepseek-v4-flash-0731}
      PI_PROVIDER: ${PI_PROVIDER:-llama-swap}
      PI_MODEL: ${PI_MODEL:-}
      PI_API_KEY: ${PI_API_KEY:-}
      GIT_HOST_KIND: ${GIT_HOST_KIND:-}
      GIT_HOST_BASE_URL: ${GIT_HOST_BASE_URL:-}
      GIT_HOST_DEFAULT_OWNER: ${GIT_HOST_DEFAULT_OWNER:-}
      GIT_HOST_TOKEN: ${GIT_HOST_TOKEN:-}
      # host docker — the ONLY service with this
      DOCKER_HOST: unix:///var/run/docker-host.sock
      # self-redeploy context
      COLLECTIVE_DEPLOY_DIR: /deploy/thecollective
    volumes:
      - ${WORKSPACE_HOST_DIR:-./data/workspace}:/workspace
      - pi-config:/root/.pi
      # THE second socket: host daemon, mounted as a *separate* socket file
      - /var/run/docker.sock:/var/run/docker-host.sock
      # deploy checkout of the collective's own repo (for self-redeploy)
      - ${COLLECTIVE_DEPLOY_HOST_DIR:-.}:/deploy/thecollective:ro
    # no ports exposed
```

Dockerfile addition (in addition to Spec 01's `pi` install):

```dockerfile
# docker CLI only (talks to the host daemon via the mounted socket)
RUN apt-get update && apt-get install -y --no-install-recommends docker.io \
    && rm -rf /var/lib/apt/lists/*
```

### Why a *second* socket path

The worker mounts the host socket at a **different path** (`/var/run/docker-host.sock`)
than the daemon's default, and sets `DOCKER_HOST` explicitly. This makes it
impossible to accidentally treat the container-local docker (the `docker_dind`
service in this deployment) as host docker, and keeps the intent visible in
`docker inspect` / `ps`.

### Role + capability enforcement (two layers)

1. **Container layer (primary)**: only `devops-worker` mounts the host socket.
   Developer/architect/docs/marketing workers (Spec 01) have no docker at all. A
   misbehaving devops agent can only hurt what host docker can do — never other agents.
2. **Tool layer**: a new Collective tool `record_deploy` (and optionally a future
   `run_deploy`) gated by a new capability `deploy.run`, granted to **devops only**.
   The API stays unprivileged; the tool records intent + result for the audit trail and
   the devops agent executes docker via its own local bash in the worker.

### Guardrails in the worker

- **Protected containers**: a wrapper script `/usr/local/bin/docker-deploy` wraps
  `docker` and refuses operations targeting `thecollective-api`,
  `thecollective-agents`, `runner`, `docker_dind` — except through the explicit
  self-redeploy flow below. (Simple name-filter + `docker ps --filter` preflight.)
- **Role prompt** (agentkit, already merged with #35): never touch infrastructure you
  were not asked to manage; report container name, image, URL after every deployment.
- **Audit**: every deploy step posts a status message to `#management` and calls
  `record_deploy`; the dashboard activity feed shows it immediately.
- **Serialization**: devops runs are one-at-a-time (compose `deploy.replicas: 1` +
  the supervisor/on-demand flow), matching the "agents run sequentially" principle.

### Self-redeploy of the Collective (the special case)

Because the worker is a **separate container**, recreating `thecollective-api` does
not kill the deployer. Documented runbook (`docs/DEPLOYMENT.md`, `scripts/redeploy-collective.sh`):

1. **Fetch**: in `/deploy/thecollective` (read-only checkout — see open questions):
   `git fetch origin && git reset --hard origin/main`.
2. **Build**: `docker compose build api` → new `thecollective:latest`; the running
   containers keep the old image.
3. **Pre-flight**: run the new image once with a throwaway name + `--entrypoint`
   health probe (`/health` + web bundle) against a scratch DB; abort on failure.
4. **Switch**: `docker compose up -d api` — recreates only the API service; the
   worker, agents, runner, and data volume are untouched.
5. **Verify**: `curl /health` + web UI asset hash + a tool-call round-trip.
6. **Rollback**: on failure, `docker compose up -d --no-recreate api` with the
   previous image tag (tag images `thecollective:<sha>` before switching; keep the
   last two tags).

Never: `docker compose down`, volume deletion, or recreating `devops-worker` in the
same step as the API.

### Deployment of external projects (the normal case)

Same as issue #18's flow, but from inside the worker: the agent builds/run the project
image with `DOCKER_HOST` pointing at the host socket, uses the project workspace for
the Dockerfile/nginx config, opens PRs via `open_pr`, and tracks the deploy as a
board issue (devops pending work: `in_progress` + `review` issues). The marketing
site (:8081) is the reference case; the guardrail from issue #18 still applies.

## Security analysis

- Mounting a docker socket is **equivalent to root on the host**. This is acceptable
  for a single-tenant self-hosted box, contained to one opt-in profile, and mitigated
  by: protected-name wrapper, audit trail, role prompt, serialization, and (optional)
  read-only root fs + `cap_drop` hardening.
- Alternatives considered (open questions): docker context with TLS/SSH to the host
  daemon, a tiny host-side deploy API that the worker calls (narrower than a raw
  socket), or remote docker contexts — all reduce blast radius but add moving parts;
  v1 ships the socket with the guardrails above.

## Rollout

1. Land the devops role + worker pieces; add the `devops` profile to compose.
2. Dry-run outside: run the documented self-redeploy runbook **manually on the host**
   once to validate step 3/6 (pre-flight + rollback).
3. First in-stack deploy: the devops agent redeploys the **marketing site** from inside
   the worker (matches the proven #18 flow).
4. Only then attempt a Collective self-redeploy via the agent, with the human watching
   the runbook.

## Testing

- Socket isolation: assert `devops-worker` can `docker ps` (host) while
  `agent-worker` cannot (`docker` absent / no socket).
- Guardrail unit test: `docker-deploy` wrapper rejects protected container names.
- Self-redeploy rehearsal in a **staging compose copy** (separate project name, scratch
  data volume) — scripted: fetch → build → switch → verify → rollback.
- CI: compose config validation (`docker compose config`) for both profiles.

## Open questions

- Read-only deploy checkout vs a writable one (git reset needs write; prefer a
  dedicated writable clone at `/deploy`, not the host repo bind-mounted :ro).
- Tagging/retention policy for `thecollective:<sha>` images.
- Whether `run_deploy` should become a real server-side tool (API → worker control
  channel) in v2, vs the v1 "local bash + audit tool" model.
- Registry/private-image auth if a project needs it.

## Related

- [Spec 01 — In-stack agent runtime](01-in-stack-agent-runtime.md)
- Forgejo issue #35 (devops role) · issue #18 (marketing-site deploy) · #9 (audit)
- `docs/DEPLOYMENT.md` · `docker-compose.yml`
