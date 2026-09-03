import { describe, it, expect } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DispatchPendingRow } from "@collective/contracts";
import { selectEligible, pickRotated, endpointCapacity, identityToken } from "./dispatcher.js";

const row = (over: Partial<DispatchPendingRow>): DispatchPendingRow => ({
  identity: "devon@thecollective.com",
  role: "developer",
  endpoint: "http://llama-swap:8080/v1",
  endpointBusy: false,
  identityBusy: false,
  stalled: false,
  killed: false,
  work: 1,
  repo: "dylan/thecollective",
  issueId: null,
  reviewPr: null,
  reworkPr: null,
  reworkPrBranch: null,
  ...over,
});

describe("selectEligible", () => {
  it("keeps only identities with work and free endpoints", () => {
    const rows = [
      row({ identity: "devon", work: 3 }),
      row({ identity: "busy", work: 2, endpointBusy: true }),
      row({ identity: "idle", work: 0 }),
      row({ identity: "identityBusy", work: 2, identityBusy: true }),
    ];
    const { eligible } = selectEligible(rows, 0);
    expect(eligible.map((r) => r.identity)).toEqual(["devon"]);
  });

  it("skips freshly-killed identities so the operator's kill is not undone", () => {
    const rows = [
      row({ identity: "devon", work: 3 }),
      row({ identity: "killed", work: 2, killed: true }),
    ];
    const { eligible } = selectEligible(rows, 0);
    expect(eligible.map((r) => r.identity)).toEqual(["devon"]);
  });

  it("no review backlog -> only execution workers are eligible", () => {
    const archi = row({ identity: "archi", role: "architect", issueId: 5, reviewPr: 11 });
    const devon = row({ identity: "devon", work: 1 });
    const { reviewWorkers, execWorkers, eligible } = selectEligible([archi, devon], 0);
    expect(reviewWorkers.map((r) => r.identity)).toEqual(["archi"]);
    expect(execWorkers.map((r) => r.identity)).toEqual(["devon"]);
    expect(eligible.map((r) => r.identity)).toEqual(["devon"]);
  });

  it("review backlog prefers the review worker; falls back to execution when archi is unavailable", () => {
    const archi = row({ identity: "archi", role: "architect", issueId: 5, reviewPr: 11 });
    const devon = row({ identity: "devon" });
    const { eligible } = selectEligible([archi, devon], 2);
    expect(eligible.map((r) => r.identity)).toEqual(["archi"]);
    // archi busy (endpoint cap) -> execution resumes
    const archiBusy = row({ identity: "archi", role: "architect", issueId: 5, reviewPr: 11, endpointBusy: true });
    const { eligible: eligible2 } = selectEligible([archiBusy, devon], 2);
    expect(eligible2.map((r) => r.identity)).toEqual(["devon"]);
  });

  it("PR-less review items are not review work (they can never merge) and do not hold off execution", () => {
    const ghost = row({ identity: "archi", role: "architect", issueId: 5, reviewPr: null });
    const devon = row({ identity: "devon" });
    const { reviewWorkers, eligible } = selectEligible([ghost, devon], 1);
    expect(reviewWorkers).toHaveLength(0);
    expect(eligible.map((r) => r.identity)).toEqual(["devon"]);
  });
});

describe("pickRotated", () => {
  it("rotates away from the last-launched identity", () => {
    const rows = [row({ identity: "devon" }), row({ identity: "juniorbot" })];
    expect(pickRotated(rows, "devon").identity).toBe("juniorbot");
    expect(pickRotated(rows, "juniorbot").identity).toBe("devon");
  });

  it("falls back to the same identity when it is the only one with work", () => {
    const rows = [row({ identity: "devon" })];
    expect(pickRotated(rows, "devon").identity).toBe("devon");
  });
});

describe("endpointCapacity", () => {
  it("allows a launch when below the per-endpoint cap", () => {
    const job = row({ endpoint: "http://llama-swap:8080/v1" });
    expect(endpointCapacity(job, ["http://llama-swap:8080/v1"], 2)).toEqual({ ok: true, onEndpoint: 1 });
  });

  it("blocks when the endpoint already runs at the cap", () => {
    const job = row({ endpoint: "http://llama-swap:8080/v1" });
    const eps = ["http://llama-swap:8080/v1", "http://llama-swap:8080/v1"];
    expect(endpointCapacity(job, eps, 2)).toEqual({ ok: false, onEndpoint: 2 });
  });

  it("different endpoints always run in parallel (no global cap)", () => {
    const job = row({ endpoint: "http://mac-mini:8080/v1" });
    expect(endpointCapacity(job, ["http://llama-swap:8080/v1", "http://llama-swap:8080/v1"], 2)).toEqual({ ok: true, onEndpoint: 0 });
  });
});

describe("identityToken (issue #110)", () => {
  it("returns exactly the identity's own token (local-part key), never another identity's", () => {
    const dir = mkdtempSync(join(tmpdir(), "disp-tokens-"));
    try {
      const file = join(dir, "tokens.json");
      writeFileSync(file, JSON.stringify({ devon: "d", archi: "a", juniorbot: "j" }));
      expect(identityToken("devon@thecollective.com", file)).toBe("d");
      expect(identityToken("juniorbot@thecollective.com", file)).toBe("j");
      expect(identityToken("ghost@thecollective.com", file)).toBe("");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("is empty when no tokens file is available", () => {
    expect(identityToken("devon@thecollective.com", "")).toBe("");
    expect(identityToken("devon@thecollective.com", "/nonexistent/tokens.json")).toBe("");
  });
});
