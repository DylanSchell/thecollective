# Spec 07 — Forgejo as canonical work store (issues-first), Collective as runtime

> Status: **Draft** · Area: architecture / data model · Owner: platform
> Companion: [Spec 06](06-releases-and-release-manager.md) (releases), [Spec 04](04-support-engineer-role.md) (triage)

## Problem

The Collective currently holds two stores of truth that can and do diverge:

- **The Collective SQLite DB** is the source of truth for work: ideas, projects,
  issues, statuses, priorities, assignees, due dates, the board.
- **Forgejo** is treated as a thin git host: where code lands, but not where work lives.

Every operational incident in the last two days was a divergence between the two:

| Incident | Collective DB said | Forgejo said |
|---|---|---|
| Ghost PR #5 / overnight GPU burn | issue #17 in `review` | branch "already included in main" (405 on merge) |
| Aircade deploy gap | #28/#29 in `deploy` | PR #6 merged at 01:27, nothing shipped |
| Port 8082 vs 8084 | issue text said 8082 | code/PR said 8084 (needed an `update_issue` tool) |
| PR ↔ issue mapping | `issueId` resolution hack in merge/review tools | native issue↔PR linkage |

The Collective re-implements a subset of Forgejo's native features (issues, labels,
assignees, due dates, milestones, reviews, CI) with more code, less fidelity, and a
second source of truth to keep in sync.

## Goals

- **Forgejo owns the memory**: work items, priorities, deadlines, milestones,
  releases, reviews, CI, activity — everything that is "what work exists and is it done".
- **The Collective owns the runtime**: who is running right now, what is shipping,
  how agents are configured, live-work telemetry, and the board as a *view*.
- **Eliminate the divergence class**: the Collective DB becomes a disposable
  read-model (mirror) rebuilt from Forgejo, never edited as ground truth.
- Keep the deploy lane, in-lane ordering, live-work, and the deterministic peek
  gate — all things Forgejo cannot express — but drive them from canonical Forgejo
  state.

## Evidence: what Forgejo 17.0.2 actually exposes

Re-verified against the live instance (https://forgejo.schell.io, v17.0.2) swagger
(331 paths) on 2026-12-09. Path counts are swagger path counts, not endpoint
counts; the API inventory below is current as of that version:

| Concept | Forgejo API (v17.0.2) | Verdict |
|---|---|---|
| Issues | 31 paths (search, CRUD, templates) | ✅ canonical home |
| Labels | 6 paths (org + repo, issue labels) | ✅ priorities/labels move here |
| Milestones | 2 paths (list/CRUD) | ✅ release grouping moves here |
| Releases | 6 paths (tags + assets) | ✅ spec-06 releases map here |
| Due dates | `/issues/{index}/deadline` (1 path) | ✅ moves here |
| Reviews | 6 paths (pulls/{index}/reviews) | ✅ already native |
| CI status | `/commits/{ref}/statuses` (2 paths) | ✅ already native |
| PR ↔ issue | "closes #N" on merge | ✅ kills the issueId hack |
| Hooks/events | 11 paths (repo/org hooks) | ✅ activity mirror via webhooks |
| Org teams/members | 11 paths | ✅ agent identities as org members |
| **Projects/kanban** | **0 paths** in v17.0.2 (UI-only; upstream Project API still unmerged) | ❌ board stays local |

> The upstream Project API effort (forgejo/forgejo#5330; PRs !13714, !15145,
> !15457) is still unmerged. v17.0.2 ships no project endpoints: direct calls to
> `/api/v1/projects`, `/api/v1/repos/{owner}/{repo}/projects`,
> `/api/v1/orgs/{org}/projects`, and `/api/v1/kanban` all return 404. The board
> therefore remains a Collective-local derived view.

## Design

### 1. Issues are Forgejo issues (canonical)

- An agent creates work as a **Forgejo issue** (repo-scoped, project-labeled) via the
  Forgejo API — one issue = one task.
- Priority = label (`priority:urgent` / `high` / `medium` / `low`); due date =
  issue deadline; assignee = issue assignee; `closes #N` links PR → issue natively.
- The Collective DB **mirrors** Forgejo issues into a local read-model on a sync tick
  (poll `GET /repos/{owner}/{repo}/issues` + labels/deadline/state; incremental via
  `since`). The mirror is rebuilt, never edited as ground truth.

### 2. The board is a derived view (stays in the Collective)

Forgejo's kanban has no API (verified), so the board UI + deploy lane + ordering
stay in the Collective — but columns are **derived from mirror state**:

| Board column | Derived from Forgejo |
|---|---|
| To do | open issue, no PR |
| In progress | open issue, assigned, no PR (or PR open + WIP) |
| In review | PR open on the linked issue |
| Deploy | issue closed via merged PR, release not yet shipped |
| Done | deployed (release shipped / non-deployable project closed) |

- In-lane ordering (`position`) stays local (Forgejo has no concept).
- WIP limits stay local (board policy, not forge state).
- The deploy lane is a local status on the mirror row — Forgejo cannot express
  "merged but not deployed"; that is exactly why the aircade gap happened.

### 3. The scheduler gate reads the mirror

- `GET /api/agent/work/peek` (deterministic) queries the **local mirror** — fast,
  no Forgejo dependency in the 60s tick path.
- The mirror is refreshed on a sync tick (e.g. every 30–60s) and on demand after
  agent mutations, so the gate is never stale by more than one sync interval.

### 4. Releases map to Forgejo milestones + tags (spec 06)

- A release (spec 06) = a Forgejo **milestone** (group of issues) + a **git tag/release**
  when shipped.
- Readiness = all milestone issues closed. Deploy = deploy-runner (unchanged,
  deterministic, no LLM) ships the tag; the release lifecycle state
  (draft/ready/deploying/deployed) lives as local state keyed by milestone id.

### 5. Activity mirror (optional but recommended)

- A Forgejo **webhook** (issue.created/closed, PR merged, push) POSTs to the
  Collective API to refresh the mirror and emit live-work/activity rows — gives the
  dashboard real event data instead of only tool-call telemetry.

### 6. What stays purely local (never moved)

- Deploy lane + deploy-runner state
- In-lane ordering / position, WIP limits
- Live sessions / live-work / activity telemetry
- Agent config (provider/model/endpoint), roles, personas
- Coordination chat (`#general` / `#management`) — per-issue threads can live as
  issue comments, but the general channel is not a forge concept.

## Migration order

1. **Sync layer**: add a Forgejo-issue mirror (poll + webhook) — read-only, runs
   beside the current DB; board UI switches to mirror-derived columns (no behavior change yet).
2. **Write-through**: agent `create_issue`/status/assign/label/deadline tools become
   Forgejo API calls; mirror reflects them. Remove the DB's role as issue source of truth.
3. **Priorities/deadlines**: migrate to labels + deadline fields on Forgejo; mirror maps back.
4. **Releases**: spec-06 releases keyed to Forgejo milestones + tags.
5. **Prune**: drop `issues` as a writable store in the DB; keep `issues_mirror`
   (+ local-only fields: position, deploy_lane).
6. **Stuck-work detector** (board #44) becomes a mirror-reconciliation check: sync
   compares Forgejo state to mirror expectations and flags ghosts automatically.

## Acceptance

- Creating/moving/assigning/labeling an issue from the board or an agent results in
  a **Forgejo issue change** (visible in Forgejo UI), and the board reflects it within
  one sync tick.
- A merged PR's linked issue lands in the **deploy lane** (not done) until shipped —
  the aircade gap is structurally impossible.
- Ghost/stale PRs are caught by the sync reconciliation (stuck-work detector), not by
  agents retrying merges all night.
- The scheduler's deterministic peek gate keeps working when Forgejo is briefly
  unreachable (mirror is local).

## Open questions

- **Migration of existing data**: current DB issues (~45) need a one-time export to
  Forgejo issues with labels/deadlines — operator-assisted or scripted?
- **Issue scope**: per-project repos (aircade/issues) vs one org-level issue tracker
  (thecollective) — Forgejo issues are repo-scoped; the Collective currently spans
  projects. A single `thecollective` tracker repo vs per-project issue repos needs a decision.
- **Coordination chat**: keep local entirely, or mirror per-issue threads to issue
  comments (and drop the local messages store for those)?
- **Read-model freshness vs Forgejo 405s**: the mirror must tolerate Forgejo API
  flakiness (405s seen) — sync retry/backoff policy?
- Whether to watch the Forgejo tracker for the Gitea Projects API being re-ported
  (would allow moving the board columns too).
