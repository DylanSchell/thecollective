/**
 * Workspace scoping for pi agents. Pure functions, so they are unit-testable in CI
 * (the wrapper itself needs a live pi + model and is not exercised by the test run).
 */

export interface CollectiveProject { id: number; name: string; git_repo: string | null; }
export interface CollectiveIssue {
  id: number; title: string; status: string; project_id: number | null; assignee_id: number | null;
}
export interface BoardResponse { columns: { status: string; issues: CollectiveIssue[] }[]; }
export interface ScopedIssue { kind: "issue"; id: number; title: string; status: string; }
export interface WorkspaceScope {
  project: CollectiveProject;
  issues: CollectiveIssue[];
  myUserId?: number;
}

/** Extract the trailing repo name from a git remote URL (strips .git). */
export function repoNameFromRemote(remote: string): string | undefined {
  return remote.split("/").pop()?.replace(/\.git$/, "");
}

/** Find the Collective project whose git repo matches the workspace remote. */
export function matchProject(projects: CollectiveProject[], repoName: string): CollectiveProject | undefined {
  return projects.find((p) => p.git_repo?.split("/").pop() === repoName);
}

/** Flatten a board into its issues. */
export function boardIssues(board: BoardResponse): CollectiveIssue[] {
  return board.columns.flatMap((c) => c.issues);
}

/**
 * Pick the scoped work for a workspace agent: the project's open issues,
 * prioritizing those assigned to the agent (myUserId) when any exist.
 */
export function scopedIssues(scope: WorkspaceScope): ScopedIssue[] {
  const open = scope.issues.filter((i) => i.status !== "done");
  const mine = scope.myUserId != null ? open.filter((i) => i.assignee_id === scope.myUserId) : [];
  const pick = mine.length > 0 ? mine : open;
  return pick.map((i) => ({ kind: "issue" as const, id: i.id, title: i.title, status: i.status }));
}

/** Build the work summary sentence for the agent instruction. */
export function workSummary(scope: WorkspaceScope | null, fallbackWork: unknown): string {
  if (!scope) return "Pending work: " + JSON.stringify(fallbackWork) + ".";
  const pick = scopedIssues(scope);
  const hasMine = scope.myUserId != null && scope.issues.some((i) => i.assignee_id === scope.myUserId);
  return "Workspace belongs to project \"" + scope.project.name + "\" (id " + scope.project.id + "). " +
    "Its open issues are: " + JSON.stringify(pick) +
    (hasMine ? " (prioritizing issues assigned to you)." : "") +
    " Work ONLY on this project's issues.";
}
