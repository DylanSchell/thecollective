# Feature request: on the releases page, filter the releases by the selected project to remove some

> **Board spec archive — source ticket:** The Collective board issue **#86** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#162** · created 2026-08-20.

## Original request

## Feature request
**Submitted via:** public feature-request form

on the releases page, filter the releases by the selected project to remove some clutter.

---

## Spec

## Spec: Releases page — filter releases by the selected project

### Problem
Reported via the public feature-request form (issue #86). On the Releases page, all releases for all projects are shown together, which is cluttered. The requester asks to **filter the releases by the selected project** to remove the clutter.

### Context
The Releases UI (built in PR #89/#90 on `dylan/thecollective`, apps/web) shows a list of release cards. Releases are now wired to projects: each release has an owning `project_id` (PR #89 added a project selector on the create form and shows the owning project on cards; the deploy-runner's auto-scheduler groups deploy-lane issues into releases per project, PR #90/#92). The Releases list is rendered from the releases API (`listReleases` / `GET /api/releases`), which supports filtering by `projectId` (the tool surface `list_releases(projectId)` and the API accept a project filter). The web Releases view currently shows all releases unfiltered.

### Scope (apps/web on `dylan/thecollective`)
1. **Locate the Releases view** (the Releases tab/page in `apps/web`, e.g. the component that lists release cards and its data-fetch call to the releases API).
2. **Add a project filter** on the Releases page:
   - A project selector (dropdown) at the top of the Releases list, defaulting to "All projects" (show everything) — or, per the request, let the user select a project to see only that project's releases.
   - When a project is selected, show only releases whose `project_id` matches (filter client-side against the fetched list, or pass `projectId` to the releases API call). Prefer passing the filter to the API if it already accepts `projectId`; otherwise filter the rendered list.
   - Show the currently selected project clearly (e.g. a "Project: All / <name>" indicator), and allow clearing the filter back to all releases.
   - Releases with no project (detached, `project_id` null) should appear under "All projects" and be included when no specific project is selected; they are excluded when a specific project is chosen.
3. **Do not change** release readiness computation, deploy behavior, the create/assign-issue flows, or agent tooling/roles. This is purely a presentation/filtering change to the Releases page.

### Acceptance criteria
- The Releases page has a project filter that reduces the shown releases to those belonging to the selected project (removing clutter).
- Selecting "All projects" shows every release (including any without a project); selecting a specific project shows only that project's releases.
- The filter works reliably (clearing/re-selecting reflects the correct set) and is discoverable at the top of the page.
- Release cards still show their owning project (unchanged from PR #89).
- `pnpm --filter web build` / typecheck passes; existing test suite stays green.
- PR opened on `dylan/thecollective` and moved to review.

### Out of scope
- Changing release readiness, deploy, or scheduling logic.
- Adding search/sort, pagination of releases, or multi-select filters.
- Changes to any other page or to agent tooling/roles.

