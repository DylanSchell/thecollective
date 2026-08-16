import { openDb } from "@collective/core";
import { migrate } from "./migrate.js";
import { getPersona, runToolLoop, OpenAICompatibleProvider, StubProvider } from "@collective/agentkit";
import type { ToolCtx } from "@collective/mcp";

const personaName = process.env.PERSONA ?? "manager";
const persona = getPersona(personaName);

const db = migrate(openDb());
const actor = db.get<{ id: number }>("SELECT * FROM users WHERE name = ?", persona.name);
if (!actor) {
  console.error("Agent " + persona.name + " not found. Run pnpm db:seed first.");
  process.exit(1);
}

const ctx: ToolCtx = { db, actorId: actor.id, actorRole: persona.role };
const useStub = process.env.STUB_LLM === "1" || !(process.env.OPENAI_API_KEY || process.env.DSH_LLM_KEY);
const llm = useStub ? new StubProvider() : new OpenAICompatibleProvider();

const instruction = process.env.INSTRUCTION
  ?? "Review the open ideas. For the first open idea, create a project from it and announce it in the management channel. Summarize what you did.";

console.log("[agents] persona=" + persona.name + " role=" + persona.role + " llm=" + (llm.stub ? "stub" : "openai-compatible"));
const execute = (name: string, args: Record<string, unknown>) => import("@collective/mcp").then((m) => m.callTool(name, args, ctx));
const output = await runToolLoop({ llm, system: persona.systemPrompt, instruction, tools: persona.tools, execute });
console.log("[agents] output: " + output);
process.exit(0);
