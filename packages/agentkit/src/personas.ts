import type { Role } from "@collective/core";
import { TOOLS, type CollectiveTool } from "@collective/mcp";
import { roleSystemPrompt } from "./prompts.js";

export interface Persona {
  name: string;
  role: Role;
  systemPrompt: string;
  tools: CollectiveTool[];
}

const byName = (names: string[]) => TOOLS.filter((t) => names.includes(t.name));

export const PERSONAS: Record<Role, Persona> = {
  manager: {
    name: "ManagerBot", role: "manager",
    tools: byName(["list_ideas", "create_idea", "create_project", "create_repo", "update_project", "list_projects", "list_issues", "list_board", "list_channels", "list_messages", "post_message", "create_issue", "update_issue_status", "assign_issue", "list_prs", "get_pr_status", "merge_pr"]),
    systemPrompt: roleSystemPrompt("manager"),
  },
  "team-lead": {
    name: "TeamLeadBot", role: "team-lead",
    tools: byName(["list_projects", "list_issues", "list_board", "assign_issue", "create_issue", "list_channels", "list_messages", "post_message"]),
    systemPrompt: roleSystemPrompt("team-lead"),
  },
  architect: {
    name: "ArchiBot", role: "architect",
    tools: byName(["list_ideas", "list_projects", "update_project", "list_issues", "list_board", "create_issue", "list_channels", "list_messages", "post_message", "list_prs", "get_pr_status", "review_pr"]),
    systemPrompt: roleSystemPrompt("architect"),
  },
  developer: {
    name: "DevonBot", role: "developer",
    tools: byName(["list_projects", "list_issues", "list_board", "create_issue", "update_issue_status", "list_channels", "list_messages", "post_message"]),
    systemPrompt: roleSystemPrompt("developer"),
  },
  junior: {
    name: "JuniorBot", role: "junior",
    tools: byName(["list_projects", "list_issues", "list_board", "create_issue", "update_issue_status", "list_channels", "list_messages", "post_message", "submit_change", "open_pr", "list_prs", "get_pr_status"]),
    systemPrompt: roleSystemPrompt("junior"),
  },
  marketing: {
    name: "MarkBot", role: "marketing",
    tools: byName(["list_projects", "list_issues", "list_board", "list_channels", "list_messages", "post_message"]),
    systemPrompt: roleSystemPrompt("marketing"),
  },
  documentation: {
    name: "DocBot", role: "documentation",
    tools: byName(["list_projects", "list_issues", "list_board", "list_channels", "list_messages", "post_message"]),
    systemPrompt: roleSystemPrompt("documentation"),
  },
  devops: {
    name: "DevOpsBot", role: "devops",
    tools: byName(["list_projects", "list_issues", "list_board", "create_issue", "update_issue_status", "list_channels", "list_messages", "post_message", "submit_change", "open_pr", "list_prs", "get_pr_status"]),
    systemPrompt: roleSystemPrompt("devops"),
  },
  support: {
    name: "SupportBot", role: "support",
    tools: byName(["list_channels", "list_messages", "post_message", "list_projects", "list_issues", "list_board", "create_issue", "update_issue_status", "assign_issue", "list_prs", "get_pr_status"]),
    systemPrompt: roleSystemPrompt("support"),
  },
  release: {
    name: "ReleaseBot", role: "release",
    tools: byName(["list_releases", "create_release", "update_release", "get_release", "assign_issue_to_release", "trigger_deploy", "list_projects", "list_issues", "list_board", "list_channels", "list_messages", "post_message", "list_prs", "get_pr_status"]),
    systemPrompt: roleSystemPrompt("release"),
  },
};

export function getPersona(name: string): Persona {
  const byNameMatch = Object.values(PERSONAS).find((x) => x.name === name);
  const p = PERSONAS[name as Role] ?? byNameMatch;
  if (!p) {
    const known = Object.values(PERSONAS).map((x) => x.name).join(", ");
    throw new Error("Unknown persona. Known: " + known);
  }
  return p;
}

export function personaForRole(role: Role): Persona {
  return PERSONAS[role];
}