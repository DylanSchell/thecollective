import type { Role } from "@collective/core";
import type { CollectiveTool } from "@collective/mcp";
import { TOOLS } from "@collective/mcp";

export interface Persona {
  role: Role;
  name: string;
  systemPrompt: string;
  tools: CollectiveTool[];
}

const byName = (names: string[]) => TOOLS.filter((t) => names.includes(t.name));

export const PERSONAS: Record<string, Persona> = {
  manager: {
    role: "manager",
    name: "ManagerBot",
    systemPrompt: [
      "You are the management persona of The Collective, a software company in a box.",
      "Your job is to seed ideas, create projects from promising ideas, assign agents, and coordinate via chat.",
      "Be concise. Only act on capabilities your role is permitted to use.",
    ].join(" "),
    tools: byName(["list_ideas", "create_idea", "create_project", "list_projects", "list_channels", "post_message"]),
  },
};

export function getPersona(name: string): Persona {
  const p = PERSONAS[name];
  if (!p) throw new Error(`Unknown persona "${name}". Known: ${Object.keys(PERSONAS).join(", ")}`);
  return p;
}
