import { describe, it, expect } from "bun:test";
import { openDb, SCHEMA_SQL, type Db } from "@collective/core";
import {
  listViews, getView, createView, renameView, deleteView,
} from "./views.js";
import { buildView } from "./view.js";

function seed(): Db {
  const db = openDb(":memory:");
  for (const sql of SCHEMA_SQL) db.run(sql);
  return db;
}

const spec = buildView({ priority: "high", labels: ["bug"], search: "urgent" });

describe("views store (saved board views)", () => {
  it("createView persists a named view with its spec", () => {
    const db = seed();
    const res = createView(db, { projectId: 1, name: "My urgent", viewSpec: spec });
    expect(res.ok).toBe(true);
    const v = res.ok ? res.view : null!;
    expect(v.id).toBeGreaterThan(0);
    expect(v.name).toBe("My urgent");
    expect(v.view_spec).toBe(spec);
    expect(v.project_id).toBe(1);
  });

  it("listViews returns a project's views in creation order", () => {
    const db = seed();
    createView(db, { projectId: 1, name: "A", viewSpec: spec });
    createView(db, { projectId: 1, name: "B", viewSpec: "" });
    createView(db, { projectId: 2, name: "Other project", viewSpec: spec });
    const list = listViews(db, 1);
    expect(list.map((v) => v.name)).toEqual(["A", "B"]);
    // Per-project scoping: project 2's view is not in project 1's list.
    expect(listViews(db, 2).map((v) => v.name)).toEqual(["Other project"]);
  });

  it("rejects a duplicate name within the same project", () => {
    const db = seed();
    createView(db, { projectId: 1, name: "Same", viewSpec: spec });
    const dup = createView(db, { projectId: 1, name: "Same", viewSpec: "" });
    expect(dup).toMatchObject({ ok: false, code: "duplicate_name" });
    // Same name in a DIFFERENT project is allowed.
    const other = createView(db, { projectId: 2, name: "Same", viewSpec: "" });
    expect(other.ok).toBe(true);
  });

  it("rejects an empty/blank name", () => {
    const db = seed();
    expect(createView(db, { name: "   ", viewSpec: spec })).toMatchObject({ ok: false, code: "invalid_name" });
  });

  it("rejects an unparseable view_spec", () => {
    const db = seed();
    expect(createView(db, { name: "bad", viewSpec: "assigneeId=abc" })).toMatchObject({ ok: false, code: "invalid_spec" });
  });

  it("renameView changes the name and enforces per-project uniqueness", () => {
    const db = seed();
    const a = createView(db, { projectId: 1, name: "One", viewSpec: spec });
    const b = createView(db, { projectId: 1, name: "Two", viewSpec: "" });
    const id = a.ok ? a.view.id : 0;
    const renamed = renameView(db, id, "Renamed");
    expect(renamed.ok).toBe(true);
    expect(renamed.ok && renamed.view.name).toBe("Renamed");
    // Collision with an existing name in the same project.
    expect(renameView(db, id, "Two")).toMatchObject({ ok: false, code: "duplicate_name" });
  });

  it("deleteView removes only the saved preset", () => {
    const db = seed();
    const a = createView(db, { projectId: 1, name: "Gone", viewSpec: spec });
    const id = a.ok ? a.view.id : 0;
    expect(deleteView(db, id)).toEqual({ ok: true });
    expect(getView(db, id)).toBeUndefined();
  });

  it("deleteView returns not_found for a missing id", () => {
    const db = seed();
    expect(deleteView(db, 999)).toEqual({ ok: false, code: "not_found" });
  });
});
