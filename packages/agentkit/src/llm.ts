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

/**
 * Talks to any OpenAI-compatible /chat/completions endpoint.
 *
 * Resolution order for each value (explicit constructor opt wins over env):
 *   baseUrl : opts.baseUrl -> LLM_BASE_URL -> DSH_LLM_BASE_URL -> "https://api.openai.com/v1"
 *   apiKey  : opts.apiKey  -> LLM_API_KEY  -> OPENAI_API_KEY  -> DSH_LLM_KEY
 *   model   : opts.model   -> LLM_MODEL    -> DSH_LLM_MODEL   -> "gpt-4o-mini"
 *
 * Pointing LLM_BASE_URL at a local llama-swap / Ollama / vLLM endpoint lets agents
 * reach a model hosted on the same machine (e.g. http://host.docker.internal:8080/v1
 * from inside a container, or http://localhost:8080/v1 from the host).
 */
export class OpenAICompatibleProvider implements LLMProvider {
  readonly stub = false;
  constructor(private opts: { baseUrl?: string; apiKey?: string; model?: string } = {}) {}

  async chat(messages: LLMMessage[], functions: FnDef[]): Promise<LLMMessage> {
    const baseUrl = (
      this.opts.baseUrl
      ?? process.env.LLM_BASE_URL
      ?? process.env.DSH_LLM_BASE_URL
      ?? "https://api.openai.com/v1"
    ).replace(/\/$/, "");
    const apiKey = this.opts.apiKey
      ?? process.env.LLM_API_KEY
      ?? process.env.OPENAI_API_KEY
      ?? process.env.DSH_LLM_KEY;
    // Local endpoints (llama-swap / Ollama / vLLM) often need no key; only the
    // default OpenAI endpoint requires one. Send the header only when a key exists.
    const isOpenAi = baseUrl.includes("api.openai.com");
    if (!apiKey && isOpenAi) throw new Error("No LLM API key. Set LLM_API_KEY/OPENAI_API_KEY or run with STUB_LLM=1.");
    const model = this.opts.model
      ?? process.env.LLM_MODEL
      ?? process.env.DSH_LLM_MODEL
      ?? "gpt-4o-mini";
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (apiKey) headers["Authorization"] = "Bearer " + apiKey;
    // Bounded LLM calls: a hung endpoint (e.g. a llama-swap backend wedged behind
    // an evicted model) must surface as an error, not wedge the agent's turn
    // forever — an unresolved chat() leaves the session never-ended and locks the
    // identity out via supersede-or-wait (409) until the stale TTL. Timeout is
    // generous (reasoning models are slow) and configurable via LLM_TIMEOUT_MS.
    const timeoutMs = Number(process.env.LLM_TIMEOUT_MS ?? 240_000);
    const res = await fetch(baseUrl + "/chat/completions", {
      method: "POST",
      headers,
      signal: AbortSignal.timeout(timeoutMs),
      body: JSON.stringify({
        model,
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
