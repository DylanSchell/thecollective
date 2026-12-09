import { describe, it, expect } from "bun:test";
import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tracePath, writeTraceFile, readTraceFile, deleteTraceFile, resolveTraceDir } from "./trace-store.js";

describe("trace-store", () => {
  it("buckets traces by the low byte of the session id", () => {
    expect(tracePath("/data/traces", 2661)).toBe("/data/traces/65/2661.html");
    expect(tracePath("/data/traces", 256)).toBe("/data/traces/00/256.html");
    expect(tracePath("/data/traces", 255)).toBe("/data/traces/ff/255.html");
  });

  it("resolves the trace root from an explicit dir, TRACE_DIR, or DSH_DB", () => {
    const saved = { TRACE_DIR: process.env.TRACE_DIR, DSH_DB: process.env.DSH_DB };
    try {
      process.env.TRACE_DIR = "/tmp/explicit-traces";
      process.env.DSH_DB = "/data/thecollective.db";
      expect(resolveTraceDir()).toBe("/tmp/explicit-traces");
      expect(resolveTraceDir("/tmp/option-traces")).toBe("/tmp/option-traces");
      delete process.env.TRACE_DIR;
      expect(resolveTraceDir()).toBe("/data/traces");
    } finally {
      if (saved.TRACE_DIR === undefined) delete process.env.TRACE_DIR;
      else process.env.TRACE_DIR = saved.TRACE_DIR;
      if (saved.DSH_DB === undefined) delete process.env.DSH_DB;
      else process.env.DSH_DB = saved.DSH_DB;
    }
  });

  it("writes atomically, reads back, and deletes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "collective-trace-"));
    const path = await writeTraceFile(dir, 2661, "<html>trace</html>");
    expect(path).toBe(tracePath(dir, 2661));
    expect(existsSync(path)).toBe(true);
    expect(await readTraceFile(dir, 2661)).toBe("<html>trace</html>");
    // no temp files left behind in the bucket
    expect(readdirSync(join(dir, "65")).filter((f) => f.includes(".tmp-"))).toHaveLength(0);
    await deleteTraceFile(dir, 2661);
    expect(existsSync(path)).toBe(false);
    expect(await readTraceFile(dir, 2661)).toBeNull();
  });

  it("returns null for a missing trace", async () => {
    const dir = mkdtempSync(join(tmpdir(), "collective-trace-"));
    expect(await readTraceFile(dir, 42)).toBeNull();
  });
});
