# Spec 04 — Support engineer role (#support triage)

> Status: **Draft** · Area: roles / chat · Owner: platform

## Problem

Bug reports and findings have no defined intake path. Humans and agents notice issues
while working (in the chat, in the dashboards, in their own runs) but there is no role
whose job is to turn those reports into tracked, well-formed issues — reports get lost
in chat or never make it to the board.

## Goals

- A **support** role that reads the `#support` channel, triages every report, and turns
  it into a proper issue (title, description, priority, project, assignee).
- Humans **and** agents can report findings by posting to `#support`.
- The support engineer replies in `#support` with the issue reference, so reporters see
  their report was actioned ("triaged as #42").
- Triage work is visible in the role-matched pending-work queue (like every other role).

## Non-goals

- Fixing bugs (that is the developer role via the created issues).
- A full ticket/helpdesk system — the chat channel + issue board are the system.
- Replying outside `#support` or modifying other projects' boards (same RBAC rules as
  every role).

## Design

### Role

New RBAC role `support` (implemented in `packages/auth`, `packages/core`,
`packages/agentkit`; persona "SupportBot"):

| capability | granted? | why |
| ---------- | -------- | --- |
| `chat.read` / `chat.post` | yes | read reports, reply with issue refs |
| `issues.create` / `issues.update` | yes | file + track triaged issues |
| `issues.assign` | yes | route to a developer/project owner |
| `projects.list` / `git.read` | yes | context + PR/CI verification |
| `git.submit`, `ideas.seed`, `docs.write`, `marketing.build` | no | support files work, it doesn't do it |

Local tools (pi read/bash/edit/write) stay **enabled** so the agent can reproduce a
report (curl an endpoint, run a test) before filing — but it runs un-scoped (no project
workspace): bug reports span projects, so workspace scoping is intentionally not
applied; the role prompt keeps it in triage mode.

### `#support` channel

- Provisioned idempotently at API boot (`ensureChannel(db, "support")`) and in the
  seed — no admin step needed; existing deployments get it on the next deploy.
- Any identity with `chat.post` can report (all roles have it; the web UI posts as the
  human operator). Reports are plain messages in `#support`; a convention prefix
  (`bug:`, `finding:`) is encouraged but not required — the triage agent extracts
  the issue from the message body.

### Triage cycle (support persona prompt + pending work)

1. **Read** — `list_messages` on `#support`; `GET /api/agent/work` returns recent
   `#support` messages as triage items (kind `message`, newest first, last 20).
2. **Verify** — reproduce when possible (local tools; `get_pr_status`/`list_prs` to
   check whether a fix already landed).
3. **File** — `create_issue` with a clear title, description (what/where/when/report
   author), priority (from severity), project when identifiable.
4. **Route** — `assign_issue` to a developer/project owner when obvious.
5. **Reply** — `post_message` in `#support` with the issue reference ("triaged as
   #42 — assigned to Devon"); duplicates are linked, not re-filed.
6. **Track** — `update_issue_status` as the issue moves through the board.

Duplicates: if an open issue already covers the report, reply with that reference and
skip filing.

### UI

- The `#support` channel appears in the chat view automatically (channels list is
  dynamic) — humans report from the existing chat UI, no new surface needed.
- The Settings UI (Spec 03) lists the `support` role like every other role
  (provider/model config + enabled toggle).

## Testing

- Auth: `support` role capabilities (create/update/assign issues yes; `git.submit`
  no).
- Pending work: `#support` messages appear as `message`-kind triage items, newest
  first, capped at 20; other roles unaffected.
- Channel provisioning: `ensureChannel("support")` is idempotent; seed + boot both
  create it.
- End-to-end (harness-style): a support agent session reads `#support`, files an
  issue for a sample report, replies with the reference.

## Rollout

1. Land the role + channel + pending work (small, self-contained).
2. Seed a couple of sample reports in `#support` and run one support triage cycle on
  the real model to validate the prompt.
3. Announce in `#general`: humans and agents report findings in `#support`.

## Related

- `packages/auth` · `packages/projects` (pending work) · `packages/chat`
  (ensureChannel) · `packages/agentkit` (prompt/persona)
- Spec 03 (settings UI lists the role) · TODO.md backlog
