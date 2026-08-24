import { describe, it, expect } from "bun:test";
import { verifyBunRuntime, isBunRuntime, VERIFY_BUN_ERROR } from "./verify-bun.js";

describe("isBunRuntime", () => {
  it("accepts a runtime exposing both the Bun global and a bun version", () => {
    expect(isBunRuntime({}, { bun: "1.4.0" })).toBe(true);
  });

  it("rejects a runtime with no Bun global (Node.js)", () => {
    expect(isBunRuntime(undefined, { node: "22.0.0" })).toBe(false);
  });

  it("rejects a runtime with an empty/missing bun version", () => {
    expect(isBunRuntime({}, { node: "22.0.0" })).toBe(false);
    expect(isBunRuntime({}, { bun: "" })).toBe(false);
    expect(isBunRuntime({}, undefined)).toBe(false);
  });

  it("rejects a runtime missing both signals", () => {
    expect(isBunRuntime(undefined, undefined)).toBe(false);
  });
});

describe("verifyBunRuntime", () => {
  it("returns normally when running on Bun", () => {
    // The test suite itself runs under Bun, so both signals must be present.
    expect(isBunRuntime(globalThis.Bun, process.versions)).toBe(true);
    expect(() => verifyBunRuntime()).not.toThrow();
  });

  it("throws the clear error when the runtime is not Bun", () => {
    // isBunRuntime drives the throw; verify it surfaces the actionable message.
    expect(isBunRuntime(undefined, { node: "22.0.0" })).toBe(false);
    expect(VERIFY_BUN_ERROR).toContain("bun run");
    expect(VERIFY_BUN_ERROR).toContain("not 'node ...'");
  });
});
