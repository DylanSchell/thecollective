# Feature request: Many of the applications developed by thecollective have environment variables t

> **Board spec archive — source ticket:** The Collective board issue **#185** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#252** · created 2026-08-28.

## Original request

## Feature request
**Submitted via:** public feature-request form

Many of the applications developed by thecollective have environment variables to configure them, current deployments rely on default values. add a configuration screen for each application project, so the user can:

1) add and edit environment variables that are passed to the docker run
2) configure the host port on which the application is deployed.

---

## Spec

# Per-Application Configuration Screen (env vars + host port)

## Goal
Users of The Collective must be able to configure, per application project, the
environment variables passed to the application's `docker run` (currently deployments
rely on default values) and the host port the deployed application is served on.
This spec covers the backend persistence, the deployment plumbing, and the UI screen.

## Background / current state
- Projects already carry `deployable` (bool) and `deploy_port` (nullable int, host port).
- Deployable projects have merged work parked in the deploy lane and are deployed as
  containers/sites. Deployments currently launch with default env values.
- This is the platform repo itself (`thecollective/thecollective`); the store model and
  deploy runner live here.

## Requirements

### 1. Persistence: per-project environment variables
- Add a persistent store of environment variables keyed by project: an ordered list of
  `{ name, value }` pairs. Name must be unique per project (case-sensitive) and must match
  a valid env-var name pattern (uppercase letters, digits, underscore; must not start with
  a digit). Value is a free string.
- Model this in whatever the platform uses for its data (DB table / JSON column on the
  project record). Do not store values in plaintext git; they are runtime config.
- Provide CRUD operations: list env vars for a project, create one, update value/name,
  delete one, and replace the full set (bulk save from the UI).
- Existing deployments that have no env vars configured are unaffected (empty set).

### 2. Host port configuration
- The existing `deploy_port` field becomes editable via the config screen (currently
  auto-assigned). User may set/change the host port for a deployable project. Validate it
  is a valid TCP port (1–65535) and not already in use by another project's `deploy_port`.
- If unset, keep the current auto-assignment behaviour as fallback.

### 3. Deployment plumbing (docker run)
- When the deploy runner deploys a project, it must pass the configured env vars to
  `docker run` (e.g. `--env NAME=value` for each) and use the configured host port
  (`-p <port>:<containerPort>`). Container port resolution unchanged.
- If a configured port or env var is invalid at deploy time, fail the deploy with a clear
  error rather than silently falling back to defaults.

### 4. Configuration UI
- Add a configuration screen/section reachable from a project's page (for deployable
  projects). It shows:
  - A table/list of current env vars (name + value) with inline add/edit/delete, plus a
    "save all" action that persists the full set via bulk replace.
  - A host-port field (editable) with validation feedback and a note that it is the host
    port the app is served on.
- Save actions persist to the store and surface success/error feedback to the user.
- Non-deployable projects: hide or disable the screen with a short note that configuration
  only applies to deployable (container/site) projects.

## Acceptance criteria
1. A deployable project's env vars can be added, edited, deleted, and bulk-saved from the
   UI, and are persisted across page loads / redeploys.
2. Env var names are validated (unique per project + valid name pattern); invalid input is
   rejected with a clear message and nothing is persisted.
3. The host port can be edited and validated (1–65535, not already taken by another
   project); conflicts/invalid values are rejected.
4. The deploy runner passes configured env vars and the configured host port to
   `docker run`. Invalid config at deploy time fails the deploy with a clear error.
5. Existing projects with no configuration still deploy as today (empty env set, auto port).
6. Non-deployable projects show the screen disabled/hidden with an explanatory note.

## Out of scope
- Secrets management / encryption at rest, secret masking in UI, multi-value/duplicate
  env names, per-release (vs per-project) config, and runtime editing of already-deployed
  containers (config applies on next deploy).

## Testing
- Unit tests for env-var validation (name pattern, uniqueness) and port validation
  (range + conflict).
- Test that bulk replace is atomic (all-or-nothing on validation failure).
- Test that the deploy runner emits the correct `--env` / `-p` flags and fails on invalid
  config.
- UI test covering add/edit/delete/save flow and validation feedback.

