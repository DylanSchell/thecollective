import type { Role } from "@collective/core";

/** Capabilities are coarse, product-level permissions shared by humans and agents. */
export type Capability =
  | "ideas.seed"        // management: seed new ideas
  | "ideas.flesh"       // architect: expand an idea into a spec
  | "projects.create"
  | "projects.assign"   // management/team-lead: assign agents to projects
  | "projects.list"
  | "chat.read"
  | "chat.post"
  | "tasks.assign"      // team-lead: divvy up work for developers
  | "issues.create"
  | "issues.update"     // move an issue between board columns
  | "issues.assign"     // assign an issue to a developer
  | "docs.write"
  | "marketing.build"
  | "git.submit"      // submit code changes as a pull request
  | "git.read"       // list PRs / read CI status
  | "git.review"     // submit a formal PR review (approve / request changes)
  | "config.manage"; // manage agent runtime configuration (role/provider/model)

export const ROLE_CAPABILITIES: Record<Role, readonly Capability[]> = {
  manager:        ["ideas.seed", "projects.create", "projects.assign", "projects.list", "chat.read", "chat.post", "issues.create", "issues.assign", "issues.update", "config.manage", "git.read", "git.submit"],
  "team-lead":    ["projects.list", "tasks.assign", "issues.create", "issues.assign", "chat.read", "chat.post"],
  architect:      ["ideas.flesh", "projects.list", "chat.read", "chat.post", "docs.write", "issues.create", "issues.update", "issues.assign", "git.read", "git.review"],
  developer:      ["projects.list", "chat.read", "chat.post", "issues.create", "issues.update", "git.read", "git.submit"],
  // Intern-level execution role on the secondary LLM endpoint. Same shape as a
  // developer (it must push PRs to go through review), but no ideas.seed / deploy
  // / assign. It only ever touches issues assigned to it (workspace-scoped).
  junior:         ["projects.list", "chat.read", "chat.post", "issues.create", "issues.update", "git.read", "git.submit"],
  marketing:      ["projects.list", "chat.read", "chat.post", "marketing.build"],
  documentation:  ["projects.list", "chat.read", "chat.post", "docs.write", "git.read"],
  devops:         ["projects.list", "chat.read", "chat.post", "issues.create", "issues.update", "git.read", "git.submit"],
  support:        ["projects.list", "chat.read", "chat.post", "issues.create", "issues.update", "issues.assign", "git.read"],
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