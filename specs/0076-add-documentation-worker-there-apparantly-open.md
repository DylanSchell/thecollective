# Feature request: add documentation worker. there are apparantly open documentation tasks, but no

> **Board spec archive — source ticket:** The Collective board issue **#201** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#254** · created 2026-08-29.

## Original request

## Feature request
**Submitted via:** public feature-request form

add documentation worker. there are apparantly open documentation tasks, but no persona is linked, and no persona has been created in thecollective forgejo organization either.

---

## Spec

# Spec: Add a documentation worker persona to The Collective

## Context
The Collective routes implementation work to named personas (developer, junior, devops, marketing, documentation). Open documentation tasks currently have **no linked persona** and **no corresponding user in the `thecollective` forgejo organization**. This work adds a real `documentation` worker so documentation tasks can be assigned, implemented, committed, and reviewed through the normal pipeline.

## Goals
1. Introduce a `documentation` execution persona in The Collective that can own documentation implementation tasks (writing docs, READMEs, guides, changelogs).
2. Provision the persona as a real member of the `thecollective` forgejo organization so it can commit to repos and open PRs.
3. Make documentation tasks routable/assignable to that persona (todo / in_progress), matching how other execution roles are handled.
4. Do **not** break existing role routing, CI gates, or the review workflow.

## Acceptance criteria
- A `documentation` execution role exists and is assignable to implementation work (todo / in_progress), on par with developer/junior/devops/marketing. It must be refused for architect/support/release/manager the same way other execution-only roles are.
- The role maps to a real forgejo user named `documentation` (or similar) that is a member of the `thecollective` organization with push access to project repos, so it can commit and open pull requests.
- Documentation tasks assigned to this role flow through the normal board: todo → in_progress → review, gated by CI + architect review like every other implementation.
- No regressions: existing roles (developer, junior, devops, marketing) continue to route exactly as before; existing seeded tasks and open issues are unaffected.

## Implementation notes
- Follow the existing pattern used to register other execution personas in The Collective codebase — add `documentation` wherever the role set is defined and wherever role→assignability rules are enforced (do not special-case it; make it a first-class execution role).
- Create the forgejo user in the `thecollective` organization and grant it the same repo permissions as other execution workers. This is part of the deliverable (provision the persona), not just a code enum.
- Where role routing is data-driven (config/env), add the documentation role to that configuration; where it is code-driven, extend the enum/switch consistently so behavior is uniform.
- Include a short smoke test proving a documentation role can be assigned to a todo item and that architect/support/release/manager cannot be assigned to implementation work (the negative case remains intact).

## Out of scope
- Writing the actual documentation content (that is work FOR the documentation worker once it exists).
- Changing the review/merge gate or the deploy pipeline.

## Definition of done
- `documentation` is a recognized execution role, assignable to todo/in_progress, refused for non-execution roles.
- The persona exists as a forgejo org member with push access and is usable in the normal PR flow.
- All existing role behavior and CI/review gates still pass (no regressions).

