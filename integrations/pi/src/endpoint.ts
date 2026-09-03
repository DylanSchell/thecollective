/**
 * Endpoint (base_url) forwarding for the pi child (Spec 05 §3).
 *
 * The pi bridge previously only forwarded provider/model from /api/agent/config,
 * ignoring base_url — so a role running on its own endpoint (e.g. junior on the
 * mac-mini qwen36-35b host) would still inherit LLAMA_SWAP_URL from the host env
 * and talk to the shared endpoint. This module builds the child-env overrides from
 * the resolved config so an agent actually runs against the configured endpoint.
 *
 * Pure + side-effect free so it can be unit tested.
 */

export interface ResolvedConfigLike {
  provider: string;
  model: string;
  base_url: string;
  api_key: string | null;
  request_timeout_ms: number;
  enabled: boolean;
  source: { provider: string; model: string; base_url: string; api_key: string; request_timeout_ms: string; enabled: string };
}

/**
 * Build the child-env overrides that point pi at the resolved endpoint.
 *
 * - When the resolved base_url comes from a role/global DB override, set the
 *   provider base-URL env var (LLAMA_SWAP_URL for llama-swap; OpenAI-compatible
 *   vars otherwise) so the child talks to that endpoint.
 * - Otherwise (env/builtin source) return an empty override map — the host env
 *   already carries the right value.
 */
export function endpointEnvOverrides(
  config: ResolvedConfigLike | undefined,
  effProvider: string | undefined,
): Record<string, string> {
  if (!config) return {};
  const isOverride = config.source.base_url === "role" || config.source.base_url === "global";
  if (!isOverride) return {};
  const effBaseUrl = config.base_url;
  if (!effBaseUrl) return {};
  if ((effProvider ?? "").toLowerCase().includes("llama-swap")) {
    return { LLAMA_SWAP_URL: effBaseUrl };
  }
  return { OPENAI_BASE_URL: effBaseUrl, OPENAI_API_BASE: effBaseUrl };
}
