import type { FnDef, LLMMessage, LLMProvider } from "./llm.js";

/** Framework-agnostic tool-calling loop. `execute` is injected, so it works both
 *  locally (direct callTool) and remotely (harness -> HTTP agent tool endpoint). */
export async function runToolLoop(opts: {
  llm: LLMProvider;
  system: string;
  instruction: string;
  tools: { name: string; description: string; inputSchema: Record<string, unknown> }[];
  execute: (name: string, args: Record<string, unknown>) => Promise<string>;
  maxTurns?: number;
}): Promise<string> {
  const fnDefs: FnDef[] = opts.tools.map((t) => ({
    name: t.name, description: t.description, parameters: t.inputSchema as Record<string, unknown>,
  }));
  const messages: LLMMessage[] = [
    { role: "system", content: opts.system },
    { role: "user", content: opts.instruction },
  ];
  for (let i = 0; i < (opts.maxTurns ?? 8); i++) {
    const msg = await opts.llm.chat(messages, fnDefs);
    messages.push(msg);
    if (msg.tool_calls && msg.tool_calls.length > 0) {
      for (const tc of msg.tool_calls) {
        let args: Record<string, unknown> = {};
        try { args = JSON.parse(tc.function.arguments || "{}"); } catch {}
        const result = await opts.execute(tc.function.name, args);
        messages.push({ role: "tool", tool_call_id: tc.id, content: result });
      }
    } else {
      return msg.content ?? "done";
    }
  }
  return "reached max tool turns";
}
