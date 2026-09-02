# Feature request: The "architect feature" feature is still suggesting duplicate topics. just for m

> **Board spec archive — source ticket:** The Collective board issue **#260** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#269** · created 2026-08-30.

## Original request

## Feature request
**Submitted via:** public feature-request form

The "architect feature" feature is still suggesting duplicate topics. just for my understanding, I expect the flow to be something like this:

1) create 1 ticket for each project, that the architect is supposed to populate with a new feature / improvement.
2) The architect runs, and is given 1 of these tickets
3) the preparation for this creates a workspace with the clone/checkout of the current main branch for this project
4) the architect prompt for this task contains a list of rejected issues
5) the architect prompt for this task contains the list of merged feature branch commit titles ( only titles )

I expect the architect then to examine the codebase for the project, examine the list of rejected features, the list of merged features, and to then come up with a new feature.

I'm still seeing duplicate idea being created ( like trying to add minesweeper to Aircade, while it clearly already has a minesweeper game )

---

## Spec

## Goal
Stop the "Architect features" flow from producing duplicate feature suggestions. Today the hint embedded in each architect-feature request only *instructs* the architect to run the three duplicate-checks (list_merged_feats, list_rejected_ideas, open backlog); the actual per-project lists are NOT placed in front of the architect, and the main-branch workspace for inspecting the codebase is not guaranteed. This lets duplicates slip through (e.g. proposing a Minesweeper game for Aircade when one already exists on main).

## Approach
Make the duplicate-check deterministic by baking the real per-project lists into the request at enqueue time and guaranteeing a main-branch workspace, instead of relying on the agent to remember to call the tools.

### 1. Embed the project's actual merged-feat and rejected-idea titles in the hint
In the `api/architect-features` enqueue handler (project 3 repo `thecollective/thecollective`), when creating each project's backlog suggestion:
- Fetch the project's merged feat-commit titles (reuse the existing curated feed logic behind `list_merged_feats`) and format them as a bulleted list under a clearly delimited `## Already merged on main` section.
- Fetch the project's previously-rejected idea titles (query the existing `rejected_ideas` registry) and list them under a `## Previously rejected` section.
- Append both sections verbatim to the suggestion's description/hint, then keep the existing instruction to also review the open backlog and inspect the codebase before writing the suggestion.
- Keep the instruction to call `list_merged_feats` / `list_rejected_ideas`, but now the real data is present in the prompt so it cannot be missed.

### 2. Guarantee a main-branch workspace in task preparation
Ensure the preparation step for an architect-feature request provides the architect a workspace with the project's current main checked out (verify the existing prep path; if a clone already exists, refresh it to latest main). This satisfies the expected flow's step 3 so the architect can actually inspect the codebase and confirm e.g. whether a game already exists before proposing it.

### 3. Tests
- Enqueue-handler unit/integration test: with a project that has known merged feat titles and known rejected ideas, assert the created suggestion's hint contains those exact titles under the new sections.
- Regression test: a project whose merged feats already include the candidate feature must produce a hint listing that feature title, so a duplicate proposal is visibly contradicted in the architect's own task prompt.

## Acceptance
- Running "Architect features" for a project embeds that project's actual merged-feature titles and previously-rejected idea titles directly in the suggestion hint.
- Preparation provides a main-branch checkout the architect can inspect.
- No duplicate suggestion (e.g. Minesweeper for Aircade) is generated for a feature that already exists on main or was previously rejected.

## Out of scope
No change to agent dispatch, formal review, or the board lanes. Backlog items still move to todo only via the human operator.

