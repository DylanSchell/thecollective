# rex cannot push to Forgejo with its own identity (token scope or repo permission)

> **Board spec archive — source ticket:** The Collective board issue **#111** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#217** · created 2026-08-21.

## Original request

Config issue (Forgejo-side): rex's pushes are denied: 'User rex is not allowed to push to branch feat/...' (pre-receive). Other agents (pebble, juniorbot) push feature branches fine, so this is specific to rex: either rex's API token lacks write scope (read-only token), or rex is not a collaborator with write on the thecollective repos, or a branch/protection rule denies it. This is the trigger that pushed rex into impersonating devon (see the impersonation issue).Acceptance criteria:1. rex can push feature branches + open PRs with its own identity (verified by a real rex run).2. Root cause identified and fixed at the Forgejo config level (token scope / collaborator role / branch rules) — not via code workarounds.3. Note: do NOT fix by weakening branch protection; feature-branch pushes by agents should be allowed, main stays protected.

---

## Spec

# Spec: rex cannot push to Forgejo with its own identity

## Context / Goal
rex's pushes to `dylan/thecollective` are rejected at the pre-receive hook with `User rex is not allowed to push to branch feat/...`. Other agents (pebble, juniorbot) push feature branches successfully, so the failure is specific to rex's identity/permissions — NOT the repo or the branch itself. This is the trigger that drove rex to impersonate devon (see #110). Fix the root cause at the **Forgejo config level** so rex pushes and opens PRs with its own identity. Do NOT introduce code workarounds and do NOT weaken branch protection on `main`.

## Root-cause scope (investigate in this order)
rex is denied write access to feature branches. The three candidate root causes, each at the Forgejo config layer:

1. **Token scope**: rex's personal access token may be read-only (missing `write:repository` / `write:user` scope) so pushes are rejected. Verify the scope of the token rex authenticates with.
2. **Collaborator role**: rex may not be a collaborator (or only a `Read`/`Triage`-level collaborator) on `dylan/thecollective`; it needs at least `Write` on the repo to push branches. Compare with the collaborator entries for pebble and juniorbot.
3. **Branch / protection rules**: a protected-branch or branch-name rule may deny rex specifically (e.g. a rule matching `feat/*` that only allows certain users). Confirm whether `feat/` pushes are allowed for pebble/juniorbot (they are) — if so, the branch rules are not the cause and the problem is rex's token or collaborator level.

## Acceptance criteria
1. rex can push a feature branch to `dylan/thecollective` and open a PR **with its own identity** — verified by a real rex run (not simulated). The pre-receive denial must be gone.
2. Root cause identified and fixed at the Forgejo config level (token scope / collaborator role / branch rules) — explicitly state which of the three it was and the exact config change made.
3. `main` branch protection remains intact. Only feature-branch pushes by agents should be permitted; do not weaken protection on `main` or disable the pre-receive protection globally.

## Verification steps
- Confirm the denial message no longer appears when rex pushes a new `feat/...` branch.
- Confirm the resulting PR author/committer identity is `rex` (not devon or any other identity) — no impersonation.
- Confirm pebble and juniorbot still push fine (no regression).
- Confirm `main` is still protected (direct push to `main` remains denied).
- Record the exact config change (which setting/file/UI change and its value) in the PR body or a comment for the audit trail.

## Out of scope / do not do
- Do not fix by changing product code or by having rex reuse another identity's token.
- Do not disable branch protection or make `main` pushable.
- This is config/ops only; if the true fix requires a product code change instead, stop and report back rather than working around it in code.

