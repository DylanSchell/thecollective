import type { Db, Role } from "@collective/core";
import * as chat from "@collective/chat";
import * as projects from "@collective/projects";
import { callTool, type CollectiveTool, type ToolCtx } from "@collective/mcp";
import type { FnDef, LLMMessage, LLMProvider } from "./llm.js";

export interface AgentRun {
  personaName: string;
  role: Role;
  actorId: number;
  instruction: string;
  output: string;
}

/** Framework-agnostic tool-calling loop over any LLMProvider. */
export async function runToolLoop(opts: {
  llm: LLMProvider;
  system: string;
  instruction: string;
  tools: CollectiveTool[];
  ctx: ToolCtx;
}): Promise<string> {
  if (opts.llm.stub) {
    return stubRun(opts.ctx);
  }
  const fnDefs: FnDef[] = opts.tools.map((t) => ({
    name: t.name, description: t.description, parameters: t.inputSchema as Record<string, unknown>,
  }));
  const messages: LLMMessage[] = [
    { role: "system", content: opts.system },
    { role: "user", content: opts.instruction },
  ];
  for (let i = 0; i < 8; i++) {
    const msg = await opts.llm.chat(messages, fnDefs);
    messages.push(msg);
    if (msg.tool_calls && msg.tool_calls.length > 0) {
      for (const tc of msg.tool_calls) {
        let args: Record<string, unknown> = {};
        try { args = JSON.parse(tc.function.arguments || "{}"); } catch {}
        const result = await callTool(tc.function.name, args, opts.ctx);
        messages.push({ role: "tool", tool_call_id: tc.id, content: result });
      }
    } else {
      return msg.content ?? "done";
    }
  }
  return "reached max tool turns";
}

/** Deterministic manager turn used when no LLM key is configured. */
function stubRun(ctx: ToolCtx): string {
  const ideas = projects.listIdeas(ctx.db);
  const open = ideas.find((i) => i.status === "open");
  const lines: string[] = [];
  if (open) {
    const p = projects.createProject(ctx.db, { name: open.title, description: open.description, ideaId: open.id, ownerId: ctx.actorId });
    projects.acceptIdea(ctx.db, open.id);
    lines.push(`Created project #${p.id} "${p.name}" from idea #${open.id}.`);
    const mgmt = chat.listChannels(ctx.db).find((c) => c.name === "management");
    if (mgmt) {
      chat.postMessage(ctx.db, { channelId: mgmt.id, authorId: ctx.actorId, body: `🎉 New project seeded from idea: **${p.name}** (project #${p.id}). An architect can now flesh out its spec.` });
      lines.push(`Announced in #${mgmt.name}.`);
    }
  } else {
    lines.push("No open ideas to seed.");
  }
  return lines.join(" ");
}
