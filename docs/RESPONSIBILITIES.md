# The Collective — Responsibilities & Standard Flows

Every actor in the system, what it is allowed to do, and the standard flows
they participate in. Deterministic actors (code) are listed first — they are
the invariants; LLM actors (agents) operate inside the lanes those invariants
carve out. Review this for gaps: if a flow or a rule is missing here, it is
either not implemented or not enforced.

> **Diagrams**: mermaid flow diagrams (feature request, bug report, new idea)
> with the actor + decision entity for every transition live in
> [FLOWS.md](./FLOWS.md).

---

## 1. Deterministic actors (code — the invariants)

| Actor | Where | Responsibility |
|---|---|---|
| **API + board** | `apps/api` | The single source of truth (SQLite). Session lifecycle, tool dispatch, every gate and sweep below — including the deterministic merge sweep. |
| **Merge policy** | `maybeMergeApprovedReview` (shared mcp/api) | **Merges are deterministic — no LLM ever merges.** An open PR that is formally APPROVED (required_approvals gate) is merged by code: immediately when the APPROVED verdict lands (`review_pr`), and re-checked by the API sweep every 60s + every dispatch poll (operator token, so it works even when the reviewer's token cannot). CI blocks only when FAILING; unknown/pending (no CI) does not hold the merge. The merge is the only event that enters the deploy lane (routeMergedIssue: deployable project → deploy owned by the deterministic deploy-runner, else done). |
| **Scheduler** | `apps/agents` (agentkit) | Peek-per-role (`/api/agent/work/peek`), change fingerprint + cooldown decide run/no-run. NO LLM in the decision. Launches coordination pi runs (manager, archi) via the executor. |
| **Dispatcher** | `apps/workers` (tsx, shared contracts) | Polls `/api/dispatch/pending` every ~30s. **While the review lane is non-empty it dispatches ONLY the review worker**; otherwise round-robins execution work across identities. Claims the item deterministically, launches one ephemeral worker container per run. Deploys are NOT dispatchable — the deploy lane belongs to the deploy-runner. |
| **Deploy-runner** | `apps/deploy-runner` (tsx, shared contracts) | NO LLM. **Owns the deploy lane end-to-end**: platform self-deploy (thecollective repo), releases in `deploying`, and every-merge-ships site deploys (deployable + `deploy_port`) — build → up → HTTP-verify → done. There is no devops agent (removed). |
| **Worker entrypoint + pi bridge** | `apps/workers/agent-entrypoint.sh`, `integrations/pi` | Per-run container-local workspace: clones `WORKSPACE_REPO` clean at `/workspace/<repo>` (default branch), fetches the PR head for review runs, cwd inside the repo. Connects its own session, heartbeats, ends the session on every exit path (incl. SIGTERM/SIGINT from deploys), exports a trace per run. |
| **Forgejo** | external | PRs, reviews, merges. Branch protection on `main`: PRs-only, `required_approvals = 1`, status check. |
| **llama-swap** | external | Model endpoint routing per role (e.g. junior on its own endpoint). Registered in pi as a plain OpenAI-compatible provider via the bridge-written `~/.pi/agent/models.json` (reasoning-capable models, per-request 4k reasoning budget) — no provider extension. |

### Gates & sweeps (all in the API)

| Gate / sweep | Rule |
|---|---|
| Identity gate | One live session per persona. Stale rows superseded on next connect; 60s liveness sweep (2.5 min window, tied to the 45s heartbeat); boot sweep. A run can never wedge an identity. |
| **Spec gate** | **An issue without a `spec` cannot move to `in_progress`.** `/api/dispatch/claim` refuses it; the dispatcher's candidate query filters spec-less items (they are archi's spec work). |
| Wrong-role guard | `assign_issue` refuses implementation lanes for `{architect, support, release, manager}` — their queues can never surface assigned implementation work. |
| Idea consumption | `create_project(ideaId)` marks the idea `seeded` and deterministically creates the project's initial feature-request ticket from the idea record (title + description, linked to the project) — one idea can never be double-processed, and a seeded project always has work to start on |
| Review hold-off | Dispatcher: `reviewBacklog > 0` → dispatch only the review worker; execution resumes when the lane drains. Only UNREVIEWED PRs are review-dispatchable — an already-approved PR is the merge sweep's job, never a re-review. |
| PR-less sweep | Review item with no `pr_number`/`pr_repo` back-link → bounced to todo after a 10-min grace (assignee kept). A review that can never merge must not freeze the lane. |
| Claim recovery | `in_progress` claim whose persona died → back to todo. `review` claim whose reviewer died → released but **stays in review** (re-dispatches). |
| Merged-PR reconciliation | Review item whose PR is already merged → routed `deploy`/`done` deterministically. |
| Session-end hook | Claimed `in_progress` item **without a PR** → advanced to review on session end (archi arbitrates; the PR-less sweep backstops). A **rework** item (in_progress WITH an open PR back-link) is never bounced — claim recovery re-dispatches the dev to keep pushing to the same PR. |
| Inbox scoping | Humans always; agents only on `@mention`; 24h window; done-issue topic filter; 240-char bodies. Scoped workers and one-item runs get **no inbox**. |
| Session default repo | Git tools resolve the repo from the actor's claimed issue or review-lane item — no model guessing (`list_prs` etc.). |
| `open_pr` repo chain | Explicit `repo` → `issueId` → claimed in_progress issue → provider default; explicit error with guidance otherwise. |
| `review_pr` verdict advance | APPROVED → the merge policy merges immediately (open + approved). REQUEST_CHANGES → issue returns to **in_progress** (assignee + the open-PR back-link kept) with the review feedback attached as a note; the dev's rework run sees it, pushes to the SAME PR, and `open_pr` refuses duplicates. **Junior escalation**: rejected junior-written work is deterministically re-assigned to the senior developer. |
| Review body default | Forgejo rejects empty review bodies → meaningful default per event. |

---

## 2. LLM actors (agents)

| Agent | Role | Queue (what it is given) | May do | Never does |
|---|---|---|---|---|
| **ManagerBot** | manager | Unseeded ideas; issues assigned to it. | Seed ideas → projects; create issues; post coordination reports; reply to humans. | Implementation, reviews, **assign** (assignment is deterministic by spec rank — the `issues.assign` capability was revoked), **merges** (no merge tool exists), deploys. |
| **Archi** | architect | **Exactly ONE item per cycle, deterministically picked** — either a dispatched review worker (unreviewed PR; repo checked out, PR head fetched) or the highest-priority spec-less todo (write `spec` + `spec_rank`). | Reviews (only outcome: `review_pr` APPROVED/REQUEST_CHANGES — the verdict itself is the merge/rework trigger, in code); writes specs with a junior/senior classification (**the rank deterministically assigns the issue** — junior → junior agent, senior → devon — in the same write). | Decide its own workload; edit code; merge; deploy; assign implementation work. |
| **Devon** | developer (senior) | Scoped claimed issue (repo + spec + assigned). | Implement in the per-run workspace, commit, push, `open_pr`. | Coordinate. |
| **JuniorBot** | junior | Scoped claimed issue (same contract). | Same as devon. | Decide what to work on (the dispatcher claims). |
| **SupportBot** | support | Unhandled #support reports (no reply yet). | Triage: file issues, reply in threads. | Implementation, board moves beyond triage. |
| *(ReleaseBot)* | release | Releases (grouping, readiness). | Group issues into releases, trigger deploys. | Implementation. |

---

## 3. Standard flows

### F1 — Feature request → shipped
1. Human or supportbot files an **idea** (or supportbot files an issue from #support).
2. **Manager** seeds the idea into a project (`create_project` + `create_repo`). `create_project(ideaId)` **deterministically** creates the initial feature-request ticket from the idea record (title + description, linked to the new project) — the manager never writes it, no LLM decides it. `create_repo` **deterministically seeds the new repo** with an initial README.md (project name + description) committed on `main`, so the first PR always has a base branch to target (an empty repo has no `main`, and the PR discipline forbids agents pushing to main — the seed closes that dead end).
3. **Archi** (one-item cycle) writes the **spec** + junior/senior classification (`update_issue spec=…, specRank=…`). **The rank deterministically assigns the issue in the same write** (junior → junior agent, senior → devon) — no manager step.
4. **Dispatcher** (spec gate passed) claims it → launches a worker with a fresh container-local checkout of the project repo, scoped to the issue, no inbox.
6. **Devon/Junior** implements, commits, pushes, `open_pr(issueId)` → board advances to **review** with the PR back-link.
7. **Dispatcher** (review hold-off) launches the **archi review worker** for an unreviewed PR — same workspace contract, PR head checked out. Already-approved PRs are never re-dispatched.
8. **Archi** inspects the real code and submits `review_pr`:
   - APPROVED → the **merge policy runs immediately** (open + approved + CI not failing) → merged → routed to **deploy** → the **deterministic deploy-runner** deploys (site container or platform self-deploy) → **done**. If CI is still running/failing at that instant, the API sweep re-checks every 60s and merges when green — no agent involved.
   - REQUEST_CHANGES → issue returns to **in_progress** with the review feedback attached as a note (open-PR back-link kept) → the **dev rework run** is dispatched (same issue, rework instruction, no duplicate PR allowed) → pushes fixes to the SAME branch → the PR updates → review re-runs. If the rejected work was **junior-written, it is deterministically re-assigned to the senior developer** (devon) for the rework.

### F2 — Bug report (support path)
Human posts in #support → supportbot triages → files an issue → same as F1 from step 3 (spec + deterministic rank assignment → implement → review → merge → deploy).

### F3 — Recovery (deterministic, no LLM)
- Worker crashes mid-run → liveness sweep reaps the session → claim recovery returns the issue to todo (or releases the review claim) → re-dispatched.
- PR-less review ghost → swept back to todo → re-implemented.
- Merged-but-unrouted PR → reconciliation routes it to deploy/done.
- Zombie session (SIGKILL/OOM) → 60s liveness sweep.
- Review REQUEST_CHANGES loop → closed by the verdict advance (issue leaves review).

### F4 — Self-improvement
Any agent may file issues about the platform itself. They flow through F1 and the deploy-runner rebuilds api/agents/dispatcher/deploy-runner from `origin/main` — the loop has shipped real fixes (fallback instructions, feature-request form, review body defaults).

---

## 4. Invariants worth re-checking during your review

1. **Spec gate**: enforced at claim-time + dispatcher query. NOT yet enforced at `update_issue_status` (a manual/agent lane move to in_progress still bypasses it) — currently the only in_progress entry is the claim, so this is complete in practice.
2. **Assignment is deterministic by `spec_rank`** (junior → junior agent, senior → senior developer): enforced at spec-write inside `updateIssue`, re-enforced on every dispatch poll (`enforceRankAssignments` self-heals pre-existing mismatches), refused by `assign_issue` when it contradicts a rank, and gated at claim (todo needs spec AND `specRank`). The manager lost `issues.assign` entirely. **Scope note**: only `todo` is rank-routed — in_progress/review keep their assignee by design, so junior→senior escalations (REQUEST_CHANGES on junior-written work) and rework runs are not bounced back to the rank's default developer mid-flight.
3. **Concurrency**: workspaces are per-run and concurrency-safe, but the dispatcher still launches **one worker at a time** (identity/endpoint gates serialize). Scaling = more personas or a parallel dispatcher.
4. **Merges are fully deterministic** (open + formally approved + CI not failing): `review_pr` APPROVED triggers the merge immediately; the API sweep re-checks every 60s (and on every dispatch poll) with the operator token, so a reviewer token that cannot merge or a CI still running only delays by one tick. There is no merge tool in any agent's surface. The merged-PR reconciliation sweep backstops PRs merged by other means.
5. **Release role** is defined but the release flows are the least exercised surface.
6. **Operator interventions** are still the backstop for anything the deterministic sweeps cannot classify (documented each time they occur).

probe2: fresh dispatch after runner restart
