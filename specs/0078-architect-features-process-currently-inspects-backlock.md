# Feature request: the Architect Features process currently inspects the backlock for duplicates, b

> **Board spec archive — source ticket:** The Collective board issue **#203** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#255** · created 2026-08-29.

## Original request

## Feature request
**Submitted via:** public feature-request form

the Architect Features process currently inspects the backlock for duplicates, but clearly the architect is not inspecting the project it's trying to create a new idea for. if the architect would inspect the git log, it would discover more potential duplicates to avoid. make sure the architect sees the project git log before it can suggest an idea for that project.

---

## Spec

## Spec: Architect must inspect the project git log before suggesting a feature

### Problem
The Architect Features process currently de-duplicates a new feature suggestion only against the project's **open backlog**. It does not inspect the project's **git history**, so the architect can re-suggest a feature that was already built and shipped (and is visible only in commit log / released code). This produces duplicate idea requests for work that already exists.

### Goal
Before the architect finalizes a new feature suggestion for a project, it must inspect that project's git history (commits, and where useful the file tree / README) and cross-reference the proposed idea against what already exists. If a matching feature is found in the project's history, the suggestion is suppressed and the requester is told the feature already exists.

### Acceptance criteria
- **AC1 — Git log fetched before suggestion:** When the architect begins a feature-suggestion request for a project (any project that has a git repo attached), the workflow fetches the project's recent git history (e.g. last N=100 commits on the default branch) before drafting the idea. Projects without a repo are handled as today (no git check).
- **AC2 — Cross-reference against history:** The proposed feature's title + description are compared against commit messages and file-tree changes in that history. A match (same feature already implemented) marks the idea as a duplicate of existing work.
- **AC3 — Duplicate suppression with rationale:** When a duplicate is found in git history, the architect does **not** create/advance the idea; it records the outcome (e.g. in the issue/thread) citing the specific commit(s) or files that already implement it, and keeps the feature-request issue in the backlog with a clear "already implemented — see commit X" note.
- **AC4 — Backlog check retained:** The existing backlog duplicate check remains the first step. The git-log check runs after it, so a suggestion must pass both (no backlog duplicate AND no history duplicate) to proceed.
- **AC5 — No false-positive on generic terms:** The match is a heuristic (keywords in commit messages + touched file paths), not a strict string match; the architect must use judgment and only suppress when the evidence clearly indicates the feature already exists. Ambiguous cases proceed as a normal suggestion.

### Implementation notes (for the implementer)
- Add a git-log retrieval step to the architect's feature-suggestion tooling: fetch recent commit history (subject + body + changed file paths) for the target project's default branch via the existing git-host integration used elsewhere in the Collective.
- Surface that history to the architect in the same tool context where the backlog duplicate-check happens, so the same "duplicate?" evaluation covers both sources.
- Where the architect records its duplicate-check outcome, extend the note to include the git-based finding (commits/files) alongside any backlog finding.
- Keep behaviour backwards compatible: no change for projects with no repo; no change to the one-shot duplicate path.

### Out of scope
- Automatically closing/archiving already-shipped backlog items (that is a separate cleanup task, not part of this change).
- Changes to how releases are built or deployed.

