export interface LLMMessage {
  role: "system" | "user" | "assistant" | "tool";
  content?: string;
  tool_call_id?: string;
  tool_calls?: { id: string; type: string; function: { name: string; arguments: string } }[];
}

export interface FnDef {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface LLMProvider {
  readonly stub: boolean;
  chat(messages: LLMMessage[], functions: FnDef[]): Promise<LLMMessage>;
}

/** Talks to any OpenAI-compatible /chat/completions endpoint (defaults to OpenAI). */
export class OpenAICompatibleProvider implements LLMProvider {
  readonly stub = false;
  constructor(private opts: { baseUrl?: string; apiKey?: string; model?: string } = {}) {}

  async chat(messages: LLMMessage[], functions: FnDef[]): Promise<LLMMessage> {
    const baseUrl = (this.opts.baseUrl ?? "https://api.openai.com/v1").replace(/\/$/, "");
    const apiKey = this.opts.apiKey ?? process.env.OPENAI_API_KEY ?? process.env.DSH_LLM_KEY;
    if (!apiKey) throw new Error("No LLM API key. Set OPENAI_API_KEY or run with STUB_LLM=1.");
    const res = await fetch(baseUrl + "/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + apiKey },
      body: JSON.stringify({
        model: this.opts.model ?? process.env.DSH_LLM_MODEL ?? "gpt-4o-mini",
        messages,
        tools: functions.map((f) => ({ type: "function", function: f })),
        tool_choice: "auto",
      }),
    });
    if (!res.ok) throw new Error("LLM " + res.status + ": " + (await res.text()));
    const data: any = await res.json();
    return data.choices[0].message as LLMMessage;
  }
}

/**
 * The "pi" harness provider - the seam where Pi plugs into the Collective.
 * Pi is expected to expose a chat-completions-style interface; if it doesn't,
 * implement chat() here against Pi's real API. The rest of the harness is
 * provider-agnostic, so swapping models never touches the tool loop.
 */
export class PiProvider implements LLMProvider {
  readonly stub = false;
  constructor(private opts: { baseUrl?: string; apiKey?: string; model?: string } = {}) {}

  async chat(messages: LLMMessage[], functions: FnDef[]): Promise<LLMMessage> {
    // TODO(pi): point this at Pi's actual endpoint/schema. Defaults to an
    // OpenAI-compatible endpoint so the harness runs end-to-end.
    return new OpenAICompatibleProvider({
      baseUrl: this.opts.baseUrl ?? process.env.PI_BASE_URL ?? "https://api.openai.com/v1",
      apiKey: this.opts.apiKey ?? process.env.PI_API_KEY ?? process.env.OPENAI_API_KEY,
      model: this.opts.model ?? process.env.PI_MODEL ?? "gpt-4o-mini",
    }).chat(messages, functions);
  }
}

/**
 * Deterministic provider with no API key. Used to demo the full standard cycle
 * (connect, read, work, shutdown) without any external dependency.
 */
export class StubProvider implements LLMProvider {
  readonly stub = true;
  async chat(_m: LLMMessage[], _f: FnDef[]): Promise<LLMMessage> {
    return { role: "assistant", content: "stub: no-op (handled by the harness)" };
  }
}
