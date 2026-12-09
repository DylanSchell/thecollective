# The Collective - self-hosted platform image (bun 1.4 runtime).
#
# Runs the API (which also serves the built web UI same-origin) via bun's native
# TS execution, since the monorepo resolves @collective/* packages directly to
# their TypeScript sources (no build step needed for module resolution). The
# same image can run the agent scheduler by overriding the command (see the k8s
# Deployment manifests in thecollective-gitops).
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

# Runtime tools: git is required by the agent worker bootstrap
# (apps/workers/agent-entrypoint.sh: per-identity credentials, workspace clone,
# PR/rework checkout); curl is used by the worker and the pi binary download
# below. No docker CLI/compose: k8s dispatches workers as Jobs and Flux owns
# deploys.
RUN apt-get update && apt-get install -y --no-install-recommends git curl \
 && rm -rf /var/lib/apt/lists/*

# --- In-stack agent runtime (Spec 01/02): pi ---
# The pi CLI is the hands-on agent harness for agent-worker Jobs, installed as
# the standalone bun-compiled binary from the GitHub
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
