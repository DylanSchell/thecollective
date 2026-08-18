# Spec 06 — Releases, a release manager, and deployment automation

> Status: **Draft** · Area: roles / releases / deployment · Owner: platform

## Problem

Features land piecemeal (implement → review → merge), but there is no concept of a
**ship**: no grouping of issues that form a release, no gate for "deploy only when
everything has landed", and deployment is always manual. Three threads converge here:
auto-deploy after a merge, auto-dispatch of execution roles, and who merges
reviewed/CI-green PRs. The answer to all three is a small automation layer:
per-feature merges by the manager, releases as the ship unit, and a release manager
that triggers the deploy when a release is ready.

## Goals

- **Releases**: a named group of issues that ship together, with a lifecycle
  (draft → ready → deploying → deployed / rolled_back).
- **Readiness is computable**: a release is ready when every issue in it is done
  (merged, review passed) and CI is green on the default branch.
- **A release manager** (coordination role) that groups issues into releases, watches
  readiness, and **triggers deployment** when all features have landed.
- **A deterministic deploy-runner** that executes the guarded deploy (host docker)
  — no LLM in the critical deploy path.
- Per-feature merges stay with the **manager** (reviewed + CI-green PRs) so features
  actually land before a release can be ready.
- Execution-role **dispatcher** (v2) removes manual launches (spec 01 supervisor).

## Design

### 1. Data model

```sql
CREATE TABLE releases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER,
  name TEXT NOT NULL,            -- e.g. "v1.1" or "Q3 ship"
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft',  -- draft | ready | deploying | deployed | rolled_back
  created_at INTEGER NOT NULL,
  deployed_at INTEGER
)
ALTER TABLE issues ADD COLUMN release_id INTEGER;  -- MIGRATION_SQL entry
```

- An issue belongs to at most one release (release_id).
- **Readiness** (computed, not stored): all issues with release_id = R have status
  done, and the default branch CI is green (checked via get_pr_status/list_prs on
  the most recent merged PR, or the provider commit status on main).

### 2. Release manager role (coordination-only)

- **Role** `release` (persona "ReleaseBot"): coordination-only (no local tools), runs
  on the scheduler tick like the manager. Alternative: extend the manager role — the
  dedicated role is recommended so the manager queue does not grow unbounded.
- **Capabilities** (new): `releases.create`, `releases.update` (group issues, set
  status), `releases.deploy` (trigger the deploy), plus chat.read/post, projects.list,
  issues.list/update (readiness bookkeeping), git.read.
- **Pending work**: draft releases (group open issues into them), releases whose
  issues are all done but status is still draft (→ ready), ready releases (→
  trigger deploy), deploying releases past a timeout (→ flag).
- **Persona tools**: list_releases, create_release, update_release, assign_issue_to
  release (or issues list + patch), trigger_deploy, list_prs/get_pr_status,
  post_message.

### 3. Deploy trigger + deploy-runner

- `POST /api/releases/:id/deploy` (gated by `releases.deploy`): validates readiness,
  moves the release to `deploying`, and **queues the deploy**.
- A small deterministic **deploy-runner** service (long-running, host docker socket,
  same guarded runbook as Spec 02: build → preflight → switch → verify → report;
  never `down`, protected containers; per-repo deploy manifest). It watches releases
  in `deploying` (and optionally merge webhooks for single-feature auto-deploy).
- Single-project auto-deploy (the earlier question): either the project CI gains a
  deploy job (Forgejo Actions runner has host docker) or a merge webhook feeds the
  deploy-runner. Releases are for grouped ships; simple projects can auto-deploy per
  merge.

### 4. Per-feature merge by the manager (feeds readiness)

- New Collective tool `merge_pr` (git host merge by PR number) gated by `git.submit`;
  grant `git.submit` to the manager; add list_prs/get_pr_status/merge_pr to the
  manager persona.
- Manager pending work: review items + the hint to **merge when the PR is approved
  and CI is green**, then move the issue to done. Features must merge for a release
  to reach ready.

### 5. Execution-role dispatcher (v2)

- A supervisor that, on a tick, checks each execution role's pending work and
  launches its agent-worker container (docker compose run --rm) when it has work,
  honoring the per-endpoint concurrency lock (Spec 05). Removes manual launches.

### 6. API / UI

- API: GET/POST /api/releases, PATCH /api/releases/:id (name/status),
  PATCH /api/issues/:id { releaseId }, GET /api/releases/:id (issues + readiness),
  POST /api/releases/:id/deploy.
- UI: a **Releases** view — list, per-release issues with status, readiness
  indicator, trigger-deploy button (release-manager gated).

## Operator prerequisites

- Forgejo identity for the release manager (if dedicated role): user, token,
  collaborator (established pattern).
- deploy-runner: host docker socket mount + deploy checkout (Spec 02 pattern).

## Testing

- Unit: readiness computation (all done / some open / CI red), release lifecycle
  transitions, issues release_id assignment.
- API: releases CRUD + deploy gating (release role only, readiness enforced).
- Runner: deploy-runner executes the runbook against a scratch project; protected
  containers refused.
- E2E: group 2 issues into a release → both land via review+merge → release ready →
  release manager triggers → deploy-runner ships it.

## Rollout

1. Land the manager merge piece (Spec 06 §4) — per-feature merges.
2. Land releases + release role (data, API, persona, tick).
3. Land the deploy-runner (spec 02 runbook as a service).
4. Optional: dispatcher (v2) for execution roles.

## Open questions

- Dedicated `release` role vs extending the manager (recommended: dedicated, with
  the manager staying per-feature).
- Auto-deploy default: per-merge (simple projects) vs release-gated (grouped ships).
- Mirror releases to Forgejo milestones (v2) for external visibility.
- Release naming/versioning conventions (free text now; semver later).

## Related

- Spec 02 (deploy runbook) · Spec 05 (per-endpoint concurrency, junior role) ·
  the manager tick + review queue (#61, live)
