# The Collective: auto-generated release changelog from merged PRs

> **Board spec archive — source ticket:** The Collective board issue **#190** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#253** · created 2026-08-28.

## Original request

Feature suggestion (architect, backlog).

The platform has a release mechanism (grouping issues into a release) but no narrative changelog. Add an auto-generated changelog per release: when a release is marked ready/deployed, compile the merged PRs (titles + descriptions, referencing their issues) for the issues in that release into a markdown changelog (grouped by conventional-commit type: feat/fix/docs/…), surfaced in the release view and as a downloadable CHANGELOG.md.

Acceptance criteria:
1. A release view exposes a "Changelog" section generated from the merged PRs of the release's issues, grouped by conventional-commit type.
2. Changelog is deterministic and derived from the actual merged PR data (no manual entry required).
3. A "Download CHANGELOG.md" action exports the compiled markdown.
4. Release readiness gating is unchanged.

No duplicate of an existing feature: the platform's releases exist but have no changelog generation; backlog contains only this suggestion.

---

## Spec

## Spec: Auto-generated release changelog from merged PRs

### Context
The Collective groups issues into releases (`release_id`) and gates deploy on readiness (all issues done + CI green). Releases currently have no narrative changelog. This adds deterministic changelog generation derived from the actual merged PRs of a release's issues.

### Data model / source of truth
- A release is identified by its `release_id`; its issues are those with `release_id == X`.
- For each issue in the release, gather its merged PR(s) from the git host (via the existing repo integration): `title`, `body/description`, the conventional-commit `type` prefix parsed from the PR title (e.g. `feat:`, `fix:`, `docs:`, `chore:`, `refactor:`), and the referenced issue id(s).
- If a merged PR title has no conventional prefix, classify it under `other`.

### Generation rules
1. Changelog is compiled **on demand** (when the release view is opened) and cached keyed by release id; regenerate when the release's set of issues or their PR merge-state changes.
2. Group entries by conventional-commit type in fixed order: `feat`, `fix`, `docs`, `refactor`, `chore`, `other`.
3. Each entry line: `- <PR title> (#<pr number>)` — links to the PR. Reference the issue id in the entry where present.
4. Deterministic ordering within a group: by merge date, then PR number.
5. Output is a markdown string with `# <release name>` heading and a per-type `## feat` / `## fix` ... section.

### Behavior
- Release view gains a **"Changelog"** section rendering the generated markdown.
- A **"Download CHANGELOG.md"** action exports the compiled markdown as a file download.
- No manual entry: the changelog is derived solely from merged-PR data.
- Release readiness gating (marking ready / deploy) is **unchanged** — changelog generation is a non-blocking view/export concern.

### Acceptance criteria (unchanged from suggestion)
1. Release view exposes a "Changelog" section generated from the merged PRs of the release's issues, grouped by conventional-commit type.
2. Changelog is deterministic and derived from actual merged PR data (no manual entry).
3. "Download CHANGELOG.md" exports the compiled markdown.
4. Release readiness gating is unchanged.

### Edge cases
- Release with no issues / no merged PRs → render an empty changelog ("No merged changes yet") without error.
- PR title without conventional prefix → grouped under `other`.
- Git host unavailable → changelog section shows a friendly error and does not block the release view.

### Out of scope
- No per-commit granularity (PR-level only). No webhook-driven regeneration. No changelog publishing to a docs site.

