import { describe, it, expect } from "bun:test";
import { endpointEnvOverrides, type ResolvedConfigLike } from "./endpoint.js";

function cfg(partial: Partial<ResolvedConfigLike>): ResolvedConfigLike {
  return {
    provider: "llama-swap",
    model: "deepseek-v4-flash-0731",
    base_url: "http://host.docker.internal:8080",
    api_key: null,
    request_timeout_ms: 30 * 60_000,
    enabled: true,
    source: { provider: "builtin", model: "builtin", base_url: "builtin", api_key: "builtin", request_timeout_ms: "builtin", enabled: "default" },
    ...partial,
  };
}

describe("endpointEnvOverrides (Spec 05 bridge base_url)", () => {
  it("returns nothing for a builtin/env endpoint source", () => {
    const c = cfg({ base_url: "http://env:8080", source: { provider: "env", model: "env", base_url: "env", api_key: "env", request_timeout_ms: "env", enabled: "env" } });
    expect(endpointEnvOverrides(c, "llama-swap")).toEqual({});
  });

  it("maps a role/global llama-swap override to LLAMA_SWAP_URL", () => {
    const c = cfg({
      provider: "llama-swap", base_url: "http://mac-mini-desktop.local:8080",
      source: { provider: "role", model: "role", base_url: "role", api_key: "role", request_timeout_ms: "role", enabled: "role" },
    });
    expect(endpointEnvOverrides(c, "llama-swap")).toEqual({ LLAMA_SWAP_URL: "http://mac-mini-desktop.local:8080" });
  });

  it("maps a role/global OpenAI-compatible override to OPENAI base-url vars", () => {
    const c = cfg({
      provider: "openai", base_url: "https://custom.example.com/v1",
      source: { provider: "global", model: "global", base_url: "global", api_key: "global", request_timeout_ms: "global", enabled: "global" },
    });
    expect(endpointEnvOverrides(c, "openai")).toEqual({
      OPENAI_BASE_URL: "https://custom.example.com/v1",
      OPENAI_API_BASE: "https://custom.example.com/v1",
    });
  });

  it("returns nothing when there is no resolved config", () => {
    expect(endpointEnvOverrides(undefined, "llama-swap")).toEqual({});
  });
});
