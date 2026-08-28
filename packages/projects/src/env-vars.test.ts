import { describe, it, expect } from "bun:test";
import { openDb, SCHEMA_SQL } from "@collective/core";
import { createProject, updateProject, getProject, parseEnvVars, serializeEnvVars } from "./index.js";

function seed() {
  const db = openDb(":memory:");
  for (const sql of SCHEMA_SQL) db.run(sql);
  return db;
}

describe("project env_vars (deployment configuration)", () => {
  it("serializes and parses a key -> value map", () => {
    const raw = serializeEnvVars({ FOO: "bar", API_KEY: "secret" });
    expect(raw).toBe('{"FOO":"bar","API_KEY":"secret"}');
    expect(parseEnvVars(raw)).toEqual({ FOO: "bar", API_KEY: "secret" });
    expect(parseEnvVars(null)).toEqual({});
    expect(parseEnvVars(undefined)).toEqual({});
    expect(parseEnvVars("not json")).toEqual({});
    expect(parseEnvVars("[]")).toEqual({});
  });

  it("createProject stores env vars and getProject returns them", () => {
    const db = seed();
    const p = createProject(db, { name: "Aircade", deployable: true, deployPort: 8084, envVars: { PORT: "80", GREETING: "hi" } });
    expect(p.env_vars).toEqual({ PORT: "80", GREETING: "hi" });
    expect(getProject(db, p.id)?.env_vars).toEqual({ PORT: "80", GREETING: "hi" });
  });

  it("defaults to an empty env map when none are given", () => {
    const db = seed();
    const p = createProject(db, { name: "Plain" });
    expect(p.env_vars).toEqual({});
  });

  it("updateProject replaces the env map", () => {
    const db = seed();
    const p = createProject(db, { name: "Aircade", deployable: true, deployPort: 8084, envVars: { A: "1" } });
    const updated = updateProject(db, p.id, { envVars: { B: "2", C: "3" } });
    expect(updated?.env_vars).toEqual({ B: "2", C: "3" });
  });

  it("updateProject can clear the env map", () => {
    const db = seed();
    const p = createProject(db, { name: "Aircade", deployable: true, deployPort: 8084, envVars: { A: "1" } });
    const updated = updateProject(db, p.id, { envVars: {} });
    expect(updated?.env_vars).toEqual({});
  });
});
