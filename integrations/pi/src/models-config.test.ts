import { describe, it, expect } from "bun:test";
import {
  buildLlamaSwapModelsJson,
  buildSettingsJson,
  normalizeEndpointUrl,
  resolveLlamaSwapBaseUrl,
  MODEL_DEFINITIONS,
  REASONING_BUDGET_TOKENS,
  REASONING_BUDGET_MESSAGE,
} from "./models-config.js";

describe("normalizeEndpointUrl", () => {
  it("appends /v1 to a bare endpoint", () => {
    expect(normalizeEndpointUrl("http://host.docker.internal:8080")).toBe("http://host.docker.internal:8080/v1");
  });
  it("keeps an existing /v1", () => {
    expect(normalizeEndpointUrl("http://x:8080/v1")).toBe("http://x:8080/v1");
  });
  it("strips trailing slashes", () => {
    expect(normalizeEndpointUrl("http://x:8080/")).toBe("http://x:8080/v1");
  });
});

describe("resolveLlamaSwapBaseUrl", () => {
  const env = (v?: string) => ({ LLAMA_SWAP_URL: v });

  it("prefers a role/global DB override", () => {
    const cfg = { base_url: "http://mac-mini-desktop.local:8080", source: { base_url: "role" } };
    expect(resolveLlamaSwapBaseUrl(cfg, env("http://host:8080"))).toBe("http://mac-mini-desktop.local:8080");
  });

  it("falls back to the env var", () => {
    expect(resolveLlamaSwapBaseUrl(undefined, env("http://env:8080"))).toBe("http://env:8080");
  });

  it("falls back to the default", () => {
    expect(resolveLlamaSwapBaseUrl(undefined, env(undefined))).toBe("http://host.docker.internal:8080");
  });

  it("ignores a builtin-sourced base_url (env already carries it)", () => {
    const cfg = { base_url: "http://stale:8080", source: { base_url: "builtin" } };
    expect(resolveLlamaSwapBaseUrl(cfg, env("http://env:8080"))).toBe("http://env:8080");
  });
});

describe("buildLlamaSwapModelsJson", () => {
  it("registers the provider as OpenAI-compatible with a normalized /v1 baseUrl", () => {
    const doc = JSON.parse(buildLlamaSwapModelsJson("http://host.docker.internal:8080"));
    const provider = doc.providers["llama-swap"];
    expect(provider.api).toBe("openai-completions");
    expect(provider.baseUrl).toBe("http://host.docker.internal:8080/v1");
  });

  it("declares both stack models as reasoning-capable", () => {
    const doc = JSON.parse(buildLlamaSwapModelsJson("http://x:8080"));
    const ids = doc.providers["llama-swap"].models.map((m: { id: string }) => m.id);
    expect(ids).toEqual(MODEL_DEFINITIONS.map((m) => m.id));
    for (const m of doc.providers["llama-swap"].models) {
      expect(m.reasoning).toBe(true);
      expect(m.thinkingLevelMap.low).toBe("low");
    }
  });

  it("carries the per-request reasoning budget on every model", () => {
    const doc = JSON.parse(buildLlamaSwapModelsJson("http://x:8080"));
    for (const m of doc.providers["llama-swap"].models) {
      expect(m.samplingParams.reasoning_budget_tokens).toBe(REASONING_BUDGET_TOKENS);
      expect(m.samplingParams.reasoning_budget_message).toBe(REASONING_BUDGET_MESSAGE);
    }
  });
});

describe("buildSettingsJson", () => {
  it("defaults the thinking level to low (4k reasoning budget)", () => {
    const settings = JSON.parse(buildSettingsJson());
    expect(settings.defaultThinkingLevel).toBe("low");
    expect(settings.thinkingBudgets.low).toBe(4096);
  });

  it("carries a per-request provider timeout (default 30 min, overridable)", () => {
    const def = JSON.parse(buildSettingsJson());
    expect(def.retry.provider.timeoutMs).toBe(30 * 60_000);
    const custom = JSON.parse(buildSettingsJson(15 * 60_000));
    expect(custom.retry.provider.timeoutMs).toBe(15 * 60_000);
  });
});
