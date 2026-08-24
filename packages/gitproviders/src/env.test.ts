import { describe, it, expect } from "bun:test";
import { gitHostConfigFromEnv } from "./env.js";

describe("gitHostConfigFromEnv", () => {
  it("returns null when kind is missing", () => {
    expect(gitHostConfigFromEnv({})).toBeNull();
  });
  it("returns null for an unsupported kind", () => {
    expect(gitHostConfigFromEnv({ GIT_HOST_KIND: "gitlab" })).toBeNull();
  });
  it("returns null for a supported kind without a token", () => {
    expect(gitHostConfigFromEnv({ GIT_HOST_KIND: "forgejo" })).toBeNull();
  });
  it("parses a valid forgejo config", () => {
    const cfg = gitHostConfigFromEnv({ GIT_HOST_KIND: "forgejo", GIT_HOST_TOKEN: "tok", GIT_HOST_BASE_URL: "http://g", GIT_HOST_DEFAULT_OWNER: "org" });
    expect(cfg?.kind).toBe("forgejo");
    expect(cfg?.token).toBe("tok");
    expect(cfg?.defaultOwner).toBe("org");
  });
  it("parses github config without a base url", () => {
    const cfg = gitHostConfigFromEnv({ GIT_HOST_KIND: "github", GIT_HOST_TOKEN: "tok" });
    expect(cfg?.kind).toBe("github");
  });
});
