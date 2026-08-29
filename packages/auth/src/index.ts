import type { Role } from "@collective/core";

/** Capabilities are coarse, product-level permissions shared by humans and agents. */
export type Capability =
  | "ideas.seed"        // management: seed new ideas
  | "ideas.flesh"       // architect: expand an idea into a spec
  | "projects.create"
  | "projects.update"   // manager/architect: edit project fields incl. lifecycle stage
  | "projects.assign"   // management: assign agents to projects
  | "projects.list"
  | "chat.read"
  | "chat.post"
  | "issues.create"
  | "issues.update"     // move an issue between board columns
  | "issues.assign"     // assign an issue to a developer
  | "issues.delete"     // delete a board issue (issue #202); route enforces AC4: operator/manager, or the assignee (execution roles)
  | "docs.write"
  | "marketing.build"
  | "git.submit"      // submit code changes as a pull request
  | "git.read"       // list PRs / read CI status
  | "git.review"     // submit a formal PR review (approve / request changes)
  | "config.manage" // manage agent runtime configuration (role/provider/model)
  | "releases.create"  // release role: group issues into a new release
  | "releases.update"  // release role: edit a release / assign issues / set status
  | "releases.deploy"; // release role: trigger the guarded deploy-runner

export const ROLE_CAPABILITIES: Record<Role, readonly Capability[]> = {
  // The manager seeds ideas and coordinates in chat. It NEVER submits or merges
  // code (no git.submit — assignment and merges are deterministic: spec_rank
  // routes issues to a junior/senior developer in code, and the API's merge
  // sweep merges any open, formally-approved PR). git.read is its only git
  // surface (list_prs / get_pr_status for coordination visibility).
  manager:        ["ideas.seed", "projects.create", "projects.update", "projects.assign", "projects.list", "chat.read", "chat.post", "issues.create", "issues.update", "issues.delete", "config.manage", "git.read"],
  // Architect never deletes board items (issue #202 AC4) — it specs/reviews, it
  // does not own data-lifecycle removal.
  architect:      ["ideas.flesh", "projects.update", "projects.list", "chat.read", "chat.post", "docs.write", "issues.create", "issues.update", "issues.assign", "git.read", "git.review"],
  developer:      ["projects.list", "chat.read", "chat.post", "issues.create", "issues.update", "git.read", "git.submit"],
  // Intern-level execution role on the secondary LLM endpoint. Same shape as a
  // developer (it must push PRs to go through review), but no ideas.seed / deploy
  // / assign. It only ever touches issues assigned to it (workspace-scoped).
  junior:         ["projects.list", "chat.read", "chat.post", "issues.create", "issues.update", "git.read", "git.submit"],
  // Deploys are deterministic: the deploy-runner (no LLM) owns the deploy lane
  // end-to-end (platform self-deploy, releases, and every-merge-ships site
  // deploys). There is deliberately no devops agent role.
  marketing:      ["projects.list", "chat.read", "chat.post", "marketing.build"],
  documentation:  ["projects.list", "chat.read", "chat.post", "docs.write", "git.read", "git.submit"],
  support:        ["projects.list", "chat.read", "chat.post", "issues.create", "issues.update", "issues.assign", "git.read"],
  // Release manager (Spec 06): coordination-only — groups issues into releases,
  // watches readiness, and triggers the deploy. Never does implementation work.
  release:        ["projects.list", "chat.read", "chat.post", "issues.create", "issues.update", "issues.assign", "git.read", "releases.create", "releases.update", "releases.deploy"],
};

export function can(role: Role, cap: Capability): boolean {
  return ROLE_CAPABILITIES[role].includes(cap);
}

export class PermissionError extends Error {
  constructor(role: Role, cap: Capability) {
    super(`Role "${role}" is not permitted to "${cap}"`);
    this.name = "PermissionError";
  }
}

/** Throws unless the given role may perform the capability. */
export function assertCan(role: Role, cap: Capability): void {
  if (!can(role, cap)) throw new PermissionError(role, cap);
}

export const ROLES = Object.keys(ROLE_CAPABILITIES) as Role[];