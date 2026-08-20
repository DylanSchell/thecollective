# The Collective - self-hosted platform image.
#
# Runs the API (which also serves the built web UI same-origin) via tsx, since the
# monorepo resolves @collective/* packages directly to their TypeScript sources
# (no build step needed for module resolution). The same image can run the agent
# scheduler by overriding the command (see docker-compose.yml).
#
# Requires a writable volume for the SQLite DB (DSH_DB) and the GIT_HOST_* envs
# for git-backed features. .dockerignore keeps node_modules/.npmrc/.env out.

FROM node:24-bookworm AS base
ENV COREPACK_HOME=/app/.corepack
ENV PATH="/pnpm:$PATH"
WORKDIR /app

# Enable pnpm via corepack (version pinned by packageManager in package.json).
RUN corepack enable

# Copy the whole monorepo (source only; .dockerignore excludes node_modules, caches).
COPY . .

# Install all workspace deps from the lockfile.
RUN pnpm install --frozen-lockfile

# Build the web UI (served same-origin by the API).
RUN pnpm --filter @collective/web build

# --- In-stack agent runtime (Spec 01/02): pi ---
# The pi CLI is the hands-on agent harness for the agent-worker / devops-worker
# services. Pinned to the host version. The provider config is NOT baked here:
# the bridge writes ~/.pi/agent/{models,settings}.json per run in worker
# containers (PI_STACK_CONFIG=1), registering llama-swap as a plain
# OpenAI-compatible provider with a reasoning-capable model + a per-request
# 4k reasoning budget. The old third-party llama-swap provider extension
# (which declared models reasoning:false) is no longer installed.
RUN npm i -g @earendil-works/pi-coding-agent@0.84.2 \
 && pi --version

# docker CLI for the devops worker + dispatcher (talks to the HOST daemon through
# the mounted second socket /var/run/docker-host.sock; the daemon never runs here).
# Debian's docker.io is v20.10 and ships NO compose plugin (apt only has v1, which
# does not support profiles:) - install the compose v2 plugin binary so the
# dispatcher can run ephemeral workers via docker compose.
RUN apt-get update && apt-get install -y --no-install-recommends docker.io curl \
 && mkdir -p /usr/libexec/docker/cli-plugins \
 && curl -fsSL "https://github.com/docker/compose/releases/download/v2.24.7/docker-compose-linux-$(uname -m)" -o /usr/libexec/docker/cli-plugins/docker-compose \
 && chmod +x /usr/libexec/docker/cli-plugins/docker-compose \
 && docker compose version \
 && rm -rf /var/lib/apt/lists/*

# Default command: seed an empty DB (idempotent) then run the API.
# The seed (apps/api/src/seed.ts) skips when users already exist, so restarts
# against an existing volume are safe. Override with
# "pnpm --filter @collective/agents start" for the scheduler.
ENV PORT=3000
ENV WEB_DIST=/app/apps/web/dist
EXPOSE 3000
CMD ["sh", "-c", "pnpm --filter @collective/api seed && pnpm --filter @collective/api start"]
