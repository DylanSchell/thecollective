// Client-side import helper (architect feature #367).
//
// The board can EXPORT issues to CSV/JSON (issue #249); this is the reverse
// path. The heavy lifting (parsing + per-row validation) lives in the pure,
// dependency-free parseImport from @collective/issues (unit-tested there). This
// module is a thin web wrapper that detects the format from the filename (with
// a content fallback) and produces a preview the operator reviews before
// confirming. Imported as a subpath so only this tiny module (no DB backend)
// lands in the web bundle.
import { parseImport, type ImportContext, type ImportFormat, type ImportParseResult } from "@collective/issues/src/import.js";

/** Detect the import format from a filename, falling back to content sniffing. */
export function detectFormat(filename: string, content: string): ImportFormat {
  const lower = filename.toLowerCase();
  if (lower.endsWith(".json")) return "json";
  if (lower.endsWith(".csv")) return "csv";
  const t = content.trim();
  return t.startsWith("[") || t.startsWith("{") ? "json" : "csv";
}

/**
 * Parse an uploaded file's content for preview. Never throws on bad rows —
 * per-row errors are reported in the returned ImportParseResult. Only a
 * fundamentally unreadable document (non-array JSON) throws.
 */
export function parseImportFile(content: string, filename: string, ctx: ImportContext = {}): { format: ImportFormat; result: ImportParseResult } {
  const format = detectFormat(filename, content);
  return { format, result: parseImport(content, format, ctx) };
}
