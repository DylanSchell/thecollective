# Feature request: The Architect Feature still comes up with duplicate ideas that were rejected in

> **Board spec archive — source ticket:** The Collective board issue **#239** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#265** · created 2026-08-29.

## Original request

## Feature request
**Submitted via:** public feature-request form

The Architect Feature still comes up with duplicate ideas that were rejected in the past, is the prompt that the architect uses aware of rejected issues ( deleted issues ), and is it aware of features that were implemented earlier? ( I asked to add the git commit list for (feat) commits.

---

## Spec

# Spec: Make the Architect's feature-suggestion workflow consult the rejected-ideas registry and merged-features log

## Context / Problem
Feature-request form reports that the Architect still proposes ideas that were rejected in the past (rejected ideas are recorded in a persistent rejected-ideas registry, even when their describing issue was deleted), and proposes features that were already implemented and shipped on the project's main branch. The platform already exposes the two data sources the architect needs: a rejected-ideas registry and the merged feat-commit log (conventional `feat:` commits). The gap is that the architect's feature-suggestion path is not guaranteed to consult both before writing a suggestion, so duplicates still slip through.

## Goal
Make duplicate-avoidance a hard, enforced step of the architect's feature-suggestion workflow. When the architect is asked to turn a feature-request issue into a concrete suggestion, it MUST check all three sources of truth first — and the resulting suggestion must be written only after those checks, with no duplicate of anything already rejected, already merged, or already in the open backlog.

## Requirements
1. **Rejected-ideas check.** Before writing any feature suggestion, the architect MUST query the rejected-ideas registry scoped to the target project. If the proposed feature (or a close variant) was previously rejected, the architect MUST NOT re-suggest it. If a related idea was rejected, the suggestion must explicitly note that prior rejection.
2. **Merged-features check.** Before writing any feature suggestion, the architect MUST consult the merged feat-commit log for the project's main branch (conventional `feat:` commits). The architect MUST NOT suggest anything already implemented/shipped.
3. **Backlog duplicate check.** Before writing any feature suggestion, the architect MUST review the project's open backlog/todo and MUST NOT suggest anything already tracked there.
4. **Ordering / gate.** These checks are mandatory and run before the suggestion text is produced. The workflow must not produce a suggestion until all three checks have been consulted. If the check cannot run (no repo / no registry), the architect must say so rather than guessing.
5. **Suggestion contents.** The final suggestion (issue title + description) must be a concrete, implementable feature/improvement: scope, expected behavior, and acceptance criteria. It stays in the backlog; only the human operator moves a backlog item to todo.

## Acceptance Criteria
- Given a feature-request issue for a project whose main branch already contains a merged `feat:` commit matching the request, the architect does not re-propose it.
- Given a feature-request issue matching a previously-rejected idea in that project's registry, the architect does not re-propose it (and, where relevant, notes the prior rejection).
- Given a feature-request issue matching an item already in the project's open backlog, the architect does not duplicate it.
- The architect's workflow documentation/prompt makes the three mandatory checks explicit and ordered before suggestion generation.

## Out of Scope
- No changes to how rejected ideas are recorded or how feat commits are parsed (both exist).
- No product-code changes to the deployed platform beyond wiring the architect's suggestion workflow to the checks.

## Notes for the implementer
- This is primarily a change to the architect's feature-suggestion flow/prompt (the checks it must call before writing a suggestion) plus any thin validation that enforces the ordering.
- Keep the change self-contained to the architect suggestion path; do not alter unrelated agent roles.

