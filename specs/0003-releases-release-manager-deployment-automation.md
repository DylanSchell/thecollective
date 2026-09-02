# Releases + release manager + deployment automation (spec 06)

> **Board spec archive — source ticket:** The Collective board issue **#21** (project: The Collective) · status: `done` (accepted) · no separate PR recorded on the ticket · created 2026-08-18.

## Original request

Implement docs/specs/06-releases-and-release-manager.md — releases (grouped issues, lifecycle, computable readiness), a release role (coordination-only, tick) with release capabilities + ReleaseBot persona, a deploy trigger (POST /api/releases/:id/deploy) and the deterministic deploy-runner, per-feature merge_pr for the manager, releases API + Releases UI view.

Scope (in order):
1. Manager per-feature merge: merge_pr Collective tool (git host), git.submit for manager, manager persona += list_prs/get_pr_status/merge_pr, review-item hint to merge approved+green PRs.
2. releases table + issues.release_id (MIGRATION_SQL) + readiness computation.
3. release role: auth capabilities (releases.create/update/deploy), ReleaseBot persona, getPendingWork(release), scheduler identity.
4. Deploy trigger API (gated, readiness-enforced) + deploy-runner service (Spec 02 runbook, host socket).
5. Releases API + UI view.

OPERATOR PREREQUISITES (human steps): Forgejo identity for the release role (if dedicated); deploy-runner socket mount + deploy checkout.

---

## Spec

_No standalone spec was recorded on this board ticket (older tickets predate the spec column); the original request above is the specification of record._


> **Design spec:** this ticket references `docs/specs/06-releases-and-release-manager.md` (Spec 06) as its fleshed-out design document.

