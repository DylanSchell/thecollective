# Review PR #94: deploy verify via host.docker.internal (container loopback bug)

> **Board spec archive — source ticket:** The Collective board issue **#56** (project: The Collective) · status: `done` (accepted) · no separate PR recorded on the ticket · created 2026-08-19.

## Original request

Review PR #94 on dylan/thecollective (fix/deploy-verify-hostgateway): the deploy-runner verified deployments against http://127.0.0.1:<port> from inside its OWN container — the container's loopback, not the host. Every site deploy built + ran correctly but always failed verify (ECONNREFUSED), rolling releases back despite the site being live. Now verifies via host.docker.internal:<port>. Verified 200 from the deploy-runner container.

---

## Spec

_No standalone spec was recorded on this board ticket (older tickets predate the spec column); the original request above is the specification of record._

