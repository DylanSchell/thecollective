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

# Default command: seed an empty DB (idempotent) then run the API.
# The seed (apps/api/src/seed.ts) skips when users already exist, so restarts
# against an existing volume are safe. Override with
# "pnpm --filter @collective/agents start" for the scheduler.
ENV PORT=3000
ENV WEB_DIST=/app/apps/web/dist
EXPOSE 3000
CMD ["sh", "-c", "pnpm --filter @collective/api seed && pnpm --filter @collective/api start"]
