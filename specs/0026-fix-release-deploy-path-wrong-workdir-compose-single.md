# Review PR #91: fix release deploy path (wrong workDir + compose for single-container sites)

> **Board spec archive — source ticket:** The Collective board issue **#53** (project: The Collective) · status: `done` (accepted) · no separate PR recorded on the ticket · created 2026-08-19.

## Original request

Review PR #91 on dylan/thecollective (fix/deploy-release-path): the auto-release scheduler (PR #90) created releases and triggered deploys, but deployRelease() computed workDir as /deploy/<repo> (the checkout is at /deploy/data/workspace/<repo>) and used docker compose build/up — but aircade/marketing are single-container sites with no compose file. Every release deploy failed with 'spawn docker ENOENT' (bad cwd) and releases rolled back.

Now deployRelease uses the same site convention as the deploy lane: build thecollective/<repo>:local from /deploy/data/workspace/<repo>, run container on the project's deploy_port, verify HTTP 200.

---

## Spec

_No standalone spec was recorded on this board ticket (older tickets predate the spec column); the original request above is the specification of record._

