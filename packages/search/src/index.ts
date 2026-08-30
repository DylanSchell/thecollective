import type { Db } from "@collective/core";
import { listIssues } from "@collective/issues";
import { listProjects } from "@collective/projects";
import { listReleases } from "@collective/releases";

/**
 * Cross-project global search (issue #278).
 *
 * A single read-only search over every project at once, complementary to the
 * per-project board search. Two layers, both deliberately pure and unit-tested:
 *
 *  - `matchScore` / `rankAndGroup` are the pure result-normalizer: they take
 *    flat candidates and a query and produce a deterministic, grouped payload
 *    with deterministic ranking (exact title match > id match > partial /
 *    description match). No DB access, fully unit-testable.
 *  - `searchAll` is the query-builder: it reads the known entities (issues,
 *    projects, releases, and PRs = issues with an open PR back-link) from the
 *    DB, builds flat candidates, and hands them to the normalizer. Soft-deleted
 *    issues are excluded (consistent with existing board search semantics) and
 *    only known/open entities are considered — nothing deleted.
 *
 * The result payload is grouped by kind with stable ordering, so the same query
 * always returns the same order regardless of when it runs.
 */

export type SearchEntityKind = "issue" | "project" | "release" | "pr";
export type MatchKind = "title" | "id" | "description";

export interface SearchCandidate {
  kind: SearchEntityKind;
  id: number;
  title: string;
  description: string;
  /** Project this entity belongs to (null when unattached). */
  projectId: number | null;
  /** Human-readable project label, for rendering next to each result. */
  projectName: string | null;
  /** Canonical location (board card, release detail, PR page, dashboard). */
  url: string;
  /** PR number when this candidate is an open pull request. */
  prNumber?: number | null;
  /** Status/lane for the entity (issue status, release status, project status). */
  status?: string | null;
}

export interface SearchResultItem extends SearchCandidate {
  /** Which field produced the match (for the UI to show a reason / badge). */
  match: MatchKind;
  /** Deterministic rank score — higher is a better match. */
  score: number;
}

export interface SearchResults {
  query: string;
  /** Grouped, ranked results — one array per entity kind, ordered best-first. */
  results: Record<SearchEntityKind, SearchResultItem[]>;
  /** Number of returned results per group (post per-group limit). */
  counts: Record<SearchEntityKind, number>;
}

const KINDS: SearchEntityKind[] = ["issue", "project", "release", "pr"];

function emptyResults(query: string): SearchResults {
  const results = {} as Record<SearchEntityKind, SearchResultItem[]>;
  const counts = {} as Record<SearchEntityKind, number>;
  for (const k of KINDS) { results[k] = []; counts[k] = 0; }
  return { query, results, counts };
}

/**
 * Deterministic match scoring (pure, unit-tested): exact title match > id match
 * > partial title / description match. Returns a rank score (higher = better),
 * or null when the candidate does not match at all. The query is trimmed and
 * case-folded; matching is case-insensitive. For PR candidates the PR number is
 * treated as an id-level match, so searching a PR number finds the PR.
 */
export function matchScore(query: string, c: SearchCandidate): number | null {
  const q = query.trim().toLowerCase();
  if (!q) return null;
  const title = c.title.toLowerCase();
  const desc = c.description.toLowerCase();
  if (title === q) return 100; // exact title match
  const searchId = c.kind === "pr" && c.prNumber != null ? String(c.prNumber) : String(c.id);
  if (searchId === q) return 90; // exact id / PR-number match
  if (title.includes(q)) return 50; // partial title match
  if (desc.includes(q)) return 20; // partial / description match
  return null; // no match
}

function matchKind(score: number): MatchKind {
  if (score >= 100 || score >= 50) return "title";
  if (score >= 90) return "id";
  return "description";
}

/**
 * Pure normalizer: rank + group a flat list of candidates for a query.
 * Deterministic — ties break on lower id — so ordering never changes between
 * runs. Empty / whitespace queries return empty groups (graceful degradation).
 */
export function rankAndGroup(query: string, candidates: SearchCandidate[], perGroup = 8): SearchResults {
  const out = emptyResults(query);
  if (!query.trim()) return out;
  for (const c of candidates) {
    const score = matchScore(query, c);
    if (score == null) continue;
    out.results[c.kind].push({ ...c, match: matchKind(score), score });
  }
  for (const k of KINDS) {
    out.results[k].sort((a, b) => (b.score - a.score) || (a.id - b.id));
    out.results[k] = out.results[k].slice(0, perGroup);
    out.counts[k] = out.results[k].length;
  }
  return out;
}

export interface SearchOpts {
  /** Base URL of the git host used to build PR result links (e.g. "https://git"). */
  gitBase?: string;
  /** Max results returned per group (default 8). */
  perGroup?: number;
}

/**
 * Query-builder: read the known entities from the DB and normalize them into a
 * grouped, ranked result set. Soft-deleted issues are excluded via the default
 * listIssues behavior; PRs are issues that carry an open PR back-link. Results
 * link to their canonical location and carry their project label.
 */
export function searchAll(db: Db, query: string, opts: SearchOpts = {}): SearchResults {
  const gitBase = (opts.gitBase || "https://git").replace(/\/+$/, "");
  const projects = listProjects(db);
  const projectName = new Map<number, string>(projects.map((p) => [p.id, p.name]));
  const candidates: SearchCandidate[] = [];

  for (const p of projects) {
    candidates.push({
      kind: "project", id: p.id, title: p.name, description: p.description,
      projectId: p.id, projectName: p.name, url: "/dashboard", status: p.status,
    });
  }

  const issues = listIssues(db); // soft-deleted issues excluded by default
  for (const i of issues) {
    candidates.push({
      kind: "issue", id: i.id, title: i.title, description: i.description,
      projectId: i.project_id, projectName: i.project_id != null ? projectName.get(i.project_id) ?? null : null,
      url: "/board", status: i.status,
    });
  }

  for (const r of listReleases(db)) {
    candidates.push({
      kind: "release", id: r.id, title: r.name, description: r.description,
      projectId: r.project_id, projectName: r.project_id != null ? projectName.get(r.project_id) ?? null : null,
      url: "/releases", status: r.status,
    });
  }

  for (const i of issues) {
    if (i.pr_number == null) continue; // only open PRs are searchable entities
    candidates.push({
      kind: "pr", id: i.id, title: i.title, description: i.description,
      projectId: i.project_id, projectName: i.project_id != null ? projectName.get(i.project_id) ?? null : null,
      url: i.pr_repo ? `${gitBase}/${i.pr_repo}/pulls/${i.pr_number}` : "/board",
      prNumber: i.pr_number, status: i.status,
    });
  }

  return rankAndGroup(query, candidates, opts.perGroup);
}
