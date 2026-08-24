# The Collective - self-hosted platform image (bun 1.4 runtime).
#
# Runs the API (which also serves the built web UI same-origin) via bun's native
# TS execution, since the monorepo resolves @collective/* packages directly to
# their TypeScript sources (no build step needed for module resolution). The
# same image can run the agent scheduler by overriding the command (see
# docker-compose.yml).
#
# Requires a writable volume for the SQLite DB (DSH_DB) and the GIT_HOST_* envs
# for git-backed features. .dockerignore keeps node_modules/.env/data out.
#
# Runtime note: this image ships bun only — no node. The pi CLI is installed as
# its standalone (bun-compiled) binary, and the SQL layer uses bun:sqlite.

FROM oven/bun:1.4 AS base
WORKDIR /app

# Copy the whole monorepo (source only; .dockerignore excludes node_modules,
# caches, data, .git). bun.lock is included for the frozen install.
COPY . .

# Install all workspace deps from the lockfile.
RUN bun install --frozen-lockfile

# Build the web UI (served same-origin by the API).
RUN bun run --filter @collective/web build

# docker CLI for the devops worker + dispatcher (talks to the HOST daemon through
# the mounted second socket /var/run/docker-host.sock; the daemon never runs here).
# This image is Debian trixie, which no longer ships the docker.io package, so the
# official static docker client binary is used. The compose v2 plugin is added so
# the dispatcher can run ephemeral workers via docker compose. git is required by
# the agent worker bootstrap (apps/workers/agent-entrypoint.sh: per-identity
# credentials, workspace clone, PR/rework checkout) — the old node:24-bookworm
# base shipped git, oven/bun:1.4 does not. curl is needed for the pi binary
# download below.
ARG DOCKER_CLI_VERSION=28.5.0
RUN apt-get update && apt-get install -y --no-install-recommends git curl \
 && mkdir -p /usr/libexec/docker/cli-plugins \
 && curl -fsSL "https://download.docker.com/linux/static/stable/$(uname -m)/docker-${DOCKER_CLI_VERSION}.tgz" -o /tmp/docker.tgz \
 && tar -xzf /tmp/docker.tgz -C /usr/local/bin --strip-components=1 docker/docker \
 && curl -fsSL "https://github.com/docker/compose/releases/download/v2.24.7/docker-compose-linux-$(uname -m)" -o /usr/libexec/docker/cli-plugins/docker-compose \
 && chmod +x /usr/libexec/docker/cli-plugins/docker-compose \
 && docker --version \
 && docker compose version \
 && rm -rf /var/lib/apt/lists/* /tmp/docker.tgz

# --- In-stack agent runtime (Spec 01/02): pi ---
# The pi CLI is the hands-on agent harness for the agent-worker / devops-worker
# services, installed as the standalone bun-compiled binary from the GitHub
# release (no node in this image). The provider config is NOT baked here: the
# bridge writes ~/.pi/agent/{models,settings}.json per run in worker containers
# (PI_STACK_CONFIG=1), registering llama-swap as a plain OpenAI-compatible
# provider with a reasoning-capable model + a per-request 4k reasoning budget.
# The binary is glibc-linked, so the base image must be the Debian (glibc)
# variant of oven/bun, not -alpine.
ARG PI_VERSION=0.84.2
RUN PI_ARCH="$(uname -m | sed 's/aarch64/arm64/; s/x86_64/x64/')" \
 && curl -fsSL "https://github.com/earendil-works/pi/releases/download/v${PI_VERSION}/pi-linux-${PI_ARCH}.tar.gz" -o /tmp/pi.tar.gz \
 && tar -xzf /tmp/pi.tar.gz -C /usr/local/bin --strip-components=1 \
 && rm /tmp/pi.tar.gz \
 && pi --version

# Default command: seed an empty DB (idempotent) then run the API.
# The seed (apps/api/src/seed.ts) skips when users already exist, so restarts
# against an existing volume are safe. Override with
# "bun run --filter @collective/agents start" for the scheduler.
ENV PORT=3000
ENV WEB_DIST=/app/apps/web/dist
EXPOSE 3000
CMD ["sh", "-c", "bun run --filter @collective/api seed && bun run --filter @collective/api start"]
