import { describe, it, expect } from "bun:test";
import { openDb, SCHEMA_SQL } from "@collective/core";
import { nextFreePort, createProject } from "./index.js";

function seed() {
  const db = openDb(":memory:");
  for (const sql of SCHEMA_SQL) db.run(sql);
  return db;
}

describe("nextFreePort (deploy port allocation)", () => {
  it("returns the base port when nothing is allocated", () => {
    const db = seed();
    expect(nextFreePort(db)).toBe(8081);
  });

  it("skips ports already allocated by other projects", () => {
    const db = seed();
    createProject(db, { name: "A", deployable: true, deployPort: 8081 });
    createProject(db, { name: "B", deployable: true, deployPort: 8084 });
    createProject(db, { name: "C", deployable: true, deployPort: 8085 });
    expect(nextFreePort(db)).toBe(8082);
  });

  it("is deterministic: same allocation set, same port", () => {
    const db1 = seed();
    const db2 = seed();
    createProject(db1, { name: "A", deployable: true, deployPort: 8081 });
    createProject(db2, { name: "A", deployable: true, deployPort: 8081 });
    expect(nextFreePort(db1)).toBe(nextFreePort(db2));
  });

  it("ignores non-deployable projects (no port allocated)", () => {
    const db = seed();
    createProject(db, { name: "cli", deployable: false });
    createProject(db, { name: "site", deployable: true, deployPort: 8081 });
    expect(nextFreePort(db)).toBe(8082);
  });

  it("walks past a contiguous block of allocated ports", () => {
    const db = seed();
    createProject(db, { name: "A", deployable: true, deployPort: 8081 });
    createProject(db, { name: "B", deployable: true, deployPort: 8082 });
    createProject(db, { name: "C", deployable: true, deployPort: 8083 });
    expect(nextFreePort(db)).toBe(8084);
  });
});
