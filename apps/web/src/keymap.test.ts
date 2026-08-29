import { describe, expect, it } from "bun:test";
import {
  BINDINGS, LANE_BINDINGS, LANE_JUMP_KEYS, LANE_ORDER,
  buildHelpTable, isLaneJumpPrefix, laneKeyToLane,
} from "./keymap.js";

describe("keymap bindings", () => {
  it("defines all the core bindings from the issue", () => {
    const ids = BINDINGS.map((b) => b.id);
    expect(ids).toContain("move-next");      // j
    expect(ids).toContain("move-prev");      // k
    expect(ids).toContain("lane-prev");      // h
    expect(ids).toContain("lane-next");      // l
    expect(ids).toContain("lane-jump");      // g + [lane]
    expect(ids).toContain("focus-search");   // /
    expect(ids).toContain("new-issue");      // n
    expect(ids).toContain("open-detail");    // Enter
    expect(ids).toContain("close");          // Esc
    expect(ids).toContain("help");           // ?
  });

  it("keeps binding ids unique", () => {
    const ids = BINDINGS.map((b) => b.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("every binding has a display chord and a description", () => {
    for (const b of BINDINGS) {
      expect(b.keys.trim().length).toBeGreaterThan(0);
      expect(b.description.trim().length).toBeGreaterThan(0);
    }
  });
});

describe("lane traversal order", () => {
  it("matches the board column order", () => {
    expect(LANE_ORDER).toEqual(["todo", "in_progress", "review", "deploy", "done"]);
  });
});

describe("g + [lane] chord", () => {
  it("maps each lane to its jump key", () => {
    expect(laneKeyToLane("t")).toBe("todo");
    expect(laneKeyToLane("i")).toBe("in_progress");
    expect(laneKeyToLane("r")).toBe("review");
    expect(laneKeyToLane("d")).toBe("deploy");
    expect(laneKeyToLane("o")).toBe("done");
  });

  it("returns null for keys that are not lane jumps", () => {
    expect(laneKeyToLane("x")).toBeNull();
    expect(laneKeyToLane("g")).toBeNull();
    expect(laneKeyToLane("")).toBeNull();
  });

  it("recognises the g prefix key", () => {
    expect(isLaneJumpPrefix("g")).toBe(true);
    expect(isLaneJumpPrefix("G")).toBe(false);
    expect(isLaneJumpPrefix("t")).toBe(false);
  });

  it("covers every lane with a jump key", () => {
    const keys = Object.values(LANE_JUMP_KEYS);
    for (const lane of LANE_ORDER) expect(keys).toContain(lane);
  });
});

describe("help table builder", () => {
  it("builds a row for every top-level binding", () => {
    const rows = buildHelpTable();
    const labels = rows.map((r) => r.label);
    for (const b of BINDINGS) {
      if (b.id === "lane-jump") continue; // expanded into per-lane rows below
      expect(labels).toContain(b.label);
    }
  });

  it("expands the lane-jump chord into one row per lane", () => {
    const rows = buildHelpTable();
    const labels = rows.map((r) => r.label);
    for (const lb of LANE_BINDINGS) {
      expect(labels).toContain(lb.label);
    }
  });

  it("lists the help and close rows", () => {
    const rows = buildHelpTable();
    expect(rows.some((r) => r.label === "Shortcut help")).toBe(true);
    expect(rows.some((r) => r.label === "Close")).toBe(true);
  });

  it("every help row has keys, a label and a description", () => {
    for (const r of buildHelpTable()) {
      expect(r.keys.trim().length).toBeGreaterThan(0);
      expect(r.label.trim().length).toBeGreaterThan(0);
      expect(r.description.trim().length).toBeGreaterThan(0);
    }
  });
});
