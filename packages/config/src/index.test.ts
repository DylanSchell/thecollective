import { describe, it, expect, beforeEach } from "bun:test";
import { openDb, SCHEMA_SQL } from "@collective/core";
import {
  GLOBAL_ROLE, BUILTIN_PROVIDER, BUILTIN_MODEL, BUILTIN_BASE_URL,
  upsertAgentConfig, clearRoleConfigs, resolveAgentConfig, seedJuniorConfig,
} from "./index.js";

function db() {
  const d = openDb(":memory:");
  for (const sql of SCHEMA_SQL) d.run(sql);
  return d;
}

const EMPTY_ENV = {};
const env = (e: Record<string, string>) => e;

describe("agent config resolution chain", () => {
  let d: ReturnType<typeof db>;

  beforeEach(() => { d = db(); });

  it("no rows + no env -> built-in fallback for all fields, enabled by default", () => {
    const eff = resolveAgentConfig(d, "architect", EMPTY_ENV);
    expect(eff.provider).toBe(BUILTIN_PROVIDER);
    expect(eff.model).toBe(BUILTIN_MODEL);
    expect(eff.base_url).toBe(BUILTIN_BASE_URL);
    expect(eff.enabled).toBe(true);
    expect(eff.api_key).toBeNull(); // no key configured anywhere -> null (never sent)
    expect(eff.source).toEqual({ provider: "builtin", model: "builtin", base_url: "builtin", api_key: "builtin", request_timeout_ms: "builtin", enabled: "default" });
  });

  it("env wins over built-in", () => {
    const eff = resolveAgentConfig(d, "developer", env({ PI_PROVIDER: "openai", LLM_MODEL: "gpt-4o", LLM_BASE_URL: "http://env:8080" }));
    expect(eff.provider).toBe("openai");
    expect(eff.model).toBe("gpt-4o");
    expect(eff.base_url).toBe("http://env:8080");
    expect(eff.source.provider).toBe("env");
    expect(eff.source.model).toBe("env");
    expect(eff.source.base_url).toBe("env");
  });

  it("global ('*') row wins over env; empty role inherits global", () => {
    upsertAgentConfig(d, { role: GLOBAL_ROLE, provider: "global-prov", model: "global-model", base_url: "http://global", enabled: 1 });
    const eff = resolveAgentConfig(d, "marketing", env({ PI_PROVIDER: "openai", LLM_MODEL: "env-model" }));
    expect(eff.provider).toBe("global-prov");
    expect(eff.model).toBe("global-model");
    expect(eff.base_url).toBe("http://global");
    expect(eff.source.provider).toBe("global");
    expect(eff.source.model).toBe("global");
  });

  it("role row wins over global row", () => {
    upsertAgentConfig(d, { role: GLOBAL_ROLE, provider: "global", model: "global-model", base_url: "http://global", enabled: 1 });
    upsertAgentConfig(d, { role: "architect", provider: "role-prov", model: "role-model", base_url: "http://role", enabled: 1 });
    const eff = resolveAgentConfig(d, "architect", env({ PI_PROVIDER: "env" }));
    expect(eff.provider).toBe("role-prov");
    expect(eff.model).toBe("role-model");
    expect(eff.base_url).toBe("http://role");
    expect(eff.source).toEqual({ provider: "role", model: "role", base_url: "role", api_key: "builtin", request_timeout_ms: "builtin", enabled: "role" });
  });

  it("api_key resolves role -> global -> env, and empty means no key", () => {
    // env key when nothing stored
    const fromEnv = resolveAgentConfig(d, "developer", env({ LLM_API_KEY: "env-key" }));
    expect(fromEnv.api_key).toBe("env-key");
    expect(fromEnv.source.api_key).toBe("env");
    // global override wins over env
    upsertAgentConfig(d, { role: GLOBAL_ROLE, api_key: "global-key" });
    const fromGlobal = resolveAgentConfig(d, "developer", env({ LLM_API_KEY: "env-key" }));
    expect(fromGlobal.api_key).toBe("global-key");
    expect(fromGlobal.source.api_key).toBe("global");
    // role override wins over global
    upsertAgentConfig(d, { role: "developer", api_key: "role-key" });
    const fromRole = resolveAgentConfig(d, "developer", env({ LLM_API_KEY: "env-key" }));
    expect(fromRole.api_key).toBe("role-key");
    expect(fromRole.source.api_key).toBe("role");
    // an empty/whitespace stored key is normalized away, so the role inherits global
    upsertAgentConfig(d, { role: "developer", api_key: "   " });
    const inherited = resolveAgentConfig(d, "developer", env({}));
    expect(inherited.api_key).toBe("global-key");
    expect(inherited.source.api_key).toBe("global");
    // with nothing configured anywhere (role empty, no global key, no env) -> no key
    upsertAgentConfig(d, { role: GLOBAL_ROLE, api_key: null });
    const none = resolveAgentConfig(d, "developer", env({}));
    expect(none.api_key).toBeNull();
    expect(none.source.api_key).toBe("builtin");
  });

  it("partial role row inherits per-field (empty provider falls back)", () => {
    upsertAgentConfig(d, { role: GLOBAL_ROLE, provider: "global", model: "global-model", base_url: "http://global", enabled: 1 });
    upsertAgentConfig(d, { role: "developer", model: "dev-model", base_url: "http://dev", enabled: 1 });
    const eff = resolveAgentConfig(d, "developer", EMPTY_ENV);
    expect(eff.provider).toBe("global"); // empty provider inherits
    expect(eff.model).toBe("dev-model");
    expect(eff.base_url).toBe("http://dev");
    expect(eff.source.provider).toBe("global");
    expect(eff.source.model).toBe("role");
  });

  it("disabled role returns enabled:false", () => {
    upsertAgentConfig(d, { role: "support", enabled: 0 });
    const eff = resolveAgentConfig(d, "support", EMPTY_ENV);
    expect(eff.enabled).toBe(false);
    expect(eff.source.enabled).toBe("role");
  });

  it("role with no row inherits global disabled state", () => {
    upsertAgentConfig(d, { role: GLOBAL_ROLE, enabled: 0 });
    const eff = resolveAgentConfig(d, "support", EMPTY_ENV);
    expect(eff.enabled).toBe(false);
    expect(eff.source.enabled).toBe("global");
  });

  it("junior row (Spec 05) resolves to the mac-mini endpoint and wins over built-in", () => {
    upsertAgentConfig(d, { role: "junior", provider: "llama-swap", model: "qwen36-35b", base_url: "http://mac-mini-desktop.local:8080", enabled: 1 });
    const eff = resolveAgentConfig(d, "junior", EMPTY_ENV);
    expect(eff.provider).toBe("llama-swap");
    expect(eff.model).toBe("qwen36-35b");
    expect(eff.base_url).toBe("http://mac-mini-desktop.local:8080");
    expect(eff.source).toEqual({ provider: "role", model: "role", base_url: "role", api_key: "builtin", request_timeout_ms: "builtin", enabled: "role" });
    // every other role keeps the main endpoint
    const dev = resolveAgentConfig(d, "developer", EMPTY_ENV);
    expect(dev.base_url).toBe(BUILTIN_BASE_URL);
  });

  it("seedJuniorConfig seeds a junior row from JUNIOR_LLM_* env (or defaults), and never overwrites an existing row", () => {
    const seeded = seedJuniorConfig(d, { JUNIOR_LLM_BASE_URL: "http://mac-mini:8081" });
    expect(seeded?.role).toBe("junior");
    const eff = resolveAgentConfig(d, "junior", EMPTY_ENV);
    expect(eff.base_url).toBe("http://mac-mini:8081");
    expect(eff.source.base_url).toBe("role");
    // operator edits the row; a later seed must not clobber it
    upsertAgentConfig(d, { role: "junior", model: "operator-model" });
    const again = seedJuniorConfig(d, {});
    expect(again?.model).toBe("operator-model");
    // defaults when no env provided
    const d2 = db();
    const def = seedJuniorConfig(d2, {});
    expect(def?.model).toBe("qwen36-35b");
    expect(def?.base_url).toBe("http://mac-mini-desktop.local:8080");
  });

  it("request timeout resolves role -> global -> env -> builtin (30 min default); 0 means no timeout", () => {
    // built-in default when nothing configured
    const none = resolveAgentConfig(d, "developer", EMPTY_ENV);
    expect(none.request_timeout_ms).toBe(30 * 60_000);
    expect(none.source.request_timeout_ms).toBe("builtin");
    // env override
    const envT = resolveAgentConfig(d, "developer", env({ LLM_REQUEST_TIMEOUT_MS: "60000" }));
    expect(envT.request_timeout_ms).toBe(60_000);
    expect(envT.source.request_timeout_ms).toBe("env");
    // global row override wins over env
    upsertAgentConfig(d, { role: GLOBAL_ROLE, request_timeout_ms: 5 * 60_000 });
    const globalT = resolveAgentConfig(d, "developer", env({ LLM_REQUEST_TIMEOUT_MS: "60000" }));
    expect(globalT.request_timeout_ms).toBe(5 * 60_000);
    expect(globalT.source.request_timeout_ms).toBe("global");
    // role row wins over global; explicit null clears to inherit
    upsertAgentConfig(d, { role: "developer", request_timeout_ms: 60 * 60_000 });
    const roleT = resolveAgentConfig(d, "developer", EMPTY_ENV);
    expect(roleT.request_timeout_ms).toBe(60 * 60_000);
    expect(roleT.source.request_timeout_ms).toBe("role");
    upsertAgentConfig(d, { role: "developer", request_timeout_ms: null });
    const cleared = resolveAgentConfig(d, "developer", EMPTY_ENV);
    expect(cleared.request_timeout_ms).toBe(5 * 60_000); // back to the global row
    expect(cleared.source.request_timeout_ms).toBe("global");
  });

  it("clearRoleConfigs resets role rows back to inherit but keeps the global row", () => {
    upsertAgentConfig(d, { role: GLOBAL_ROLE, model: "global-model" });
    upsertAgentConfig(d, { role: "developer", model: "dev-model", enabled: 0 });
    upsertAgentConfig(d, { role: "architect", model: "arch-model" });
    const cleared = clearRoleConfigs(d, ["developer", "architect"]);
    expect(cleared).toBe(2);
    // developer now inherits from global
    const eff = resolveAgentConfig(d, "developer", EMPTY_ENV);
    expect(eff.model).toBe("global-model");
    expect(eff.source.model).toBe("global");
    // global row preserved
    expect(resolveAgentConfig(d, "architect", EMPTY_ENV).model).toBe("global-model");
  });
});
