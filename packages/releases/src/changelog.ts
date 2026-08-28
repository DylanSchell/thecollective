/**
 * Auto-generated release changelog (issue #190).
 *
 * Pure, deterministic markdown builder compiled from the merged PRs that
 * implemented the issues grouped into a release — grouped by conventional-commit
 * type (feat/fix/docs/...). No manual entry: the content is derived entirely
 * from the merged-PR data (titles + descriptions) back-linked to each issue.
 *
 * The builder is deliberately side-effect free so it is trivially unit-testable
 * without a git host or database; the git-fetching glue lives in index.ts.
 */

/** One changelog row, derived from a single merged PR. */
export interface ChangelogEntry {
  /** Conventional-commit type, e.g. "feat" | "fix" | "docs" | "other". */
  type: string;
  /** PR title with the conventional-commit prefix stripped. */
  cleanTitle: string;
  /** Full PR title (as merged). */
  title: string;
  /** The issue this PR implemented. */
  issueId: number;
  /** Back-link to the merged pull request. */
  prNumber: number | null;
  /** PR html url (when known). */
  prUrl?: string;
  /** PR description (first line is rendered as the entry's detail). */
  body?: string;
}

/** Display metadata per conventional-commit type. */
export const CONVENTIONAL_TYPES: Record<string, { label: string; emoji: string }> = {
  feat: { label: "Features", emoji: "✨" },
  fix: { label: "Bug Fixes", emoji: "🐛" },
  perf: { label: "Performance", emoji: "⚡" },
  refactor: { label: "Refactors", emoji: "♻️" },
  docs: { label: "Documentation", emoji: "📝" },
  test: { label: "Tests", emoji: "🧪" },
  build: { label: "Build", emoji: "🏗️" },
  ci: { label: "CI", emoji: "🤖" },
  chore: { label: "Chores", emoji: "🧹" },
  style: { label: "Styling", emoji: "🎨" },
  revert: { label: "Reverts", emoji: "⏪" },
  other: { label: "Other", emoji: "🔧" },
};

/** Deterministic group order (any unrecognized type falls into "other"). */
const TYPE_ORDER = [
  "feat", "fix", "perf", "refactor", "docs", "test",
  "build", "ci", "chore", "style", "revert", "other",
];

/**
 * Parse a conventional-commit prefix from a PR title. Supports `feat:`, scoped
 * `feat(scope):` and the breaking-change `feat!:`. Non-conforming titles fall
 * back to type "other" (kept verbatim).
 */
export function parseCommitType(title: string): { type: string; cleanTitle: string } {
  const m = title.match(/^([A-Za-z][A-Za-z0-9-]*)(?:\(([^)]*)\))?!?:\s*(.*)$/);
  if (!m) return { type: "other", cleanTitle: title.trim() };
  const type = m[1].toLowerCase();
  const cleanTitle = (m[3] ?? "").trim() || title.trim();
  return { type, cleanTitle };
}

/** Stable key for grouping — any unrecognized type folds into "other". */
function groupKey(type: string): string {
  return TYPE_ORDER.includes(type) ? type : "other";
}

export interface ChangelogMarkdownOpts {
  releaseName: string;
  releaseDescription?: string;
  entries: ChangelogEntry[];
}

/**
 * Compile the merged-PR entries into a CHANGELOG.md document, grouped by
 * conventional-commit type. Deterministic: same inputs => same output (entries
 * are grouped by type, then rendered in the fixed TYPE_ORDER, entries within a
 * group ordered by issue id ascending).
 */
export function buildChangelogMarkdown(opts: ChangelogMarkdownOpts): string {
  const { releaseName, releaseDescription, entries } = opts;
  const groups = new Map<string, ChangelogEntry[]>();
  for (const e of entries) {
    const key = groupKey(e.type);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(e);
  }
  // Entries within each group ordered deterministically by issue id.
  for (const list of groups.values()) list.sort((a, b) => a.issueId - b.issueId);

  const lines: string[] = [];
  lines.push("# CHANGELOG", "");
  lines.push(`## ${releaseName}`, "");
  if (releaseDescription) lines.push(`> ${releaseDescription}`, "");

  const ordered = TYPE_ORDER.filter((t) => (groups.get(t)?.length ?? 0) > 0);
  if (ordered.length === 0) {
    lines.push("_No merged changes in this release yet._", "");
  } else {
    for (const type of ordered) {
      const list = groups.get(type)!;
      const meta = CONVENTIONAL_TYPES[type] ?? CONVENTIONAL_TYPES.other;
      lines.push(`### ${meta.emoji} ${meta.label}`, "");
      for (const e of list) {
        const refs = [`#${e.issueId}`];
        if (e.prNumber) refs.push(`PR #${e.prNumber}`);
        let line = `- ${e.cleanTitle} (${refs.join(", ")})`;
        if (e.body && e.body.trim()) {
          const first = e.body.trim().split(/\n/, 1)[0];
          if (first) line += ` — ${first}`;
        }
        lines.push(line);
      }
      lines.push("");
    }
  }
  return lines.join("\n");
}
