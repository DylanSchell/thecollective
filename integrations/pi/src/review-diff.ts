import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Deterministic review evidence: the worker entrypoint materializes the exact
 * change under review (origin/main...HEAD) into pr.diff + pr.diff.stat in the
 * workspace. This function turns those artifacts into a prompt-embedded block
 * so the reviewer has SEEN the diff before any verdict — no tool-hunting, no
 * "trust the description" path. Empty when the artifacts are missing (the
 * review instruction then falls back to the git commands).
 */
export interface ReviewDiffLimits {
  statChars?: number;
  diffChars?: number;
  diffLines?: number;
}

export const REVIEW_DIFF_FILE = "pr.diff";
export const REVIEW_DIFF_STAT_FILE = "pr.diff.stat";

export function reviewDiffText(workspaceDir: string, limits: ReviewDiffLimits = {}): string {
  const statChars = limits.statChars ?? 600;
  const diffChars = limits.diffChars ?? 24_000;
  const diffLines = limits.diffLines ?? 250;

  const statFile = join(workspaceDir, REVIEW_DIFF_STAT_FILE);
  const diffFile = join(workspaceDir, REVIEW_DIFF_FILE);

  const stat = existsSync(statFile) ? readFileSync(statFile, "utf8").slice(0, statChars).trimEnd() : "";
  let diff = "";
  let truncated = false;
  if (existsSync(diffFile)) {
    const raw = readFileSync(diffFile, "utf8");
    const lines = raw.split("\n");
    const sliced = lines.slice(0, diffLines).join("\n");
    diff = sliced.length > diffChars ? sliced.slice(0, diffChars) : sliced;
    truncated = lines.length > diffLines || raw.length > diff.length;
  }
  if (!stat && !diff) return "";

  const parts: string[] = ["## Changed files", stat || "(stat unavailable — see the diff below)"];
  parts.push("## Diff (origin/main...HEAD)");
  parts.push("```diff", diff, "```");
  if (truncated) {
    parts.push("_The diff is truncated for context — the full diff is at `" + REVIEW_DIFF_FILE +
      "` in the workspace; read the rest with `git diff origin/main...HEAD` before deciding._");
  }
  return parts.join("\n");
}
