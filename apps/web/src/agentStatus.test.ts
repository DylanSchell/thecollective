import { describe, expect, it } from "bun:test";
import {
  STATUS_COLORS, STATUS_LABELS, statusDotStyle, statusPulses, statusSummary,
} from "./agentStatus.js";

describe("status-dot rendering", () => {
  it("labels each status", () => {
    expect(STATUS_LABELS.busy).toBe("busy");
    expect(STATUS_LABELS.idle).toBe("idle");
    expect(STATUS_LABELS.offline).toBe("offline");
    expect(STATUS_LABELS.cooldown).toBe("cooldown");
  });

  it("maps every status to a distinct color", () => {
    const colors = Object.values(STATUS_COLORS);
    expect(new Set(colors).size).toBe(4);
    expect(STATUS_COLORS.busy).toBe("#22c55e");
  });

  it("produces a round dot of the requested size", () => {
    const s = statusDotStyle("idle", 12) as Record<string, string | number>;
    expect(s.width).toBe(12);
    expect(s.height).toBe(12);
    expect(s.borderRadius).toBe(12);
    expect(s.background).toBe(STATUS_COLORS.idle);
  });

  it("pulses only busy agents", () => {
    expect(statusPulses("busy")).toBe(true);
    expect(statusPulses("idle")).toBe(false);
    expect(statusPulses("offline")).toBe(false);
    expect(statusPulses("cooldown")).toBe(false);
    expect(statusDotStyle("busy").animation).toContain("livepulse");
    expect(statusDotStyle("idle").animation).toBeUndefined();
  });
});

describe("statusSummary", () => {
  it("renders nonzero statuses in a stable order", () => {
    expect(statusSummary({ busy: 5, idle: 2, offline: 1, cooldown: 0 })).toBe("5 busy, 2 idle, 1 offline");
  });

  it("renders an empty roster as 0 agents", () => {
    expect(statusSummary({ busy: 0, idle: 0, offline: 0, cooldown: 0 })).toBe("0 agents");
  });

  it("skips zeroed statuses", () => {
    expect(statusSummary({ busy: 3, idle: 0, offline: 0, cooldown: 0 })).toBe("3 busy");
  });
});
