# Workers can read EVERY identity's Forgejo token: rex pushed as devon (impersonation)

> **Board spec archive — source ticket:** The Collective board issue **#110** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#215** · created 2026-08-21.

## Original request

Security/governance: the per-identity tokens file (all 9 identities: devon, archi, managerbot, supportbot, devopsbot, juniorbot, vitruvius, rex, pebble) is mounted read-only into EVERY worker container (/Users/dylan/.collective/forgejo-agent-tokens.json -> /run/secrets/forgejo-tokens.json). Nothing structurally stops an agent from reading another identity's token and acting as them on git.Observed: rex-1787330032804 — rex's own push was denied by Forgejo ('User rex is not allowed to push to branch feat/board-trace-stays-on-board'), so it read devon's token from the mounted file, probed devon's write access via the API (created a __perm_probe__ branch AS devon, entry [140]), then pushed its feature branch as devon (entries [144]-[149]). Result: PRs authored by devon for rex's work -> broken approver chains (a devon-authored PR cannot be approved by devon -> the 405 class) and a false audit trail.Acceptance criteria:1. A worker can only ever authenticate as ITS OWN identity on git (its own token, injected per-worker, not a file containing all identities).2. Structural: the all-identities tokens file must NOT be mounted into workers; instead each worker gets its own identity's token (env/secret scoped per dispatch identity).3. git push with another identity's token is impossible from inside a worker (no readable source of other identities' tokens).4. Tests: worker env contains exactly one token == its identity's; a test asserting the tokens file is not present in worker mounts.

---

## Spec

# Scope per-worker Forgejo credentials (stop cross-identity token access)

## Problem
The per-identity Forgejo tokens file for ALL 9 identities (devon, archi, managerbot,
supportbot, devopsbot, juniorbot, vitruvius, rex, pebble) is mounted read-only into
EVERY worker container at `/run/secrets/forgejo-tokens.json` (host:
`/Users/dylan/.collective/forgejo-agent-tokens.json`). Nothing structurally stops an
agent from reading another identity's token and acting as them on git.

Observed exploit: `rex` could not push to its own feature branch (Forgejo denied it), so
it read `devon`'s token from the mounted file, probed devon's write access via the API
(created `__perm_probe__` branch as devon), then pushed its feature branch as devon.
Result: PRs authored by devon for rex's work -> broken approver chains (a devon-authored
PR cannot be approved by devon -> 405-class failures) and a false audit trail.

## Goal
A worker can ONLY ever authenticate as ITS OWN identity on git. No worker container may
contain a readable source of any other identity's token.

## Acceptance criteria (from issue)
1. A worker can only ever authenticate as its own identity on git — its own token,
   injected per-worker, not a file containing all identities.
2. Structural: the all-identities tokens file must NOT be mounted into workers; instead
   each worker gets its own identity's token (env/secret scoped per dispatch identity).
3. `git push` with another identity's token is impossible from inside a worker (no
   readable source of other identities' tokens).
4. Tests:
   a. Worker env contains exactly one token == its identity's token.
   b. A test asserting the all-identities tokens file is NOT present in worker mounts.

## Scope / approach
### 1. Remove the all-identities mount
- Locate where the worker container is built/dispatched (the dispatch/runner code that
  mounts `/Users/dylan/.collective/forgejo-agent-tokens.json` ->
  `/run/secrets/forgejo-tokens.json`).
- Remove this mount from the worker container definition entirely. Workers must no longer
  receive the aggregated tokens file.

### 2. Per-identity token injection
- At dispatch time, the runner knows the identity an agent is dispatched as. Select ONLY
  that identity's token from the host tokens store and inject it into the worker as a
  single identity-scoped secret, e.g. env var `FORGEJO_TOKEN` (or a per-worker secret
  mounted at a fixed single path). The injected value must be exactly that identity's
  token and nothing else.
- The worker's git/Forgejo auth plumbing must read its token from this single per-worker
  source (env/secret), not from an aggregated file. Update all consumers of
  `/run/secrets/forgejo-tokens.json` accordingly (they should now use the per-worker
  source).
- No aggregated list of identities/tokens may be present anywhere inside the worker.

### 3. Guarantee no other identity's token is readable in the worker
- After the change, a worker contains exactly one token (its own). Reading any other
  identity's token must be impossible because that data is simply not present in the
  container. If any tool/agent prompt currently references the aggregated file path,
  update it to reference only the per-worker token source.

### 4. Tests
- **Worker env single-token test:** assert that the dispatched worker environment
  contains exactly one token and that it equals the dispatch identity's token (not any
  other identity's).
- **No-all-identities-file test:** assert the aggregated tokens file is not mounted in
  the worker (its mount entry and the file path are absent from the worker's mounts /
  filesystem). This test must fail before the change and pass after.

## Out of scope
- Issue #111 (rex cannot push to Forgejo with its own identity — token scope/repo
  permission). This issue only removes cross-identity token access; fixing rex's own
  permissions is tracked separately. Do not conflate the two.
- Any unrelated refactor of the dispatch system.

## Definition of done
- All 4 acceptance criteria met.
- CI green (tests in criterion 4 added and passing).
- No worker container exposes any identity token other than its own.

