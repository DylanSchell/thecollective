// Saved named board views — per-project views store (architect feature #344).
//
// A saved view persists a board filter set (a serialized view spec from the
// pure buildView/parseView helper) under a name, scoped to a project. CRUD:
//   - listViews(db, projectId)
//   - getView(db, id)
//   - createView(db, input)        — name required + unique per project
//   - renameView(db, id, name)     — also enforces per-project uniqueness
//   - deleteView(db, id)
//
// Views are additive metadata: creating/applying/renaming/deleting a view never
// mutates issues, labels, templates, or any other board state — they only
// encode filter state. No saved view selected => the board behaves exactly as
// before (per-session filters / keyboard shortcuts unchanged).

import type { Db } from "@collective/core";
import { parseView } from "./view.js";

/** A persisted saved board view. */
export interface SavedView {
  id: number;
  project_id: number | null;
  name: string;
  /** The serialized filter set (buildView output). */
  view_spec: string;
  created_at: number;
  updated_at: number;
}

export interface CreateViewInput {
  projectId?: number;
  /** Human name — required, non-empty, unique per project. */
  name: string;
  /** The serialized filter set; must parse with parseView. */
  viewSpec: string;
}

interface ViewRow {
  id: number; project_id: number | null; name: string;
  view_spec: string; created_at: number; updated_at: number;
}

function rowToView(row: ViewRow): SavedView {
  return {
    id: row.id,
    project_id: row.project_id,
    name: row.name,
    view_spec: row.view_spec,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

/** List saved views for a project (newest first). `projectId` null = global views. */
export function listViews(db: Db, projectId?: number): SavedView[] {
  const rows = projectId != null
    ? db.query<ViewRow>("SELECT * FROM views WHERE project_id = ? ORDER BY created_at ASC, id ASC", projectId)
    : db.query<ViewRow>("SELECT * FROM views ORDER BY created_at ASC, id ASC");
  return rows.map(rowToView);
}

/** Fetch a single saved view by id, or undefined when unknown. */
export function getView(db: Db, id: number): SavedView | undefined {
  const row = db.get<ViewRow>("SELECT * FROM views WHERE id = ?", id);
  return row ? rowToView(row) : undefined;
}

/**
 * Result of createView / renameView. Duplicate names (within a project) are
 * rejected with a clear error so the operator is not silently confused by two
 * views with the same name.
 */
export type ViewResult =
  | { ok: true; view: SavedView }
  | { ok: false; code: "duplicate_name"; error: string }
  | { ok: false; code: "invalid_spec"; error: string }
  | { ok: false; code: "invalid_name"; error: string };

/** Validate + normalize a name. Returns the trimmed name or an error message. */
function normalizeName(name: string): string | { error: string } {
  const trimmed = (name ?? "").trim();
  if (!trimmed) return { error: "name is required" };
  return trimmed;
}

/** True when another view in the same project already uses this name. */
function nameTaken(db: Db, projectId: number | null, name: string, excludeId?: number): boolean {
  const existing = db.get<{ id: number }>(
    "SELECT id FROM views WHERE name = ? AND project_id IS ? AND id != ?",
    name, projectId, excludeId ?? -1,
  );
  return existing != null;
}

/** Create a saved view. Validates the name and that the spec parses. */
export function createView(db: Db, input: CreateViewInput): ViewResult {
  const nameResult = normalizeName(input.name);
  if (typeof nameResult === "object") return { ok: false, code: "invalid_name", error: nameResult.error };
  const name = nameResult;
  // Reject an unparseable spec up front (never persist garbage).
  try {
    parseView(input.viewSpec);
  } catch {
    return { ok: false, code: "invalid_spec", error: "view_spec is not a valid view spec" };
  }
  const projectId = input.projectId ?? null;
  if (nameTaken(db, projectId, name)) {
    return { ok: false, code: "duplicate_name", error: "a view named \"" + name + "\" already exists in this project" };
  }
  const now = Date.now();
  const { lastInsertRowid } = db.run(
    "INSERT INTO views (project_id, name, view_spec, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
    projectId, name, input.viewSpec, now, now,
  );
  return { ok: true, view: getView(db, lastInsertRowid)! };
}

/** Rename a saved view (also enforces per-project uniqueness). */
export function renameView(db: Db, id: number, name: string): ViewResult {
  const existing = getView(db, id);
  if (!existing) return { ok: false, code: "invalid_name", error: "view not found" };
  const nameResult = normalizeName(name);
  if (typeof nameResult === "object") return { ok: false, code: "invalid_name", error: nameResult.error };
  const trimmed = nameResult;
  if (trimmed === existing.name) return { ok: true, view: existing };
  if (nameTaken(db, existing.project_id, trimmed, id)) {
    return { ok: false, code: "duplicate_name", error: "a view named \"" + trimmed + "\" already exists in this project" };
  }
  const now = Date.now();
  db.run("UPDATE views SET name = ?, updated_at = ? WHERE id = ?", trimmed, now, id);
  return { ok: true, view: getView(db, id)! };
}

/** Delete a saved view. Only removes the saved preset — never board state. */
export function deleteView(db: Db, id: number): { ok: true } | { ok: false; code: "not_found" } {
  const existing = getView(db, id);
  if (!existing) return { ok: false, code: "not_found" };
  db.run("DELETE FROM views WHERE id = ?", id);
  return { ok: true };
}
