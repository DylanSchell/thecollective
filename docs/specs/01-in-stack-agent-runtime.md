# Spec 01 — In-stack agent runtime (role agents inside the Collective)

> Status: **Draft** · Area: runtime/deployment · Owner: platform

## Problem

The Collective's hands-on agent runtime (the `pi` bridge, `integrations/pi`) runs only
**outside** the docker stack, on the host. Today every real agent cycle is launched
manually:

```bash
IDENTITY=devon@thecollective.com \
WORKSPACE_DIR=$HOME/Developer/collective-workspace/public-marketing-site \
DSH_API=http://localhost:3000 \
pnpm agent:pi
```

The in-stack `agents` service (scheduler) is coordination-only by design — it has **no
local file/bash tools and no workspaces**. So "lesser" roles that need only dev tooling
(developer, architect, documentation, marketing) are still forced to run on the host,
with all the host access they do not need. The platform should host its own agents for
the work that does not require deployment privileges.

## Goals

- Run execution-role agents (developer, architect, documentation, marketing) **inside**
  the compose stack, with the same capability surface they have outside (pi local
  read/bash/edit/write + Collective tools + git + Forgejo access).
- Workspaces (project clones) are mounted/volumed into the worker; the existing
  workspace-scoping logic (`integrations/pi/src/workspace-scope.ts`) keeps agents on
  their own project's issues.
- **No host docker access** from this worker — that is a separate, devops-only
  capability (see [Spec 02](02-host-deployment-access.md)).
- Model access: reach the host LLM (llama-swap) the same way the scheduler already does
  (`host.docker.internal`).
- Observable: sessions/activity/tool calls flow through the existing `/api/agent/*`
  surface, so the dashboard and audit trail work unchanged.

## Non-goals

- Host deployments / redeploying the Collective (Spec 02).
- Replacing the coordination-only scheduler; both runtimes coexist.
- Real human auth (roadmap #7) — identity stays email-based.

## Context

- `docker-compose.yml` already has an `agents` service using `host.docker.internal` for
  the host LLM (`LLM_BASE_URL=http://host.docker.internal:8080/v1`).
- The image (`Dockerfile`) already ships **git 2.39** + node 24 + pnpm; it does **not**
  ship the `pi` CLI (host-global at `/opt/homebrew/bin/pi`).
- `integrations/pi/src/agent.ts` (the wrapper) already supports the env knobs we need:
  `IDENTITY`, `WORKSPACE_DIR`, `DSH_API`, `PI_PROJECT_DIR`, `CONTEXT_MODE_PROJECT_DIR`,
  `PI_PROVIDER`, `PI_MODEL`, `PI_API_KEY`, `PI_APPROVE`.
- Containers can already reach Forgejo directly (verified: `forgejo.schell.io:3001`
  answers from inside `thecollective-api`).

## Design

### New compose service: `agent-worker`

One worker image, one service; the identity is passed per run so the same service
serves all non-devops roles. (A later supervisor mode can cycle identities on a tick;
v1 is on-demand, mirroring today's `pnpm agent:pi`.)

```yaml
  agent-worker:
    build: .            # same image, now with pi installed (Dockerfile change below)
    image: thecollective:latest
    container_name: thecollective-agent-worker
    restart: unless-stopped
    depends_on: [api]
    extra_hosts: ["host.docker.internal:host-gateway"]   # host LLM
    environment:
      DSH_API: http://api:3000
      WORKSPACE_DIR: /workspace
      PI_PROJECT_DIR: /workspace
      CONTEXT_MODE_PROJECT_DIR: /workspace
      PI_APPROVE: "1"
      # model: forwarded to pi by the bridge
      PI_PROVIDER: ${PI_PROVIDER:-openai}
      PI_MODEL: ${PI_MODEL:-deepseek-v4-flash-0731}
      PI_API_KEY: ${PI_API_KEY:-}
      # git host + credentials
      GIT_HOST_KIND: ${GIT_HOST_KIND:-}
      GIT_HOST_BASE_URL: ${GIT_HOST_BASE_URL:-}
      GIT_HOST_DEFAULT_OWNER: ${GIT_HOST_DEFAULT_OWNER:-}
      GIT_HOST_TOKEN: ${GIT_HOST_TOKEN:-}
      GIT_COMMITTER_NAME: ${GIT_COMMITTER_NAME:-Collective Agent}
      GIT_COMMITTER_EMAIL: ${GIT_COMMITTER_EMAIL:-agent@thecollective.local}
    volumes:
      # project clones + the agent's own scratch space
      - ${WORKSPACE_HOST_DIR:-./data/workspace}:/workspace
      # pi config (llama-swap provider etc.) — see 'Model access' below
      - pi-config:/root/.pi
    # no ports; no docker socket
```

### Dockerfile additions

```dockerfile
RUN npm i -g @earendil-works/pi-coding-agent   # the pi CLI (pin a version)
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/*            # ensure outbound TLS to forgejo/LLM
```

### Entrypoint: `apps/workers/agent-entrypoint.sh`

```sh
#!/usr/bin/env sh
set -eu
IDENTITY="$1"
# 1. credentials for the agent's git operations
if [ -n "${GIT_HOST_TOKEN:-}" ] && [ -n "${GIT_HOST_BASE_URL:-}" ]; then
  echo "http://oauth2:${GIT_HOST_TOKEN}@${GIT_HOST_BASE_URL#http://}" > /root/.git-credentials
  chmod 600 /root/.git-credentials
  git config --global credential.helper store
  git config --global user.name "${GIT_COMMITTER_NAME}"
  git config --global user.email "${GIT_COMMITTER_EMAIL}"
fi
# 2. run the standard pi cycle, exactly like the host wrapper
cd /app && pnpm agent:pi "$IDENTITY"
```

Invocation (mirrors today's host command):

```bash
docker compose exec agent-worker /app/apps/workers/agent-entrypoint.sh devon@thecollective.com
```

### Model access

The host wrapper uses the user's own `~/.pi` config (llama-swap +
`deepseek-v4-flash-0731`). Inside the container there is no such config, so the worker
needs one of:

1. **Provisioned pi config** (recommended v1): a `pi-config:/root/.pi` volume seeded
   from the host's `~/.pi` (one-time `docker compose cp ~/.pi agent-worker:/root/.pi`),
   which already contains the llama-swap provider + auth. `PI_PROVIDER`/`PI_MODEL`
   override it per run via the bridge.
2. **Pure env flags**: `PI_PROVIDER=openai` + `PI_API_KEY` (none needed for local
   llama-swap) + a base URL — requires pi to accept a base-URL/env for the provider
   (verify against `pi auth`/provider docs; the bridge already forwards the three envs).

Both keep the "never override provider/model outside this file" rule of the host
wrapper — the **worker defaults** mirror the host setup instead of a different model.

### Workspaces

- **Dev box (this deployment)**: bind-mount the existing host workspace
  (`/Users/dylan/Developer/collective-workspace`) so clones, credential-store auth and
  history carry over.
- **Portable deployments**: a named volume + an init step that clones the repos listed
  in `WORKSPACE_REPOS` (comma-separated `owner/name`) using `GIT_HOST_TOKEN`.

### Scheduling (v2, optional)

A supervisor loop inside the worker (`RUN_AGENTS=devon@…,archi@…`) that runs each
identity's cycle on a tick, reusing `apps/agents` tick/cooldown semantics — but with
the pi bridge instead of the coordination-only loop. v1 stays on-demand so humans keep
control over when a 10–20 min cycle starts.

## Security

- The worker container has **no docker socket** — its blast radius is: its workspace
  volume, the API, Forgejo, and the host LLM. (Spec 02 adds a *second, devops-only*
  socket; this worker must never mount it.)
- Credentials come from env only (`GIT_HOST_TOKEN`), written to a 0600
  `~/.git-credentials`; never baked into the image.
- Optional hardening: read-only root fs (`read_only: true`) + `tmpfs` for scratch,
  non-root user, `cap_drop: ALL`, network-scoped to the compose network.
- Identity/role enforcement is unchanged: the API role-checks every Collective tool;
  the workspace-scope logic keeps the agent on its project's issues.

## Rollout

1. Add `pi` to the image + the `agent-worker` service (disabled by default via
   `profiles: [workers]` so existing deployments are unaffected).
2. Provision `pi-config` volume from the host `~/.pi`.
3. Run one developer cycle from inside (e.g. the marketing-site issue #5) and compare
   with an outside run; verify the PR/CI loop end-to-end.
4. Move developer/architect/documentation/marketing runs inside; keep devops on the
   host until Spec 02 lands.

## Testing

- Image smoke: `docker compose run --rm agent-worker pi --version`, git clone of a
  repo, `git credential fill` round-trip.
- CI-friendly one-shot: `RUN_ONCE`-style test that connects a session, lists tools,
  posts a message, ends the session (reuses the standard-cycle integration test
  against the in-stack API).
- Workspace-scoping regression: existing `workspace-scope.test.ts` must stay green
  (no logic change expected — same code path).

## Open questions

- Exact pi provider/base-URL surface for the env-only path (option 2 above).
- Default workspace mount (bind vs volume) for non-dev deployments.
- Whether the v2 supervisor should be a separate service or a mode of `agent-worker`.

## Related

- [Spec 02 — Host deployment access](02-host-deployment-access.md)
- `docs/AGENTS.md` · `docker-compose.yml` · `integrations/pi/src/agent.ts`
