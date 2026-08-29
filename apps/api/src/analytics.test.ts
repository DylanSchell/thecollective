import { describe, expect, it } from "bun:test";
import {
  buildAnalytics, cycleTime, throughputSeries, agentWorkload,
  type IssueMetric, type ActivityMetric, type AgentMetric, type AnalyticsWindow,
} from "./analytics.js";

const DAY = 24 * 3600 * 1000;
const now = 1_000 * DAY; // a fixed "now" for determinism
const W: AnalyticsWindow = { now, windowStartMs: now - 30 * DAY, bucketMs: DAY };

let seq = 1;
const issue = (p: Partial<IssueMetric>): IssueMetric => ({
  id: seq++, title: "issue #" + seq, projectId: 1, status: "done",
  assigneeId: null, claimedBy: null, claimedAt: null,
  createdAt: now - 5 * DAY, updatedAt: now - 2 * DAY,
  ...p,
});
const moved = (issueId: number, to: string, at: number): ActivityMetric => ({
  issueId, action: "issue.moved", summary: `moved issue #${issueId} to ${to}`, createdAt: at, actorEmail: null,
});

describe("cycleTime", () => {
  it("computes median/p95 over issues completed within the window", () => {
    const issues = [
      issue({ id: 1, title: "a", createdAt: now - 10 * DAY, updatedAt: now - 9 * DAY }),
      issue({ id: 2, title: "b", createdAt: now - 8 * DAY, updatedAt: now - 4 * DAY }),
      issue({ id: 3, title: "c", createdAt: now - 6 * DAY, updatedAt: now - 5 * DAY }),
    ];
    const act = [
      moved(1, "done", now - 9 * DAY),
      moved(2, "done", now - 4 * DAY),
      moved(3, "done", now - 5 * DAY),
    ];
    const out = cycleTime(issues, act, W);
    // cycleMs: 1d, 4d, 1d -> sorted [1d, 1d, 4d]
    expect(out.count).toBe(3);
    expect(out.medianMs).toBe(DAY);
    expect(out.p95Ms).toBe(4 * DAY);
    // recent table newest first
    expect(out.recent[0].issueId).toBe(2);
  });

  it("uses the activity transition time, not updated_at, when available", () => {
    const issues = [issue({ id: 10, title: "x", createdAt: now - 10 * DAY, updatedAt: now - 1 * DAY })];
    const act = [moved(10, "done", now - 3 * DAY)];
    const out = cycleTime(issues, act, W);
    expect(out.recent[0].cycleMs).toBe(7 * DAY);
    expect(out.recent[0].doneAt).toBe(now - 3 * DAY);
  });

  it("falls back to updated_at when no done transition exists", () => {
    const issues = [issue({ id: 20, title: "y", createdAt: now - 10 * DAY, updatedAt: now - 2 * DAY })];
    const out = cycleTime(issues, [], W);
    expect(out.recent[0].cycleMs).toBe(8 * DAY);
  });

  it("excludes non-done and out-of-window issues", () => {
    const issues = [
      issue({ id: 30, title: "open", status: "in_progress", createdAt: now - 1 * DAY }),
      issue({ id: 31, title: "old", createdAt: now - 40 * DAY, updatedAt: now - 35 * DAY }),
    ];
    const act = [moved(30, "in_progress", now - 1 * DAY), moved(31, "done", now - 35 * DAY)];
    const out = cycleTime(issues, act, W);
    expect(out.count).toBe(0);
    expect(out.medianMs).toBeNull();
    expect(out.p95Ms).toBeNull();
  });
});

describe("throughputSeries", () => {
  it("buckets completions per day across the window", () => {
    const issues = [
      issue({ id: 40, createdAt: now - 6 * DAY, updatedAt: now - 5 * DAY }),
      issue({ id: 41, createdAt: now - 6 * DAY, updatedAt: now - 5 * DAY }),
      issue({ id: 42, createdAt: now - 3 * DAY, updatedAt: now - 1 * DAY }),
    ];
    const act = [
      moved(40, "done", now - 5 * DAY),
      moved(41, "done", now - 5 * DAY),
      moved(42, "done", now - 1 * DAY),
    ];
    const out = throughputSeries(issues, act, W);
    expect(out.series.length).toBe(30);
    expect(out.total).toBe(3);
    const idxA = Math.floor((now - 5 * DAY - W.windowStartMs) / DAY);
    const idxB = Math.floor((now - 1 * DAY - W.windowStartMs) / DAY);
    expect(out.series[idxA].count).toBe(2);
    expect(out.series[idxB].count).toBe(1);
  });

  it("returns an all-zero series on no completions", () => {
    const out = throughputSeries([], [], W);
    expect(out.series.length).toBe(30);
    expect(out.total).toBe(0);
    expect(out.series.every((p) => p.count === 0)).toBe(true);
  });
});

describe("agentWorkload", () => {
  const agents: AgentMetric[] = [
    { id: 1, name: "Devon", email: "devon@thecollective.com" },
    { id: 2, name: "Pebble", email: "pebble@thecollective.com" },
  ];
  it("counts open load and completed share per agent", () => {
    const issues = [
      issue({ id: 50, title: "d1", assigneeId: 1, createdAt: now - 3 * DAY, updatedAt: now - 2 * DAY }),
      issue({ id: 51, title: "d2", assigneeId: 2, createdAt: now - 3 * DAY, updatedAt: now - 1 * DAY }),
      issue({ id: 52, title: "d3", assigneeId: 1, createdAt: now - 3 * DAY, updatedAt: now - 2 * DAY }),
      issue({ id: 53, title: "open", status: "in_progress", claimedBy: "devon@thecollective.com", assigneeId: 1 }),
      issue({ id: 54, title: "todo", status: "todo", assigneeId: 2 }),
    ];
    const act = [
      moved(50, "done", now - 2 * DAY),
      moved(51, "done", now - 1 * DAY),
      moved(52, "done", now - 2 * DAY),
    ];
    const out = agentWorkload(issues, agents, act, W);
    const devon = out.find((a) => a.agentId === 1)!;
    const pebble = out.find((a) => a.agentId === 2)!;
    expect(devon.open).toBe(1); // issue 53 in_progress
    expect(devon.completed).toBe(2); // 50, 52
    expect(pebble.open).toBe(1); // issue 54 todo
    expect(pebble.completed).toBe(1); // 51
    expect(devon.share).toBeCloseTo(2 / 3);
    expect(pebble.share).toBeCloseTo(1 / 3);
  });

  it("zero share when nothing completed", () => {
    const out = agentWorkload([], agents, [], W);
    for (const a of out) {
      expect(a.open).toBe(0);
      expect(a.completed).toBe(0);
      expect(a.share).toBe(0);
    }
  });
});

describe("buildAnalytics", () => {
  it("assembles the full payload with generatedAt", () => {
    const payload = buildAnalytics({ issues: [], activity: [], agents: [], window: W });
    expect(payload.cycleTime.count).toBe(0);
    expect(payload.throughput.total).toBe(0);
    expect(payload.workload).toEqual([]);
    expect(payload.generatedAt).toBe(now);
  });
});
