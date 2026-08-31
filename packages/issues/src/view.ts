// Saved named board views — pure view-spec serializer (architect feature #344).
//
// The board's filter combination (lanes shown, priority, assignee, labels,
// free-text search) is a transient per-session thing. A saved named view
// persists it as a stable, URL-encodable spec string so the operator can save,
// re-apply (one click or via a shared URL), rename, and delete presets.
//
// This module is pure and dependency-free so it can be unit-tested completely
// independently of the UI. It defines the ViewSpec shape and the
// buildView / parseView round-trip:
//
//   - buildView(spec)  -> canonical spec string (deterministic key order)
//   - parseView(spec)  -> ViewSpec (throws on an unparseable spec)
//
// The canonical string is itself URL-encodable (values are percent-encoded),
// so `?view=<encodeURIComponent(buildView(spec))>` is directly shareable /
// bookmarked; a shared URL is decoded with decodeURIComponent + parseView.
//
// Determinism: the same ViewSpec ALWAYS serializes to the same string (keys
// are emitted in a fixed order, arrays are sorted, empty/undefined fields are
// omitted), so a view round-trips to an identical spec.

/**
 * A board filter set. All fields are optional — an empty/neutral spec applies
 * no filtering at all (the default board). `lanes` is the list of lane
 * statuses to SHOW; empty/omitted means every lane is shown.
 */
export interface ViewSpec {
  /** Lane statuses to show. Empty/omitted = all lanes shown. */
  lanes?: string[];
  /** Priority filter (one of low/medium/high/urgent). Omitted = all. */
  priority?: string;
  /** Assignee id filter. Omitted = anyone. */
  assigneeId?: number;
  /** Multi-select label filter (AND semantics). Omitted = any. */
  labels?: string[];
  /** Free-text search string. Omitted/blank = no search. */
  search?: string;
}

/** Fixed emission order so the same spec always yields the same string. */
const KEY_ORDER = ["lanes", "priority", "assigneeId", "labels", "search"] as const;

function encodeValue(v: string): string {
  return encodeURIComponent(v);
}

function decodeValue(v: string): string {
  return decodeURIComponent(v);
}

/** Normalize a value list: drop blanks, sort, dedupe (deterministic output). */
function normalizeList(list: readonly string[] | null | undefined): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const v of list ?? []) {
    const s = (v ?? "").trim();
    if (s && !seen.has(s)) {
      seen.add(s);
      out.push(s);
    }
  }
  return out.sort();
}

/**
 * Serialize a filter set into a canonical, URL-encodable view spec string.
 * Deterministic: the same ViewSpec always produces the same string. An empty
 * filter set serializes to the empty string (a neutral spec applying no
 * filtering).
 */
export function buildView(spec: ViewSpec): string {
  const parts: string[] = [];
  const lanes = normalizeList(spec.lanes);
  if (lanes.length) parts.push("lanes=" + encodeValue(lanes.join(",")));
  if (spec.priority) parts.push("priority=" + encodeValue(spec.priority));
  if (spec.assigneeId != null && Number.isFinite(spec.assigneeId)) {
    parts.push("assigneeId=" + encodeValue(String(spec.assigneeId)));
  }
  const labels = normalizeList(spec.labels);
  if (labels.length) parts.push("labels=" + encodeValue(labels.join(",")));
  const search = (spec.search ?? "").trim();
  if (search) parts.push("search=" + encodeValue(search));
  return parts.join("&");
}

/**
 * Parse a view spec string back into a ViewSpec. Round-trips exactly what
 * buildView produced. Throws an Error on an unparseable / malformed spec
 * (unknown keys are ignored so stale/extra params never crash, but a value
 * that fails to percent-decode or a non-numeric assigneeId is rejected).
 */
export function parseView(spec: string): ViewSpec {
  if (spec == null) throw new Error("view spec is null");
  const s = spec.trim();
  if (s === "") return {};
  const out: ViewSpec = {};
  for (const part of s.split("&")) {
    if (!part) continue;
    const eq = part.indexOf("=");
    const rawKey = eq === -1 ? part : part.slice(0, eq);
    const rawValue = eq === -1 ? "" : part.slice(eq + 1);
    const key = decodeValue(rawKey);
    const value = decodeValue(rawValue);
    switch (key) {
      case "lanes": {
        const lanes = value.split(",").map((x) => x.trim()).filter(Boolean).sort();
        if (lanes.length) out.lanes = lanes;
        break;
      }
      case "priority":
        if (value) out.priority = value;
        break;
      case "assigneeId": {
        if (!value) throw new Error("assigneeId is not a number");
        const n = Number(value);
        if (!Number.isFinite(n)) throw new Error("assigneeId is not a number");
        out.assigneeId = n;
        break;
      }
      case "labels": {
        const labels = value.split(",").map((x) => x.trim()).filter(Boolean).sort();
        if (labels.length) out.labels = labels;
        break;
      }
      case "search":
        if (value) out.search = value;
        break;
      default:
        // Unknown keys are ignored so stale/extra query params never crash.
        break;
    }
  }
  return out;
}
