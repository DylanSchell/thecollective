# Feature request: issues in the "in review" state on the board should have a link to the open pull

> **Board spec archive — source ticket:** The Collective board issue **#91** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#198** · created 2026-08-20.

## Original request

## Feature request
**Submitted via:** public feature-request form

issues in the "in review" state on the board should have a link to the open pull request.

---

## Spec

## Spec: Board — issues in "in review" state should link to their open pull request

### Problem
Reported via the public feature-request form (issue #91). On the board, issues that are in the **"in review"** state do not surface their pull request — there is no link to the open PR that is awaiting review. The requester asks that issues in the "in review" column have a **link to the open pull request**, so a reviewer/operator can jump straight from a board card to the PR under review.

### Context
The Collective platform (`dylan/thecollective`, apps/web + apps/api). The Board view (`apps/web/src/.../Board`) renders issues grouped by status lane (todo / in_progress / review / deploy / done). When work is implemented, a developer opens a PR (the `open_pr` tool) which **auto-advances the issue to the review lane** (issueId passed on open). So an issue sitting in the review column corresponds to an open PR on its project's git repo. Today the board card for a review-lane issue gives no way to reach that PR; a reviewer must know the repo and PR number or find it elsewhere.

The git host (Forgejo) is reachable; PRs are listed via the existing PR tooling/API (`list_prs`, `get_pr_status`). The web app needs to surface, per in-review issue, the open PR and a clickable link to it.

### Scope (apps/web + apps/api on `dylan/thecollective`)
1. **Resolve the open PR for an in-review issue.**
   - Determine how the board card can know its PR. Options (pick the cleanest, prefer least new plumbing):
     - The review-lane issue already carries a reference to its PR (e.g. the issue's PR number/title from when `open_pr` advanced it), and/or
     - Resolve via the git host: given the issue's project → repo and the issue, find the open PR that references it (e.g. via the PR body/`Closes #N` or the issueId linkage already used by `open_pr`/`get_pr_status`).
   - Expose enough data for the web UI to render a link. Prefer a small API addition if the board payload doesn't already include it: e.g. the issues/board API returns, for each review-lane issue, the open PR number + a URL (or the fields needed to build the Forgejo URL) when one exists, and a clear "no PR" state when there isn't one.
2. **Board link on in-review cards.**
   - For each issue in the **review** lane that has an open PR, render a **link to that pull request** on the card (e.g. a "PR #N" / "View pull request" chip/button that opens the PR in a new tab). The link target is the git-host URL for the PR (repo + PR number).
   - The link should be visible on the card in the review lane; clicking it opens the PR.
   - Issues in the review lane **without** an open PR (e.g. review-tracker items, or a PR already closed/merged) show **no link** (or a subtle "no PR" state) — never a broken link.
   - Do not change cards in other lanes (todo / in_progress / deploy / done) unless a PR link is already shown; this change is specifically about surfacing the open PR for in-review items.
3. **Do not change** the board's drag/reorder, status-transition rules, review workflow, merge behavior, or agent tooling/roles. This is a presentation/discoverability change on the board.

### Acceptance criteria
- An issue in the review lane that has an open PR shows a clickable link to that PR on its board card.
- Clicking the link opens the open pull request on the git host for the issue's repo (correct repo + PR number).
- A review-lane issue with no open PR shows no broken link (clean no-PR state).
- Cards in other lanes are unaffected.
- `pnpm --filter api build` / typecheck and `pnpm --filter web build` / typecheck pass; existing test suite stays green (add a test: review-lane issue with an open PR resolves a PR link; without one resolves none).
- PR opened on `dylan/thecollective` and moved to review.

### Out of scope
- Changing review/merge workflow, status transitions, or the deploy lane.
- Rendering PR details (comments, CI status) on the board — just the link.
- Changes to agent tooling or roles.

