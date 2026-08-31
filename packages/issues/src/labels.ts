// Color-coded issue labels/tags (architect feature #302).
//
// A single, predefined, stable catalog of label keys with display names and
// fixed hex colors. This is the single source of truth for label name + color,
// shared by the API and the web so both render identical chips for a given key.
// Unknown/stale label keys are simply not in the catalog and fall back to a
// neutral color — legacy data never crashes rendering.

/** A single predefined label: its stable key, human name, and fixed color. */
export interface LabelDef {
  /** Stable identifier stored on the issue (e.g. "bug"). */
  key: string;
  /** Human-readable name shown on the chip (e.g. "Bug"). */
  name: string;
  /** Fixed hex color used to render the colored chip. */
  color: string;
}

/**
 * The predefined label catalog — a small fixed set with STABLE color
 * assignments. Additive only: existing keys must keep their key/name/color so
 * already-stored label data keeps rendering identically. User-defined/custom
 * labels and custom colors are intentionally out of scope (fixed catalog).
 */
export const LABEL_CATALOG: LabelDef[] = [
  { key: "feature", name: "Feature", color: "#2563eb" }, // blue
  { key: "bug", name: "Bug", color: "#dc2626" }, // red
  { key: "spec", name: "Spec", color: "#7c3aed" }, // purple
  { key: "docs", name: "Docs", color: "#0d9488" }, // teal
  { key: "chore", name: "Chore", color: "#64748b" }, // gray
  { key: "architect-feature", name: "Architect", color: "#16a34a" }, // green
  { key: "research", name: "Research", color: "#ea580c" }, // orange
  { key: "recurring", name: "Recurring", color: "#0891b2" }, // cyan (issue #321)
];

/** Fixed neutral color for label keys that are not part of the catalog. */
export const UNKNOWN_LABEL_COLOR = "#94a3b8";

const CATALOG_BY_KEY = new Map<string, LabelDef>(LABEL_CATALOG.map((l) => [l.key, l]));

/** Meta (name + fixed color) for a label key, or null when the key is unknown. */
export function labelMeta(key: string): LabelDef | null {
  return CATALOG_BY_KEY.get(key) ?? null;
}

/** True when the key is a predefined catalog label. */
export function isValidLabel(key: string): boolean {
  return CATALOG_BY_KEY.has(key);
}

/**
 * Normalize a list of label keys: keep only catalog keys, drop non-strings and
 * unknown/stale keys, and dedupe while preserving first-seen order. Unknown
 * keys are silently dropped so rendering/persistence never crashes on legacy
 * data. This is the single validation point for label writes.
 */
export function sanitizeLabels(keys: readonly string[] | null | undefined): string[] {
  if (!Array.isArray(keys)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const k of keys) {
    if (typeof k !== "string") continue;
    if (!CATALOG_BY_KEY.has(k)) continue;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(k);
  }
  return out;
}

/** Fixed hex color for a label key, or the neutral unknown-color fallback. */
export function labelColor(key: string): string {
  return CATALOG_BY_KEY.get(key)?.color ?? UNKNOWN_LABEL_COLOR;
}

/**
 * True when an issue's labels carry ALL of the required (selected) labels — the
 * AND semantics used by the board's multi-select label filter. An empty
 * `required` set matches every issue. Operates on raw stored keys so it works
 * regardless of whether they came from the catalog.
 */
export function matchesAllLabels(
  issueLabels: readonly string[] | null | undefined,
  required: readonly string[],
): boolean {
  if (required.length === 0) return true;
  const have = new Set(issueLabels ?? []);
  return required.every((k) => have.has(k));
}
