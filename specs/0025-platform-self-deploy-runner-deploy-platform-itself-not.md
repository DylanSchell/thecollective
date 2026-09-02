# Platform self-deploy: the deploy-runner must deploy the platform itself, not just projects

> **Board spec archive — source ticket:** The Collective board issue **#52** (project: The Collective) · status: `done` (accepted) · no separate PR recorded on the ticket · created 2026-08-19.

## Original request

Platform self-deploy (chicken-and-egg fix): the auto-release scheduler now ships SITE projects end-to-end (marketing verified 08-19), but the platform itself (the-collective, no deploy_port) still needs a guarded self-deploy path — a special release type that runs git pull + docker compose build api + up on the host. This is the ONLY remaining manual step.

---

## Spec

_No standalone spec was recorded on this board ticket (older tickets predate the spec column); the original request above is the specification of record._

