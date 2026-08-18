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
- **No custom agent harness.** The in-stack agent **is pi** (the existing bridge) in an
  ephemeral container — we do not build a second runtime. Wiring `PiProvider` in
  `packages/agentkit` to pi's real interface (Forgejo issue #5) is therefore
  **explicitly out of scope** for this work: the scheduler keeps its coordination-only
  loop, and pi-based hands-on work runs through the bridge.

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

### New compose service: `agent-worker` (ephemeral, per-run)

A **service definition** — not a long-running daemon. Each run instantiates it as a
fresh, ephemeral container (`docker compose run --rm`, see "Ephemeral per-run
containers"); the identity is passed per run so the same definition serves all
non-devops roles.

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
      # llama-swap provider endpoint: env-var only (extension reads these with
      # highest precedence; no seeded pi config needed). host.docker.internal,
      # never localhost.
      LLAMA_SWAP_URL: ${LLAMA_SWAP_URL:-http://host.docker.internal:8080}
      LLAMA_SWAP_PORT: ${LLAMA_SWAP_PORT:-}
      LLAMA_SWAP_API_KEY: ${LLAMA_SWAP_API_KEY:-}
      # model resolution: role config (DB) -> global default (DB) -> env -> built-in.
      LLM_MODEL: ${LLM_MODEL:-deepseek-v4-flash-0731}
      PI_PROVIDER: ${PI_PROVIDER:-llama-swap}
      PI_MODEL: ${PI_MODEL:-}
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
      # no pi-config volume needed (env-var configuration; extension pre-installed
      # in the image). Fallback: mount a host-copied ~/.pi only if future
      # extensions require it.
    # no ports; no docker socket
```

### Dockerfile additions

The **pi CLI must be provisioned in the image** — it is a host-global install today
(`/opt/homebrew/bin/pi`) and is not shipped by the base image. Pin the version so
worker behavior matches the host:

```dockerfile
# pi CLI + its extension manager (pin to the version the host runs, e.g. 0.84.x)
RUN npm i -g @earendil-works/pi-coding-agent@0.84.2
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/*            # ensure outbound TLS to forgejo/LLM
```

The **same llama-swap extension the host uses** —
`@danielmeneses/pi-llama-swap` (in the host's `~/.pi/agent/settings.json` packages
list) — **must be pre-installed in the image**, because it is what registers the
`llama-swap` provider in pi. No other extensions are required for the standard cycle.

```dockerfile
# pre-install the llama-swap provider extension (matches the host's extension set)
RUN pi extensions install npm:@danielmeneses/pi-llama-swap@0.1.2
```

(Exact subcommand to verify against the installed pi version: `pi extension(s)
install <pkg>`. Pinning the extension version keeps behavior identical to the host.)

### Container pi configuration — env vars only

The llama-swap extension reads its endpoint from **environment variables with the
highest precedence** (documented load order: defaults → `~/.pi/agent/pi-llama-swap.json`
→ env):

| variable | purpose | container value |
| -------- | ------- | --------------- |
| `LLAMA_SWAP_URL` | origin URL (scheme + host, optional port/path) | `http://host.docker.internal:8080` (derived from `LLM_BASE_URL`) |
| `LLAMA_SWAP_PORT` | port override | `8080` (usually unnecessary with `LLAMA_SWAP_URL`) |
| `LLAMA_SWAP_API_KEY` | bearer key when llama-swap requires one | from `LLM_API_KEY` if set |

So **no seeded `settings.json` and no `pi-config` volume are needed** for the
llama-swap path: set the three envs on the worker, pre-install the extension in the
image, and pi talks to the host model. The only place the container differs from the
host is the endpoint host — `host.docker.internal` instead of `127.0.0.1` — which the
env vars express directly. Provider/model come from the resolution chain
(`PI_PROVIDER=llama-swap`, `PI_MODEL` per role or default); a host-copied
`~/.pi` volume remains a fallback only if a future extension needs it.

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

Invocation (ephemeral container, mirrors today's host command):

```bash
docker compose run --rm agent-worker /app/apps/workers/agent-entrypoint.sh devon@thecollective.com
```

### Model access — resolution chain

The worker's effective model comes from a **fallback chain** (highest priority first):

1. **Role config** — a per-role override stored in the Collective DB (see
   "Role-linked model configuration").
2. **Global default** — the same store's global row.
3. **Environment** — `PI_PROVIDER` / `PI_MODEL` / `LLM_MODEL` / `LLM_API_KEY`
   plus the endpoint envs `LLAMA_SWAP_URL` / `LLAMA_SWAP_PORT` / `LLAMA_SWAP_API_KEY`
   (llama-swap provider) or `LLM_BASE_URL` (OpenAI-compatible) passed to the worker
   (compose env).
4. **Built-in fallback** — `llama-swap` provider + `deepseek-v4-flash-0731` (the
   host's current defaults), endpoint `http://host.docker.internal:8080`.

The pi-bridge wrapper (`integrations/pi/src/agent.ts`) already connects the identity
session before spawning pi (so the role is known server-side); it will fetch the
resolved config from a new Bearer endpoint (`GET /api/agent/config`) and forward it as
`PI_PROVIDER` / `PI_MODEL` / `PI_API_KEY` (plus a base-URL env if the provider
needs one). The "never override provider/model" rule of the host wrapper becomes: the
worker defaults mirror the host, and per-role overrides come from the Collective's own
settings — not from ad-hoc flags.

### Role-linked model configuration

Provider/model become **first-class settings per role** so e.g. the architect can use a
larger model while developers use the fast one, with a sane default:

- **Store**: new `agent_config` table — `role TEXT PRIMARY KEY` (`'*'` = global
  default row), `provider`, `model`, `base_url`, `enabled INTEGER`,
  `updated_at`. API keys are **not** stored (kept in env only); a future
  secret-store integration is out of scope.
- **API**: `GET /api/agent/config` (Bearer; resolves the chain for the session's
  role), `GET /api/config/agents` (read all rows), `PATCH /api/config/agents`
  (write; manager + new `config.manage` capability).
- **Wrapper integration**: after `connectSession`, `agent.ts` calls
  `GET /api/agent/config` and sets the resolved provider/model before launching pi —
  one code path for host and in-stack runs alike.
- **Migration**: `MIGRATION_SQL` entry; seed the global row from env at first boot.

### Settings UI (role & agent configuration)

The configuration surface above needs a UI (see
[Spec 03 — Role & agent settings UI](03-role-agent-settings-ui.md) for the full
requirements): a **Settings** tab in the dashboard listing every role with its
provider/model/base URL and an enabled toggle, plus a **Defaults** section (global
row + env-derived read-only values + built-in fallback). Edits are manager-gated
(`config.manage`), saved via `PATCH /api/config/agents`, and visible to agents on
their next run. Until Spec 03 lands, env + built-in fallbacks keep the worker usable.

### Workspaces

- **Dev box (this deployment)**: bind-mount the existing host workspace
  (`/Users/dylan/Developer/collective-workspace`) so clones, credential-store auth and
  history carry over.
- **Portable deployments**: a named volume + an init step that clones the repos listed
  in `WORKSPACE_REPOS` (comma-separated `owner/name`) using `GIT_HOST_TOKEN`.

### Ephemeral per-run containers (the execution model)

The agent is **pi in an ephemeral container**: one container per run, started on
demand, torn down when the cycle ends. There is **no long-running agent process and no
supervisor loop in v1** — a human (or later a thin dispatcher) starts a run:

```bash
docker compose run --rm agent-worker <identity>     # e.g. devon@thecollective.com
```

`docker compose run --rm` creates a fresh container from the service definition
(workspace + pi-config volume mounted, envs applied), runs one standard pi cycle, and
removes itself. Runs are naturally serialized and isolated: a crash leaves nothing
behind, and a stuck agent dies with its container.

**Deliberately not built (v2+, out of scope now):**
- a supervisor loop cycling identities on a tick — if ever needed, it dispatches
  ephemeral containers (a thin launcher), **not** a pi-driven `apps/agents` scheduler
  (that would require wiring `PiProvider` — Forgejo issue #5 — which is out of scope).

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
