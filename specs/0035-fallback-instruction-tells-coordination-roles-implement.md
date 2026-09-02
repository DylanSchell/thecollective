# fix(pi-bridge): fallback instruction tells coordination roles to IMPLEMENT issues hands-on

> **Board spec archive — source ticket:** The Collective board issue **#62** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#118** · created 2026-08-19.

## Original request

Observed: support agent reasoning contained execution instructions despite its role prompt forbidding product code ("You never write product code or make deployments; you file and track the work").

Root cause (integrations/pi/src/agent.ts):
1. The fallback instruction (no ISSUE_ID, ~line 120) says: "Pick the highest-priority open issue in scope and IMPLEMENT it hands-on in the workspace (edit files, commit, push, open a PR). If nothing can be implemented, take a useful coordination action." — an execution-role instruction applied to EVERY role that runs through the pi worker path unscoped.
2. COORDINATION_ONLY is Set(["manager","team-lead"]) — support/architect/release/devops/marketing/documentation are treated as execution roles in the pi bridge: they receive local coding tools (read/bash/edit/write) plus the implementation framing, contradicting their system prompts (architect: "YOU NEVER IMPLEMENT"; release: "You are coordination-only: you never write code"; support: never writes product code).

Impact: when a coordination-only role is launched as a pi worker without a scoped ISSUE_ID (e.g. supportbot in the dispatcher pool), it may pick an issue and try to implement it in the workspace — wrong role behavior, untruthful board state risk.

Expected fix: make the fallback instruction role-aware (coordination roles: act only through Collective tools, file/track issues, reply in threads — never edit source; execution roles keep the implement-issue framing), and expand COORDINATION_ONLY (or a role capability flag) to match the role prompts: manager, team-lead, architect, support, release are coordination-only in the pi bridge.

---

## Spec

_No standalone spec was recorded on this board ticket (older tickets predate the spec column); the original request above is the specification of record._

