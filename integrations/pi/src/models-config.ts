/**
 * Pi provider config for the in-stack agent runtime.
 *
 * The worker image no longer installs the third-party llama-swap provider
 * extension (`@danielmeneses/pi-llama-swap`), which registered every model with
 * `reasoning: false` — that clamped pi's thinking level to "off" and pi never
 * sent a reasoning budget to the model server. Instead the bridge writes pi's
 * provider config (`~/.pi/agent/models.json`) itself: llama-swap speaks the
 * OpenAI API natively, so this registers it as a plain OpenAI-compatible
 * provider whose models are declared reasoning-capable with a per-request
 * reasoning budget (`reasoning_budget_tokens`), which llama.cpp honors at the
 * sampling layer and pairs with a budget-exceeded message that nudges the model
 * out of degenerate loops.
 *
 * Pure + side-effect free except `writePiProviderConfig`, so it can be unit
 * tested (see models-config.test.ts).
 */

export interface PiProviderModelDef {
  id: string;
  reasoning: boolean;
  thinkingLevelMap: Record<string, string>;
  contextWindow: number;
  maxTokens: number;
  samplingParams: Record<string, string | number>;
}

/** Provider id registered in pi's config. Kept as "llama-swap" so the existing
 * DB/env plumbing (PI_PROVIDER, LLAMA_SWAP_URL, endpointEnvOverrides) is untouched. */
export const LLAMA_SWAP_PROVIDER_ID = "llama-swap";

export const DEFAULT_LLAMA_SWAP_URL = "http://host.docker.internal:8080";

/** Per-turn reasoning cap. llama.cpp's sampling layer stops thinking past this
 * and (with REASONING_BUDGET_MESSAGE) tells the model to answer instead. */
export const REASONING_BUDGET_TOKENS = 4096;

export const REASONING_BUDGET_MESSAGE =
  "... reasoning budget exceeded. We may be in a loop or overcomplicating things. Let's try to answer now.";

/** Shared thinking-level map for the llama-swap models: every pi level maps to
 * the same value sent to the OpenAI-compatible server (reasoning_effort). */
export const THINKING_LEVEL_MAP: Record<string, string> = {
  off: "off",
  minimal: "minimal",
  low: "low",
  medium: "medium",
  high: "high",
};

export const MODEL_DEFINITIONS: PiProviderModelDef[] = [
  {
    id: "deepseek-v4-flash-0731",
    reasoning: true,
    thinkingLevelMap: THINKING_LEVEL_MAP,
    contextWindow: 1_048_576,
    // Generous per-response ceiling (128k). Small caps truncated `write` tool
    // calls: on llama.cpp the reasoning tokens share the output window, so an
    // 8k cap left only ~4k for large file content. pi clamps the requested
    // max_tokens to the context leftover per request; reasoning stays bounded
    // separately via reasoning_budget_tokens (4096) at the sampling layer.
    maxTokens: 131_072,
    samplingParams: {
      reasoning_budget_tokens: REASONING_BUDGET_TOKENS,
      reasoning_budget_message: REASONING_BUDGET_MESSAGE,
    },
  },
  {
    id: "qwen36-35b",
    reasoning: true,
    thinkingLevelMap: THINKING_LEVEL_MAP,
    contextWindow: 131_072,
    maxTokens: 131_072,
    samplingParams: {
      reasoning_budget_tokens: REASONING_BUDGET_TOKENS,
      reasoning_budget_message: REASONING_BUDGET_MESSAGE,
    },
  },
];

/** Ensure the base URL ends with "/v1" (pi appends /chat/completions to it). */
export function normalizeEndpointUrl(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, "");
  return trimmed.endsWith("/v1") ? trimmed : `${trimmed}/v1`;
}

/**
 * Resolve the effective llama-swap endpoint for this run:
 * role/global DB override > LLAMA_SWAP_URL env > default (host.docker.internal).
 */
export function resolveLlamaSwapBaseUrl(
  config: { base_url: string | null; source?: { base_url?: string } } | undefined,
  env: Record<string, string | undefined>,
): string {
  if (config?.source?.base_url === "role" || config?.source?.base_url === "global") {
    if (config.base_url) return config.base_url;
  }
  return env.LLAMA_SWAP_URL ?? DEFAULT_LLAMA_SWAP_URL;
}

/** Build pi's models.json for the llama-swap provider (OpenAI-compatible). */
export function buildLlamaSwapModelsJson(baseUrl: string): string {
  const provider = {
    [LLAMA_SWAP_PROVIDER_ID]: {
      baseUrl: normalizeEndpointUrl(baseUrl),
      api: "openai-completions",
      // llama-swap does not require auth; pi needs a non-empty key for
      // openai-completions providers.
      apiKey: "not-needed",
      models: MODEL_DEFINITIONS,
    },
  };
  return JSON.stringify({ providers: provider }, null, 2);
}

/** Per-request LLM timeout baked into pi's settings.json when nothing else
 * resolves (the /api/agent/config fallback already defaults to 30 min; this is
 * only used when that fetch failed and no env override exists). */
export const DEFAULT_REQUEST_TIMEOUT_MS = 30 * 60_000;

/** pi's settings.json: default reasoning level "low" (thinkingBudgets.low=4096)
 * so every agent run gets the budget without a --thinking flag, plus a
 * per-provider-request timeout so a hung endpoint (e.g. a llama-swap restart
 * mid-call) surfaces as an error instead of wedging the run. */
export function buildSettingsJson(requestTimeoutMs: number = DEFAULT_REQUEST_TIMEOUT_MS): string {
  return JSON.stringify(
    {
      defaultThinkingLevel: "low",
      thinkingBudgets: { minimal: 1024, low: 4096, medium: 10240, high: 32768 },
      retry: {
        provider: {
          timeoutMs: requestTimeoutMs,
        },
      },
    },
    null,
    2,
  );
}
