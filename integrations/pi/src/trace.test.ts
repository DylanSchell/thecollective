import { describe, it, expect, afterAll } from "bun:test";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tracePlan, latestSessionFile, htmlPathFor } from "./trace.js";

describe("tracePlan (per-run pi trace capture)", () => {
  it("defaults to ~/.collective/traces and enables tracing", () => {
    const p = tracePlan("devon@thecollective.com", {});
    expect(p.enabled).toBe(true);
    expect(p.tracesDir).toMatch(/\.collective\/traces$/);
    expect(p.sessionsDir).toBe(join(p.tracesDir, "sessions"));
    expect(p.sessionId.startsWith("devon-")).toBe(true);
  });

  it("honors COLLECTIVE_TRACES_DIR and sanitizes the session id prefix", () => {
    const p = tracePlan("JuniorBot@thecollective.com", { COLLECTIVE_TRACES_DIR: "/collective-traces" });
    expect(p.tracesDir).toBe("/collective-traces");
    expect(p.sessionsDir).toBe("/collective-traces/sessions");
    expect(p.sessionId.startsWith("juniorbot-")).toBe(true);
  });

  it("gives every run a UNIQUE session id (pi resumes an existing id, appending runs)", () => {
    const a = tracePlan("managerbot@x.com", {}, new Date(1000));
    const b = tracePlan("managerbot@x.com", {}, new Date(2000));
    expect(a.sessionId).not.toBe(b.sessionId);
    expect(a.sessionId.endsWith("-1000")).toBe(true);
  });

  it("disables tracing for empty / 0 / none values (back-compat with --no-session)", () => {
    for (const v of ["", "0", "false", "none", "off"]) {
      expect(tracePlan("devon@x.com", { COLLECTIVE_TRACES_DIR: v }).enabled, `value ${JSON.stringify(v)}`).toBe(false);
    }
  });
});

describe("latestSessionFile + htmlPathFor", () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-trace-"));
  writeFileSync(join(dir, "2026-08-20T05-46-35-412Z_devon.jsonl"), "older");
  writeFileSync(join(dir, "2026-08-20T06-00-00-000Z_devon.jsonl"), "newer");
  writeFileSync(join(dir, "2026-08-20T06-00-00-000Z_other.jsonl"), "other");

  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("picks the newest session file for the identity", () => {
    const f = latestSessionFile(dir, "devon")!;
    expect(f.endsWith("2026-08-20T06-00-00-000Z_devon.jsonl")).toBe(true);
  });

  it("ignores other identities and missing dirs", () => {
    expect(latestSessionFile(dir, "nobody")).toBeUndefined();
    expect(latestSessionFile(join(dir, "does-not-exist"), "devon")).toBeUndefined();
  });

  it("maps the session file to an html path in the traces dir", () => {
    const f = latestSessionFile(dir, "devon")!;
    expect(htmlPathFor(dir, f)).toBe(join(dir, "2026-08-20T06-00-00-000Z_devon.html"));
  });
});
