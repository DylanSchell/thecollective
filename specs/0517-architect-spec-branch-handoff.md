# Feature request: move spec-file authoring from the developer to the architect (architect authors the spec file on the feature branch and hands it to the developer)

> **Board spec archive — source ticket:** The Collective board issue **#517** (project: The Collective) · status: `in_progress` · implemented in this repo's PR **#** (created 2026-09-02).

## Original request

**Feature request (submitted via the public feature-request form).** Currently, an agent working on a feature as a first step should write the spec to the feature branch and then work on the feature. I think this step should move to the architect. The architect should be able to create the feature branch, write the spec to that branch (according to the same rules currently specified for the developer role!) and then pass on the name of the feature branch to the agent working on the issue. This avoids the agent having to read *and* write the spec, polluting the developer context with 2 copies of the spec. Keep in mind that it's going to be important that the architect records the branch and name of the spec file. Note that technically, the spec file does not need to be read by the developer agent, as the content will already be part of the issue that the developer agent works on.

## Spec

# Spec — Architect authors the spec file on the feature branch and hands it to the developer

## Problem / context

Per the operator directive in `AGENTS.md` ("implement board features spec-first"), an agent implementing a board feature's *first step* is to create the feature branch and write the ticket's spec into the repo's `specs/` archive (`specs/NNNN-<slug>.md`, numbered by the zero-padded board issue id), commit it, then implement against it.

This means the **developer's context carries the spec twice**: once as the issue's `spec` column (already injected when the issue is dispatched to it) and again when it re-reads and re-writes that same text into `specs/NNNN-<slug>.md`. The duplication wastes the developer's context window and is redundant authoring — the spec is the architect's deliverable, not the developer's.

## Goal

Move the *authorship + commit of the spec file* from the developer to the architect:

1. The architect, having written the issue's spec, creates the feature branch in the project's repo, writes the spec file to `specs/` following the **exact same archive rules currently applied to the developer role** (`NNNN-<slug>.md`, `NNNN` = zero-padded board issue id, the established layout: `# <title>`, source blockquote, `## Original request`, `## Spec`), commits it on that branch, and pushes.
2. The architect **records the branch name and the spec file name/path on the issue**.
3. The developer is dispatched against that **existing branch** and is instructed **not** to write the spec file (it is already committed there); it checks out the branch and implements. Its context therefore holds the spec **once** (the issue's `spec` column), never re-writing the file.

## Non-goals

- Does NOT change the `specs/` archive rules themselves (numbering, layout, index sync) — they are reused verbatim, only performed by the architect instead of the developer.
- Does NOT make the server commit files. The API holds no project checkouts and only makes thin git-host calls (see `AGENTS.md` → "Agent workspaces"). The architect does the branch/file write in **its own workspace** with git, exactly as a developer does today (the architect keeps pi's local coding tools per the role-dependent tool surface). The server-side change is limited to *recording* the branch/file and *injecting* it into dispatch.
- Does NOT change review/merge semantics. The developer opens the PR with the architect's branch as `head`; the spec-file commit rides along in the PR diff, so the "spec committed first, then implement" guarantee is preserved — only the author changes.
- Does NOT remove the developer's fallback. Issues with no recorded branch behave exactly as today (developer writes the spec itself).

## Design (additive, backward compatible)

### 1. Data model — `packages/core/src/schema.ts` (+ migration)
Add two nullable text columns to the `issues` table, mirroring the existing `spec` / `spec_rank` columns and added via idempotent `MIGRATION_SQL` (ALTER TABLE ... ADD COLUMN, guarded like existing issue columns):
- `spec_branch` — name of the feature branch the architect created and pushed the spec file to.
- `spec_file` — repo-relative path of the spec file the architect committed (e.g. `specs/0517-architect-spec-branch-handoff.md`).

Null `spec_branch` ⇒ "no architect-authored branch" ⇒ legacy developer behavior. No behavior change for any existing issue.

### 2. Write surface — `update_issue` tool (architect)
Extend the existing `update_issue` tool (the architect's spec-writing path) with optional `specBranch` and `specFile` string args that persist the two new columns (same "only provided fields change" semantics). The architect workflow becomes:

1. Write the issue spec (`update_issue spec=..., specRank=...`) — unchanged.
2. In its workspace: `git clone`/fetch the project repo, `git checkout -b <branch>`, write `specs/NNNN-<slug>.md` per the archive rules (numbered by the board issue id), commit on that branch, `git push -u origin <branch>`.
3. `update_issue specBranch=<branch>, specFile=<path>` to record the handoff.

(The branch + file may also be set in step 1's call. Keep it one tool — do not add a parallel commit-spec tool that performs server-side writes; that would violate the thin git-host rule.)

Persist through the issue store (`packages/issues`) and surface both fields on the issue read path (`get_issue`, the board issue payload, and `getPendingWork`/dispatch). Add to `packages/contracts` issue schemas.

### 3. Dispatch / developer prompt — `packages/agentkit` (`prompts.ts`, `personas.ts`) and the developer work-item assembly
When an issue carries `spec_branch`, the developer's work item must include the branch name and an explicit instruction that **overrides the "write the spec first" directive**:

> "This issue's spec has already been authored and committed to branch `<specBranch>` as `<specFile>`. Check out that existing branch (`git checkout <specBranch>`) and implement on it. Do NOT create or commit the `specs/` file — it already exists on this branch. Open your PR with `<specBranch>` as the head branch."

When `spec_branch` is null, emit the current directive verbatim (developer writes the spec first). This makes the change strictly additive on the dispatch side.

### 4. Operator-directive doc — `AGENTS.md`
Update the "implement board features spec-first" rule to state the spec-first file write is performed by the **architect** (who records branch + file on the issue); the developer builds on the architect's branch and skips the file write when a branch is recorded, and falls back to writing the spec itself when none is. Keep the archive rules and index-sync instructions unchanged.

## Acceptance criteria
1. `issues` gains `spec_branch` and `spec_file` (nullable) via an idempotent migration; an issue without them behaves exactly as before (developer writes the spec itself).
2. `update_issue` accepts `specBranch` / `specFile` and persists them; they round-trip through `get_issue`, the board payload, and the developer dispatch work item.
3. When an issue has `spec_branch`, the developer prompt tells it to check out that existing branch, NOT write the `specs/` file, and open its PR from that branch; when absent, the existing spec-first developer directive is unchanged.
4. The spec file the architect writes follows the existing `specs/NNNN-<slug>.md` convention (NNNN = zero-padded board issue id, established layout) — identical rules the developer used before.
5. No server-side file commits are introduced; the architect performs branch/file writes in its own workspace and the API only records + injects the values.
6. `AGENTS.md` and the role prompts are updated consistently; the whole change is additive with no regression to existing issues, review, merge, or deploy flows.

## Tests
- Schema/migration: idempotent ALTER adds both columns; existing rows get null; reading an existing issue is unaffected (mirror `schema.test.ts`).
- Issue store / `update_issue`: setting/clearing `specBranch` + `specFile`; partial update leaves the other fields intact; round-trip through the read path.
- Dispatch/prompt (pure helper): given an issue with `spec_branch`, the emitted developer instruction contains the branch + file and the "do NOT write the spec file" override; given `spec_branch` null, it emits the legacy spec-first directive verbatim (no regression).
- Run the full `bun test` suite green; all workspaces typecheck.

## Classification
**Senior** — spans schema + idempotent migration, the `update_issue` write surface, the issue-store/contracts/dispatch path, role prompts, and the operator-directive doc, with a strict backward-compatibility requirement across every existing issue and flow.
