# Agents

> See also: [docs/README.md](docs/README.md) for the full documentation index,
> [docs/TOOLS.md](docs/TOOLS.md) for the tool reference, [docs/LLM.md](docs/LLM.md) for
> configuring the model endpoint.

## Board specs & accepted work — read this first

There are two spec layers in this repository:

- **`docs/specs/` — foundational design specs.** `Spec 01–07` (e.g.
  `03-role-agent-settings-ui.md`), written by the architect when the major
  platform subsystems were designed. Board tickets reference these as
  "(spec NN)".
- **root-level `specs/` — per-ticket archive of accepted board work.** Every ticket
  accepted (status `done`) on The Collective's **own** board (project
  "The Collective") is archived here as one file, `NNNN-<slug>.md`, numbered
  **0001 → 0102** in board order (4-digit, zero-padded so the
  files sort properly). Each file records the source board ticket id, the
  original request, and the ticket's spec body when it carried one.

### Rule (operator directive): implement board features spec-first

Whenever a feature/ticket is implemented from the board — for this repo above
all — the **very first step, before writing any code, is to replicate the
ticket's spec into `specs/` in the same manner as the files already there**:

1. Number it with the source ticket's **board issue id** (same zero-padded
   `NNNN-` format: pad to **4 digits**, larger ids pass through). Board issue
   ids come from ONE shared auto-incrementing sequence, so two agents archiving
   different tickets concurrently can never pick the same number (the old
   "highest `NNNN-` prefix + 1" rule raced). A number may repeat across repos /
   legacy batches — that is fine, the slug is part of the filename.
2. Name it `specs/NNNN-short-kebab-slug.md` (slug from the ticket title).
3. Copy the board ticket's content in the established layout: `# <ticket
   title>`, a blockquote source line (board issue id / status / PR), the
   original request under `## Original request`, and the ticket's full spec
   under `## Spec`. Copy the spec text faithfully — it is the contract you
   implement against. If the ticket has no standalone spec, the description is
   the spec of record (say so, as the existing files do).
4. **Commit the spec file first**, then implement against it; keep the archive
   index below in sync.

**Who performs the spec-first file write (issue #517).** The spec-file archive
step above is now the **architect's**, not the developer's: when the architect
writes an issue's spec it also creates the feature branch, writes the
`specs/NNNN-<slug>.md` file (the exact same numbering + layout rules above),
commits and pushes it, and **records the branch and file on the issue**
(`update_issue specBranch=<branch>, specFile=<path>`; the two are persisted as
the `issues.spec_branch` / `issues.spec_file` columns). The developer is then
dispatched onto that **existing branch**, builds on it, and must **NOT** create
or commit the `specs/` file (it already exists there, and the spec text is
already in the issue) — so its context carries the spec only once.

**Fallback (unchanged legacy behavior).** When an issue carries **no** recorded
`spec_branch` (every pre-existing ticket, and any issue the architect specced
without a branch), the developer performs the spec-first write itself exactly as
before. The whole change is additive: the archive rules, numbering, and index
sync are reused verbatim — only the author of the spec-file commit changes.

Archive source: The Collective board, project "The Collective" — all accepted
(done) tickets, in board order, exported 2026-09-02. Note the archive also
includes the platform's early self-build tickets (chores, PR reviews,
verification items) that predate the spec column and carry their description as
the spec of record.

### Accepted-board-work archive index (in board order)

| Spec file | Ticket | What it required |
| --------- | ------ | ---------------- |
| [`0001-role-agent-settings-ui`](specs/0001-role-agent-settings-ui.md) | #19 | Role & agent settings UI (spec 03) |
| [`0002-junior-role-secondary-llm-endpoint-concurrency`](specs/0002-junior-role-secondary-llm-endpoint-concurrency.md) | #20 | Junior role on secondary LLM endpoint + per-endpoint concurrency (spec 05) |
| [`0003-releases-release-manager-deployment-automation`](specs/0003-releases-release-manager-deployment-automation.md) | #21 | Releases + release manager + deployment automation (spec 06) |
| [`0004-chore-2-concurrent-slots-issueid-repo-resolution`](specs/0004-chore-2-concurrent-slots-issueid-repo-resolution.md) | #24 | 2 concurrent slots + issueId repo resolution (PR #72) |
| [`0005-chore-dispatcher-round-robin-across-identities`](specs/0005-chore-dispatcher-round-robin-across-identities.md) | #26 | dispatcher round-robin across identities (PR #73) |
| [`0006-chore-dispatcher-true-round-robin-update-issue-tool`](specs/0006-chore-dispatcher-true-round-robin-update-issue-tool.md) | #31 | dispatcher true round-robin + update_issue tool (PR #75) |
| [`0007-live-work-indicator-dashboard-board`](specs/0007-live-work-indicator-dashboard-board.md) | #33 | live work indicator (dashboard + board) |
| [`0008-architect-review-only-never-dispatched-execution-worker`](specs/0008-architect-review-only-never-dispatched-execution-worker.md) | #34 | architect is review-only — never dispatched as execution worker |
| [`0009-lane-drag-reorder-prioritization`](specs/0009-lane-drag-reorder-prioritization.md) | #35 | in-lane drag reorder as prioritization |
| [`0010-lane-drag-reorder-prioritization-2`](specs/0010-lane-drag-reorder-prioritization-2.md) | #36 | in-lane drag reorder as prioritization |
| [`0011-sweep-zombie-session-rows-boot-dedupe-livework`](specs/0011-sweep-zombie-session-rows-boot-dedupe-livework.md) | #37 | sweep zombie session rows on boot + dedupe liveWork |
| [`0012-identity-gate-one-agent-one-active-session`](specs/0012-identity-gate-one-agent-one-active-session.md) | #38 | per-identity gate — one agent, one active session |
| [`0013-await-session-end-before-worker-exit-zombie-sessions`](specs/0013-await-session-end-before-worker-exit-zombie-sessions.md) | #39 | await session/end before worker exit (zombie sessions) |
| [`0014-seeding-idea-consumes-no-phantom-pending-ideas`](specs/0014-seeding-idea-consumes-no-phantom-pending-ideas.md) | #40 | seeding an idea consumes it — no phantom pending ideas |
| [`0015-deterministic-scheduler-gate-run-no-run-board-state`](specs/0015-deterministic-scheduler-gate-run-no-run-board-state.md) | #41 | deterministic scheduler gate — run/no-run from board state |
| [`0016-deploy-lane-between-review-done`](specs/0016-deploy-lane-between-review-done.md) | #42 | DEPLOY lane between review and done |
| [`0017-stuck-work-detector-stop-infinite-retry-loops`](specs/0017-stuck-work-detector-stop-infinite-retry-loops.md) | #44 | Stuck-work detector: stop infinite retry loops on unmergeable PRs (overnight… |
| [`0018-show-junior-release-role-config-rows-settings`](specs/0018-show-junior-release-role-config-rows-settings.md) | #45 | show junior + release role config rows in Settings |
| [`0019-forgejo-canonical-work-store-issues-first-collective`](specs/0019-forgejo-canonical-work-store-issues-first-collective.md) | #46 | Forgejo as canonical work store — issues-first, Collective as runtime (spec… |
| [`0020-enforce-deploy-lane-transitions-deterministically-no`](specs/0020-enforce-deploy-lane-transitions-deterministically-no.md) | #47 | Enforce deploy-lane transitions deterministically — no more agent judgment c… |
| [`0021-deterministic-assignment-unassigned-open-issues-be`](specs/0021-deterministic-assignment-unassigned-open-issues-be.md) | #48 | Deterministic assignment: unassigned open issues must be assigned within N c… |
| [`0022-deploy-runner-watches-deploy-lane-every-merge-ships`](specs/0022-deploy-runner-watches-deploy-lane-every-merge-ships.md) | #49 | deploy-runner watches the deploy lane — every merge ships automatically |
| [`0023-releases-wired-projects-issues-no-more-detached`](specs/0023-releases-wired-projects-issues-no-more-detached.md) | #50 | Releases wired to projects + issues (no more detached releases) |
| [`0024-fully-automated-release-scheduling-ui-escape-hatch`](specs/0024-fully-automated-release-scheduling-ui-escape-hatch.md) | #51 | fully automated release scheduling — UI is the escape hatch |
| [`0025-platform-self-deploy-runner-deploy-platform-itself-not`](specs/0025-platform-self-deploy-runner-deploy-platform-itself-not.md) | #52 | Platform self-deploy: the deploy-runner must deploy the platform itself, not… |
| [`0026-fix-release-deploy-path-wrong-workdir-compose-single`](specs/0026-fix-release-deploy-path-wrong-workdir-compose-single.md) | #53 | fix release deploy path (wrong workDir + compose for single-container sites) |
| [`0027-scheduler-reuses-rolled-back-releases-scopes-human`](specs/0027-scheduler-reuses-rolled-back-releases-scopes-human.md) | #54 | scheduler reuses rolled-back releases + scopes human override |
| [`0028-deploy-verify-retry-skip-non-site-projects`](specs/0028-deploy-verify-retry-skip-non-site-projects.md) | #55 | deploy verify retry + skip non-site projects |
| [`0029-deploy-verify-host-docker-internal-container-loopback`](specs/0029-deploy-verify-host-docker-internal-container-loopback.md) | #56 | deploy verify via host.docker.internal (container loopback bug) |
| [`0030-platform-self-deploy-issue-52`](specs/0030-platform-self-deploy-issue-52.md) | #57 | platform self-deploy (issue #52) |
| [`0031-self-deploy-v2-verification-workspace-based-build`](specs/0031-self-deploy-v2-verification-workspace-based-build.md) | #58 | Self-deploy v2 verification (workspace-based build) |
| [`0032-chat-ws-appends-messages-other-channels-open-channel`](specs/0032-chat-ws-appends-messages-other-channels-open-channel.md) | #59 | chat WS appends messages from other channels into the open channel |
| [`0033-test-add-get-api-ping-endpoint-returning-ok-true`](specs/0033-test-add-get-api-ping-endpoint-returning-ok-true.md) | #60 | add GET /api/ping endpoint returning { ok: true } |
| [`0034-test-add-explanatory-comment-packages-core-src-schema`](specs/0034-test-add-explanatory-comment-packages-core-src-schema.md) | #61 | add explanatory comment to packages/core/src/schema.ts |
| [`0035-fallback-instruction-tells-coordination-roles-implement`](specs/0035-fallback-instruction-tells-coordination-roles-implement.md) | #62 | fallback instruction tells coordination roles to IMPLEMENT issues hands-on |
| [`0036-direct-feature-request-form-board-issue-user-picks`](specs/0036-direct-feature-request-form-board-issue-user-picks.md) | #63 | Direct feature request form → board issue (user picks project + feature desc… |
| [`0037-consume-seeded-flag-board-converted-ideas-close-phantom`](specs/0037-consume-seeded-flag-board-converted-ideas-close-phantom.md) | #74 | Consume/seeded flag for board-converted ideas — close the phantom-pending-id… |
| [`0038-trace-verify-temp-item-remove-after-verification`](specs/0038-trace-verify-temp-item-remove-after-verification.md) | #77 | TRACE-VERIFY temp item (remove after verification) |
| [`0039-releases-page-filter-releases-by-selected-project`](specs/0039-releases-page-filter-releases-by-selected-project.md) | #86 | on the releases page, filter the releases by the selected project to remove… |
| [`0040-link-render-pi-traces-sessions-have-completed-d`](specs/0040-link-render-pi-traces-sessions-have-completed-d.md) | #87 | link ( and render ) the pi traces from the sessions that have completed, ( t… |
| [`0041-chat-page-always-show-most-recent-messages-channel`](specs/0041-chat-page-always-show-most-recent-messages-channel.md) | #88 | on the chat page, always show the most recent messages when a channel is sel… |
| [`0042-add-api-key-field-llm-endpoint-settings-at-moment-we-re`](specs/0042-add-api-key-field-llm-endpoint-settings-at-moment-we-re.md) | #89 | Add an API key field to the llm endpoint settings, at the moment we're only… |
| [`0043-add-spec-label-issues-carry-spec-click-these-issues-pop`](specs/0043-add-spec-label-issues-carry-spec-click-these-issues-pop.md) | #90 | add a "spec" label to issues that carry a spec, click on these issues should… |
| [`0044-issues-review-state-board-have-link-open-pull`](specs/0044-issues-review-state-board-have-link-open-pull.md) | #91 | issues in the "in review" state on the board should have a link to the open… |
| [`0045-done-column-board-have-most-recent-items-at-top-mak`](specs/0045-done-column-board-have-most-recent-items-at-top-mak.md) | #92 | The done column on the board should have the most recent items at the top to… |
| [`0046-there-no-way-delete-todo-item-needed-case-duplicates`](specs/0046-there-no-way-delete-todo-item-needed-case-duplicates.md) | #96 | There is no way to delete a todo item, this is needed in case of duplicates,… |
| [`0047-list-issues-tool-available-agents-lists-all-issues`](specs/0047-list-issues-tool-available-agents-lists-all-issues.md) | #98 | list_issues tool available to agents lists all issues, when an agent is inst… |
| [`0048-list-board-tool-available-agents-returns-too-much`](specs/0048-list-board-tool-available-agents-returns-too-much.md) | #99 | the list_board tool available to agents returns too much information, at the… |
| [`0049-add-dark-system-mode-collective-where-system-follow-sys`](specs/0049-add-dark-system-mode-collective-where-system-follow-sys.md) | #100 | Add a dark and system mode to the collective. where system should follow the… |
| [`0050-viewing-trace-board-page-tab-silently-changes-dashb`](specs/0050-viewing-trace-board-page-tab-silently-changes-dashb.md) | #101 | When viewing a trace from the "board" page, the tab "silently" changes to "d… |
| [`0051-board-has-filters-labels-but-no-way-actually-apply`](specs/0051-board-has-filters-labels-but-no-way-actually-apply.md) | #102 | The "board" has filters for labels, but no way to actually apply labels to i… |
| [`0052-rank-has-been-assigned-item-board-be-made-visible`](specs/0052-rank-has-been-assigned-item-board-be-made-visible.md) | #103 | When a rank has been assigned to an item on the board, it should be made vis… |
| [`0053-improve-deployer-system-prompt-seems-confused-about-s`](specs/0053-improve-deployer-system-prompt-seems-confused-about-s.md) | #105 | Improve the deployer system prompt. it seems confused about it's responsibil… |
| [`0054-items-board-have-severity-currently-always-seems-be`](specs/0054-items-board-have-severity-currently-always-seems-be.md) | #106 | Items on the board have a severity? currently it always seems to be "medium"… |
| [`0055-bound-list-messages-output-unread-first-24h-window-size`](specs/0055-bound-list-messages-output-unread-first-24h-window-size.md) | #107 | Bound list_messages output: unread-first / ≤24h window + size cap (like the… |
| [`0056-restrict-list-messages-access-support-role-tool-surface`](specs/0056-restrict-list-messages-access-support-role-tool-surface.md) | #108 | Restrict list_messages access to the support role (per-role tool surface) |
| [`0057-git-host-config-wiped-every-platform-self-deploy-all`](specs/0057-git-host-config-wiped-every-platform-self-deploy-all.md) | #109 | Git host config is wiped on every platform self-deploy: all git tools return… |
| [`0058-workers-read-every-identity-s-forgejo-token-rex-pushed`](specs/0058-workers-read-every-identity-s-forgejo-token-rex-pushed.md) | #110 | Workers can read EVERY identity's Forgejo token: rex pushed as devon (impers… |
| [`0059-rex-cannot-push-forgejo-its-own-identity-token-scope`](specs/0059-rex-cannot-push-forgejo-its-own-identity-token-scope.md) | #111 | rex cannot push to Forgejo with its own identity (token scope or repo permis… |
| [`0060-lane-background-color-dark-mode-white-something-close`](specs/0060-lane-background-color-dark-mode-white-something-close.md) | #124 | lane background color in dark mode is white, or something close to white, th… |
| [`0061-verify-you-indeed-running-bun-not-nodejs`](specs/0061-verify-you-indeed-running-bun-not-nodejs.md) | #153 | verify that you are indeed running on bun, and not nodejs |
| [`0062-done-column-seems-have-infinite-growth-since-these`](specs/0062-done-column-seems-have-infinite-growth-since-these.md) | #157 | The done column seems to have infinite growth. since these items are done, i… |
| [`0063-seeding-new-idea-currently-only-possible-dashboard-but`](specs/0063-seeding-new-idea-currently-only-possible-dashboard-but.md) | #165 | seeding a new idea is currently only possible from the dashboard, but the mo… |
| [`0064-empty-feature-request-make-change-triggers-rebuild`](specs/0064-empty-feature-request-make-change-triggers-rebuild.md) | #166 | Empty feature request, make a change that triggers a rebuild and redeploy, t… |
| [`0065-main-scheduler-uses-timer-tick-which-new-work`](specs/0065-main-scheduler-uses-timer-tick-which-new-work.md) | #167 | the main scheduler uses a timer tick on which new work is potentially schedu… |
| [`0066-watching-board-any-state-changes-tickets-not-reflected`](specs/0066-watching-board-any-state-changes-tickets-not-reflected.md) | #168 | When watching the board, any state changes to tickets is not reflected on th… |
| [`0067-seed-idea-button-move-top-bar-visible-all-pages-mo`](specs/0067-seed-idea-button-move-top-bar-visible-all-pages-mo.md) | #170 | The seed idea button should move to the top bar that is visible on all pages… |
| [`0068-there-be-architect-feature-button-top-bar-go-over-e`](specs/0068-there-be-architect-feature-button-top-bar-go-over-e.md) | #171 | There should be a architect feature button in the top bar that should: go ov… |
| [`0069-dashboard-there-links-source-repositories-each-project`](specs/0069-dashboard-there-links-source-repositories-each-project.md) | #172 | on the dashboard, there are links to the source repositories for each projec… |
| [`0070-migration-validation-dummy-add-small-api-migration`](specs/0070-migration-validation-dummy-add-small-api-migration.md) | #173 | MIGRATION VALIDATION DUMMY: add a small /api/migration-check endpoint that r… |
| [`0071-feature-board-filters-free-text-search-by-assignee`](specs/0071-feature-board-filters-free-text-search-by-assignee.md) | #174 | Feature: Board filters and free-text search (by assignee, priority, label, s… |
| [`0072-many-applications-developed-by-thecollective-have`](specs/0072-many-applications-developed-by-thecollective-have.md) | #185 | Many of the applications developed by thecollective have environment variabl… |
| [`0073-issues-collective-board-have-no-visual-indicator-what`](specs/0073-issues-collective-board-have-no-visual-indicator-what.md) | #186 | Issues on the collective board have no visual indicator what project they be… |
| [`0074-auto-generated-release-changelog-merged-prs`](specs/0074-auto-generated-release-changelog-merged-prs.md) | #190 | auto-generated release changelog from merged PRs |
| [`0075-public-activity-feed-project-changelog-view`](specs/0075-public-activity-feed-project-changelog-view.md) | #197 | public activity feed + per-project changelog view |
| [`0076-add-documentation-worker-there-apparantly-open`](specs/0076-add-documentation-worker-there-apparantly-open.md) | #201 | add documentation worker. there are apparantly open documentation tasks, but… |
| [`0077-issues-board-cannot-be-deleted-i-want-capability-delete`](specs/0077-issues-board-cannot-be-deleted-i-want-capability-delete.md) | #202 | Issues on the board cannot be deleted. I want the capability to delete issue… |
| [`0078-architect-features-process-currently-inspects-backlock`](specs/0078-architect-features-process-currently-inspects-backlock.md) | #203 | the Architect Features process currently inspects the backlock for duplicate… |
| [`0079-endpoint-cap-compare-host-port-not-full-url-path`](specs/0079-endpoint-cap-compare-host-port-not-full-url-path.md) | #206 | per-endpoint cap should compare host:port, not the full URL path |
| [`0080-now-seed-idea-button-present-top-bar-no-longer-needed`](specs/0080-now-seed-idea-button-present-top-bar-no-longer-needed.md) | #209 | Now that the seed idea button is present on the top bar, it is no longer nee… |
| [`0081-feature-live-agent-roster-health-dashboard`](specs/0081-feature-live-agent-roster-health-dashboard.md) | #215 | Feature: live agent-roster health dashboard |
| [`0082-dashboard-top-bar-fixed-place-but-other-pages-scrolls`](specs/0082-dashboard-top-bar-fixed-place-but-other-pages-scrolls.md) | #219 | on the dashboard the top bar is fixed in place, but on other pages it scroll… |
| [`0083-team-analytics-dashboard-cycle-time-throughput-agent`](specs/0083-team-analytics-dashboard-cycle-time-throughput-agent.md) | #223 | Team analytics dashboard: cycle time, throughput, and agent workload metrics |
| [`0084-architect-feature-currently-comes-up-ideas-have-been`](specs/0084-architect-feature-currently-comes-up-ideas-have-been.md) | #227 | the "architect feature" currently comes up with ideas that have been rejecte… |
| [`0085-docbot-senior-ranked-documentation-agent`](specs/0085-docbot-senior-ranked-documentation-agent.md) | #231 | DocBot as senior-ranked documentation agent (PR #264 merged) |
| [`0086-architect-feature-still-comes-up-duplicate-ideas-were`](specs/0086-architect-feature-still-comes-up-duplicate-ideas-were.md) | #239 | The Architect Feature still comes up with duplicate ideas that were rejected… |
| [`0087-add-keyboard-shortcuts-board-issue-actions`](specs/0087-add-keyboard-shortcuts-board-issue-actions.md) | #243 | Add keyboard shortcuts for the board and issue actions |
| [`0088-add-board-issues-export-csv-json`](specs/0088-add-board-issues-export-csv-json.md) | #249 | Add board/issues export to CSV and JSON |
| [`0089-architect-feature-still-suggesting-duplicate-topics`](specs/0089-architect-feature-still-suggesting-duplicate-topics.md) | #260 | The "architect feature" feature is still suggesting duplicate topics. just f… |
| [`0090-add-cross-project-global-search-across-issues-projects`](specs/0090-add-cross-project-global-search-across-issues-projects.md) | #278 | Add cross-project global search across issues, projects, releases, and PRs |
| [`0091-add-reusable-issue-templates-common-work-types`](specs/0091-add-reusable-issue-templates-common-work-types.md) | #294 | add reusable issue templates for common work types |
| [`0092-add-color-coded-issue-labels-tags-board-filtering`](specs/0092-add-color-coded-issue-labels-tags-board-filtering.md) | #302 | add color-coded issue labels/tags with board filtering |
| [`0093-fix-deleted-architect-features-suggestions-persist`](specs/0093-fix-deleted-architect-features-suggestions-persist.md) | #310 | deleted "architect features" suggestions must persist in the rejected-ideas… |
| [`0094-web-let-operator-supply-rejection-reason-deleting-idea`](specs/0094-web-let-operator-supply-rejection-reason-deleting-idea.md) | #313 | web: let the operator supply a rejection reason when deleting an idea (persi… |
| [`0095-add-recurring-scheduled-issues-created-template`](specs/0095-add-recurring-scheduled-issues-created-template.md) | #321 | add recurring scheduled issues created from a template |
| [`0096-booker-application-settings-empty-i-would-expect-see`](specs/0096-booker-application-settings-empty-i-would-expect-see.md) | #327 | The booker application settings are empty, I would expect to see the needed/… |
| [`0097-add-deleted-view-browse-restore-soft-deleted-issues`](specs/0097-add-deleted-view-browse-restore-soft-deleted-issues.md) | #338 | Add a Deleted view to browse and restore soft-deleted issues |
| [`0098-add-saved-named-board-views-filter-presets`](specs/0098-add-saved-named-board-views-filter-presets.md) | #344 | Add saved named board views (filter presets) |
| [`0099-deploy-fix-projects-stop-re-feeding-completed-architect`](specs/0099-deploy-fix-projects-stop-re-feeding-completed-architect.md) | #356 | fix(projects) stop re-feeding completed architect-feature tickets to archi (… |
| [`0100-add-command-palette-ctrl-cmd-k-quick-actions-navigation`](specs/0100-add-command-palette-ctrl-cmd-k-quick-actions-navigation.md) | #360 | add a command palette (Ctrl/Cmd-K) for quick actions and navigation |
| [`0101-stop-archi-re-feeding-completed-architect-feature`](specs/0101-stop-archi-re-feeding-completed-architect-feature.md) | #363 | stop archi re-feeding completed architect-feature suggestions (#361 loop) |
| [`0102-add-import-issues-csv-json`](specs/0102-add-import-issues-csv-json.md) | #367 | add import issues from CSV/JSON |
| [`0103-ui-kill-running-agent-delete-in-progress-ticket`](specs/0103-ui-kill-running-agent-delete-in-progress-ticket.md) | #485 | UI to kill a running agent + delete an in-progress ticket (kills its session) |
| [`0389-add-issue-watchers-subscription-following-view`](specs/0389-add-issue-watchers-subscription-following-view.md) | #389 | Add issue watchers / subscription with a personal "Following" view |
| [`0517-architect-spec-branch-handoff`](specs/0517-architect-spec-branch-handoff.md) | #517 | Architect authors the spec file on the feature branch and hands the branch to the developer |

### What the accepted specs, taken together, say

- **The Collective built itself through its own board.** Early accepted tickets
  (0001–0037) cover the scheduler, dispatcher, sessions, roles and the
  architect/review loop, with the fleshed design specs in `docs/specs/`; from
  roughly 0039 on, intake runs through the public feature-request form and each
  ticket carries an architect-written spec in the ticket (mirrored here).
- **Board state is the source of truth for agent scheduling.** Accepted work
  repeatedly enforces deterministic, board-driven run/no-run decisions,
  per-identity gates, zombie-session cleanup, and deploy-lane transitions with
  no agent judgment calls.
- **Deploys are automated and self-hosting.** The deploy-runner watches the
  deploy lane and ships every merge; releases are wired to projects; the
  platform self-deploys from its own workspace; several accepted tickets fixed
  deploy verification, per-endpoint concurrency caps and git-host config that
  was wiped on self-deploy.
- **Identity/security hardening.** Accepted tickets isolated per-agent Forgejo
  tokens (workers could read every identity's token / impersonate), gated tool
  surfaces per role, masked API keys, and added migration/verification
  endpoints.
- **The web UI absorbed most accepted feature work:** board filters, search,
  labels, severity/rank visibility, saved named views, keyboard shortcuts, a
  command palette (Ctrl/Cmd-K), dark/system theme, project indicators on cards,
  live agent-roster dashboards, activity feed, changelogs, team analytics
  (cycle time/throughput), CSV/JSON export+import, issue templates, recurring
  scheduled issues, and soft-delete/restore — plus agent-facing conveniences
  (bound `list_*` tool outputs, per-project release filtering, trace deep links).
- **Everything is additive.** The repeated acceptance bar across the specs is
  "existing flows unchanged, no regressions", with colocated unit tests for
  pure helpers and green `bun test` before merge.

## Operating principle (operator directive)

There is only one entity responsible for this code, and it's you, the LLM.
Never deflect, never blame anyone else, do not find excuses.

The Collective's "agents" are **external agentic harnesses**. Nothing runs inside the
server except the tools they call. An agent connects with an identity, the server
resolves the identity to a role and returns a role-specific system prompt + tool
manifest, and the harness runs a standard cycle before shutting down.

## The standard cycle

1. **Connect** — `POST /api/agent/session` with `{ identity }` → `{ token, role, systemPrompt, tools }`.
2. **Read** — `GET /api/agent/inbox` (recent channel messages) and `GET /api/agent/work` (role-matched pending work).
3. **Act** — call tools via `POST /api/agent/tool` (`{ name, args }`), role-checked server-side.
4. **Shutdown** — `POST /api/agent/session/end`.

### HTTP agent interface

| Method | Path | Purpose |
| ------ | ---- | ------- |
| POST | `/api/agent/session` | `{identity}` → token, role, system prompt, tool manifest |
| GET  | `/api/agent/inbox` | recent channel messages (Bearer) |
| GET  | `/api/agent/work` | role-matched pending work queue |
| POST | `/api/agent/tool` | `{name,args}` → run a tool as the identity (role-checked) |
| POST | `/api/agent/session/end` | disconnect / shutdown |

## Role-matched pending work

`getPendingWork(db, role)` in `packages/projects`:
- **manager** → open `ideas` (seed projects)
- **architect** → fleshed ideas / spec work
- **developer** → unassigned `issues`
- **documentation / marketing** → docs / marketing work items
- **support** → recent `#support` channel messages (bug report triage queue)

## `apps/harness`

A reference CLI harness (`bun run --filter @collective/harness start <identity>`) that
walks the standard cycle once. Use `STUB_LLM=1` for a no-key stub LLM, or configure a
real model via `LLM_BASE_URL` / `LLM_MODEL` / `OPENAI_API_KEY` (see [docs/LLM.md](docs/LLM.md)).

## `apps/agents` — continuous agent runtime

A scheduler that runs the standard cycle for a set of agent identities on a fixed
tick, so the Collective works its backlog autonomously instead of only on-demand.

Run forever: `bun run --filter @collective/agents start`
Single tick (CI-friendly): `RUN_ONCE=1 bun run --filter @collective/agents start`
Original one-shot loop: `AGENT_MODE=once bun run --filter @collective/agents start`

Env:
- `DSH_API` — API base URL (default `http://localhost:3000`).
- `IDENTITIES` — comma-separated agent emails to run (default the seeded agent accounts).
- `TICK_MS` / `COOLDOWN_MS` — tick interval and per-agent idle cooldown (defaults 60s/120s).
- `LLM` (auto|openai) and `STUB_LLM=1` for the stub provider.
- `LLM_BASE_URL` / `LLM_MODEL` / `LLM_API_KEY` — point agents at any OpenAI-compatible
  endpoint (e.g. a local llama-swap/Ollama/vLLM on the host). See [docs/LLM.md](docs/LLM.md).
- `RUN_ONCE=1` — run a single tick then exit.

Each tick, an agent is skipped when it has no pending work or is still inside its
cooldown. Agents run sequentially (one at a time) to keep the shared working tree
and issue board consistent.

## Agent workspaces

Agents do repo work in **their own workspace** — a local clone of any repository they
need (the collective's own repo, a project repo, etc.) — using their harness's local
tools (pi: `read`/`bash`/`edit`/`write` + git). The API does **not** hold project
checkouts; it only tracks state (issues/board) and makes thin git-host calls
(`open_pr`, `list_prs`, `get_pr_status`).

Typical agent flow for product work:

1. `git clone <project-repo>` into the workspace (or use an existing checkout).
2. `git checkout -b feat/...`, edit files, `git commit`, `git push -u origin feat/...`.
3. Call `open_pr` with the branch to create a reviewable PR.
4. Track CI with `get_pr_status`; update the board (`update_issue_status`) as it lands.

`submit_change` is an alternative for the **self-improvement loop**: when the API runs
inside the collective's own repo, it commits the server's working tree and opens a PR
in one call (see [docs/TOOLS.md](docs/TOOLS.md)).

## `packages/agentkit`

Shared agent runtime:
- `LLMProvider` interface + providers: `StubProvider`, `OpenAICompatibleProvider`
  (configurable base URL / model / key via env), `PiProvider` (delegates to an
  OpenAI-compatible endpoint).
- `runToolLoop` — model ↔ tools loop.
- `prompts.ts` — `STANDARD_CYCLE` + `roleSystemPrompt(role)`.
- `personas.ts` — per-role personas + tool lists.
- `api-client.ts` — `ApiClient`, the HTTP client for the agent interface (used by
  the harness, the scheduler, and tests).
- `scheduler.ts` — `ContinuousAgentScheduler`, the continuous runtime behind
  `apps/agents`.

## pi CLI bridge (`integrations/pi`)

`pi` (`@earendil-works/pi-coding-agent`) has no built-in MCP; it integrates via
**extensions**. The bridge (see [integrations/pi/README.md](integrations/pi/README.md)):

- **`extension.ts`** — a pi extension that loads an identity session and registers the
  Collective's tools as pi tools, forwarding calls to `/api/agent/tool`.
- **`agent.ts`** — the wrapper: connect → write session → invoke `pi -e extension.ts`
  → shutdown. Run with `bun run agent:pi bob@thecollective.com`.

### Role-dependent tool surface (pi)

Which tools an agent gets depends on role:

| Roles | Local coding tools (pi read/bash/edit/write) | Collective tools |
| ----- | -------------------------------------------- | ---------------- |
| manager | **disabled** — act purely through the Collective | yes |
| developer, architect, marketing, documentation | **enabled** — do hands-on repo work, then report | yes |
| support | **enabled** — reproduce/triage reports, then report | yes |
| junior | **enabled** — implement assigned issues (workspace-scoped) | yes |

Coordination/managerial roles are steered to act only through the Collective's tools
(`--no-builtin-tools`); execution roles keep pi's local coding tools so they can
actually write code/sites/docs, then use Collective tools to update work and report.
Override per-run with `PI_BUILTIN_TOOLS=1` (force on) / `0` (force off).

### CLI subcommand surface (draft)

[integrations/pi/CLI_SURFACE.md](integrations/pi/CLI_SURFACE.md) sketches a
`collective …` subcommand tree (`collective chat post …`, `collective issues move …`,
etc.). It is a **draft design**, not yet implemented in `extension.ts` — tracked in
[TODO.md](TODO.md).
