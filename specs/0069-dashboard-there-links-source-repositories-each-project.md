# Feature request: on the dashboard, there are links to the source repositories for each project, b

> **Board spec archive — source ticket:** The Collective board issue **#172** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#245** · created 2026-08-28.

## Original request

## Feature request
**Submitted via:** public feature-request form

on the dashboard, there are links to the source repositories for each project, but there are no links to the deployed applications, add such links to this table

---

## Spec

# Add Deployed-App Links to the Project Dashboard Table

## Context
The Collective dashboard renders a table of projects. Each row currently shows a link to the project's **source repository** (from the project's `git_repo`). There is no link to the **deployed application** for deployable projects. This spec adds one.

## Data model (source of truth)
A project record exposes:
- `deployable: bool` — whether the project ships as a container/site (has a Dockerfile).
- `deploy_port: int | null` — host port the deployed site is served on (set only when deployable).
- `git_repo: string` — repo name (e.g. `dylan/thecollective`), currently used to build the source-repo link.

## Requirement
In the existing project dashboard table, add a **"Deployed"** column (one column per row, placed after the existing source-repo link column).

For each project row:
1. If the project is **deployable** AND has a **deploy_port** set → render a link to the deployed application pointing at `http://localhost:<deploy_port>` (or the host/port convention already used elsewhere in the app for deployed sites), with visible text such as the project name or "Open app".
2. If the project is **not deployable** or has **no deploy_port** → render an em-dash (`—`) or muted "n/a" placeholder, never a broken/empty link.

## Acceptance criteria
- The project table gains a "Deployed" column without removing or altering the existing source-repo link column.
- Every deployable project with a `deploy_port` shows a working link to its deployed app.
- Non-deployable projects (or deployable ones still awaiting a port) show a clear placeholder, not a dead link.
- No regression: existing source-repo links and row layout continue to work.
- Follow the existing styling/components used for the source-repo links in the table for visual consistency.

## Out of scope
- No change to how projects are deployed, port assignment, or the deploy pipeline.
- No new navigation/routing; only the dashboard table rendering is touched.

## Notes
- Reuse the same "link out" icon/pattern used by the repo-link cell so the two columns look consistent.
- If there is an existing helper for building deployed-app URLs, use it; otherwise derive `http://localhost:<deploy_port>`.
- Add a minimal test asserting the Deployed column renders a link for a deployable project with a port and a placeholder otherwise.

