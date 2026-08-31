import { describe, it, expect } from "bun:test";
import { buildView, parseView, type ViewSpec } from "./view.js";

describe("buildView / parseView (saved board views)", () => {
  it("serializes an empty filter set to the empty string (neutral spec)", () => {
    expect(buildView({})).toBe("");
    expect(buildView({ lanes: [], labels: [], search: "", priority: undefined, assigneeId: undefined })).toBe("");
  });

  it("round-trips an empty spec back to an empty view spec", () => {
    expect(parseView("")).toEqual({});
    expect(parseView(buildView({}))).toEqual({});
  });

  it("serializes a full filter set (all dimensions) deterministically", () => {
    const spec: ViewSpec = {
      lanes: ["todo", "in_progress"],
      priority: "high",
      assigneeId: 5,
      labels: ["bug", "feature"],
      search: "urgent bug",
    };
    const s = buildView(spec);
    // Deterministic key order: lanes, priority, assigneeId, labels, search.
    expect(s).toBe("lanes=in_progress%2Ctodo&priority=high&assigneeId=5&labels=bug%2Cfeature&search=urgent%20bug");
  });

  it("round-trips a full filter set exactly (serialize -> parse -> serialize idempotent)", () => {
    const spec: ViewSpec = {
      lanes: ["todo", "review"],
      priority: "urgent",
      assigneeId: 42,
      labels: ["recurring", "docs"],
      search: "deploy",
    };
    const built = buildView(spec);
    const parsed = parseView(built);
    // parseView returns the same canonical shape (labels/lanes sorted).
    expect(parsed.priority).toBe("urgent");
    expect(parsed.assigneeId).toBe(42);
    expect(parsed.search).toBe("deploy");
    expect(parsed.lanes).toEqual(["review", "todo"]);
    expect(parsed.labels).toEqual(["docs", "recurring"]);
    // Idempotent round-trip: same string every time.
    expect(buildView(parsed)).toBe(built);
    expect(buildView(parseView(built))).toBe(built);
  });

  it("URL encoding/decoding: the spec survives a URL round-trip", () => {
    const spec: ViewSpec = { priority: "high", assigneeId: 3, labels: ["bug"], search: "a & b/c" };
    const built = buildView(spec);
    // Encoded into a query-string value and back.
    const urlEncoded = encodeURIComponent(built);
    const decoded = decodeURIComponent(urlEncoded);
    expect(parseView(decoded)).toEqual({ priority: "high", assigneeId: 3, labels: ["bug"], search: "a & b/c" });
  });

  it("sorts array dimensions so the same set always yields the same string", () => {
    const a = buildView({ lanes: ["todo", "review"], labels: ["bug", "feature"] });
    const b = buildView({ labels: ["feature", "bug"], lanes: ["review", "todo"] });
    expect(a).toBe(b);
  });

  it("ignores blank/empty array entries and trims search", () => {
    expect(buildView({ labels: ["", "bug", " ", "bug"], search: "  x  " })).toBe("labels=bug&search=x");
  });

  it("rejects an unparseable spec (non-numeric assigneeId)", () => {
    expect(() => parseView("assigneeId=abc")).toThrow();
    expect(() => parseView("assigneeId=")).toThrow();
  });

  it("ignores unknown keys and malformed fragments rather than crashing", () => {
    expect(parseView("bogus=1&priority=low")).toEqual({ priority: "low" });
    expect(parseView("priority=high&&")).toEqual({ priority: "high" });
  });

  it("handles percent-encoded values in lanes/labels/search", () => {
    const built = buildView({ labels: ["bug fix"], search: "a&b=c" });
    const parsed = parseView(built);
    expect(parsed.labels).toEqual(["bug fix"]);
    expect(parsed.search).toBe("a&b=c");
  });
});
