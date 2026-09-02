// Guarded import of issues from CSV/JSON (architect feature #367).
//
// The board can EXPORT issues to CSV and JSON (issue #249) but had no reverse
// path: a backup or a spreadsheet of tasks could not be loaded back onto the
// board. This module is the pure, dependency-free parser/validator that reads a
// previously-exported (or spreadsheet-shaped) CSV/JSON document and produces
// per-row normalized issue specs, reporting errors without aborting the batch.
//
// It deliberately stays UI- and DB-agnostic (no React, no Db) so it is
// unit-testable in isolation (import.test.ts). The API layer owns the actual
// creation via importIssues(); the web UI owns the file picker and confirmation
// dialog. Nothing is mutated here — parse only.
import { sanitizeLabels } from "./labels.js";
import type { IssuePriority, IssueStatus } from "@collective/core";

export type ImportFormat = "csv" | "json";

/** The known lane/status set (mirrors IssueStatus). */
export const IMPORT_STATUSES: IssueStatus[] = ["backlog", "todo", "in_progress", "review", "deploy", "done"];
/** The known priority set (mirrors IssuePriority). */
export const IMPORT_PRIORITIES: IssuePriority[] = ["low", "medium", "high", "urgent"];
/** The known spec-rank set. */
export const IMPORT_RANKS: ("junior" | "senior")[] = ["junior", "senior"];

/**
 * A single normalized, validated issue ready to create. Fresh issues only — the
 * source id, created/updated timestamps, release and PR references are never
 * carried over (the operator creates new board items, not clones of history).
 */
export interface ImportIssueSpec {
  title: string;
  description: string;
  status: IssueStatus;
  priority: IssuePriority;
  labels: string[];
  projectId?: number;
  assigneeId?: number;
  spec?: string;
  specRank?: "junior" | "senior";
  dueDate?: number | null;
}

/** Per-row outcome of parsing: valid rows carry an issue, invalid rows carry errors. */
export interface ImportRowResult {
  /** 1-based data-row number (for humans). CSV: row after the header; JSON: array index + 1. */
  rowIndex: number;
  /** Best-effort title for display ("" when the row is missing a title). */
  title: string;
  /** Present only when the row is valid (no hard errors). */
  issue?: ImportIssueSpec;
  errors: string[];
  warnings: string[];
}

export interface ImportParseResult {
  format: ImportFormat;
  rows: ImportRowResult[];
  validCount: number;
  invalidCount: number;
}

/** Outcome of creating one imported issue. */
export interface ImportIssueResult {
  rowIndex: number;
  title: string;
  ok: boolean;
  issueId?: number;
  error?: string;
}

/** Aggregate result of importIssues: totals + per-issue outcomes. */
export interface ImportIssuesOutput {
  total: number;
  created: number;
  invalid: number;
  results: ImportIssueResult[];
}

/**
 * Optional resolvers the parser uses to validate/normalize names. The parser is
 * pure: it never touches the DB, so name→id resolution is injected. When a
 * resolver is omitted, a present name simply cannot be validated and is
 * reported as a warning rather than a hard error (the row still imports).
 */
export interface ImportContext {
  /** Target project every imported issue lands in (operator-chosen). */
  targetProjectId?: number;
  /** Resolve a project name (the export's project column) to its id. */
  projectIdByName?: (name: string) => number | null;
  /** Resolve an assignee name to a user id (validates against known users). */
  assigneeIdByName?: (name: string) => number | null;
  /** Default lane for rows that omit status (default "todo"). */
  defaultStatus?: IssueStatus;
  /** Default priority for rows that omit priority (default "medium"). */
  defaultPriority?: IssuePriority;
}

/**
 * Field aliases: the export header names plus common spreadsheet synonyms, so
 * a hand-built CSV with "lane"/"priority"/"title" columns also imports. All
 * lookups are case-insensitive on the lower-cased key.
 */
const FIELD_ALIASES: Record<string, string[]> = {
  title: ["title"],
  description: ["description", "desc", "body"],
  status: ["status", "lane", "column", "state", "board"],
  priority: ["priority"],
  assignee: ["assignee", "assignee_name", "owner"],
  labels: ["labels", "label", "tags", "tag"],
  project: ["project", "project_name"],
  spec: ["spec"],
  spec_rank: ["spec_rank", "specrank", "spec-rank"],
  due_date: ["due_date", "duedate", "due-date", "dueDate", "due"],
};

type RowRecord = Record<string, unknown>;

// Return the first present value across a field's alias keys, stringified.
// Arrays (e.g. a JSON labels array) are joined with a comma so the shared
// label-splitting logic handles both "a,b" and ["a","b"].
function pick(rec: RowRecord, field: string): string {
  for (const key of FIELD_ALIASES[field] ?? []) {
    const v = rec[key];
    if (v == null) continue;
    if (Array.isArray(v)) return v.map((x) => String(x)).join(",");
    return String(v);
  }
  return "";
}

/** Normalize a raw string into a number of milliseconds, or null when blank/invalid. */
function parseDateMs(v: string): number | null {
  if (!v) return null;
  const n = Number(v);
  if (!Number.isNaN(n) && n > 0) return n;
  const d = Date.parse(v);
  return Number.isNaN(d) ? null : d;
}

/** Normalize + validate a single raw row into an ImportIssueSpec (or errors). */
function normalizeRow(rec: RowRecord, ctx: ImportContext, rowIndex: number): ImportRowResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  const title = pick(rec, "title").trim();
  if (!title) errors.push("title is required");

  // Lane: default when omitted; hard error when an unknown lane is supplied.
  let status: IssueStatus = ctx.defaultStatus ?? "todo";
  // Normalize spaces to underscores so a spreadsheet's "In Progress" maps to the
  // internal "in_progress" lane key.
  const statusRaw = pick(rec, "status").trim().toLowerCase().replace(/\s+/g, "_");
  if (statusRaw) {
    if ((IMPORT_STATUSES as string[]).includes(statusRaw)) {
      status = statusRaw as IssueStatus;
    } else {
      errors.push(`invalid status "${statusRaw}" (expected ${IMPORT_STATUSES.join("/")})`);
    }
  }

  // Priority: default when omitted; hard error when unknown.
  let priority: IssuePriority = ctx.defaultPriority ?? "medium";
  const priorityRaw = pick(rec, "priority").trim().toLowerCase();
  if (priorityRaw) {
    if ((IMPORT_PRIORITIES as string[]).includes(priorityRaw)) {
      priority = priorityRaw as IssuePriority;
    } else {
      errors.push(`invalid priority "${priorityRaw}" (expected ${IMPORT_PRIORITIES.join("/")})`);
    }
  }

  // Labels: split on commas, trim, then sanitize against the catalog. Unknown
  // keys are dropped (same rule as every other label write) and reported as a
  // warning so the operator sees what was discarded.
  const labelsRaw = pick(rec, "labels");
  const rawLabels = labelsRaw ? labelsRaw.split(",").map((s) => s.trim()).filter(Boolean) : [];
  const labels = sanitizeLabels(rawLabels);
  if (labels.length !== rawLabels.length) {
    warnings.push(`dropped ${rawLabels.length - labels.length} unknown label(s)`);
  }

  // Assignee: resolve a name to a user id when a resolver is provided.
  let assigneeId: number | undefined;
  const assigneeRaw = pick(rec, "assignee").trim();
  if (assigneeRaw) {
    if (ctx.assigneeIdByName) {
      const id = ctx.assigneeIdByName(assigneeRaw);
      if (id == null) {
        errors.push(`unknown assignee "${assigneeRaw}"`);
      } else {
        assigneeId = id;
      }
    } else {
      warnings.push(`assignee "${assigneeRaw}" not resolved (no resolver)`);
    }
  }

  // Project: operator-chosen target wins; otherwise resolve the export's
  // project column. An unresolved name is a warning (falls back to target/null).
  let projectId: number | undefined = ctx.targetProjectId;
  const projectRaw = pick(rec, "project").trim();
  if (projectRaw && projectId == null && ctx.projectIdByName) {
    projectId = ctx.projectIdByName(projectRaw) ?? undefined;
    if (projectId == null) warnings.push(`unknown project "${projectRaw}"`);
  }

  // Spec + spec rank are carried over (fresh issue keeps its spec text).
  const spec = pick(rec, "spec") || undefined;
  let specRank: "junior" | "senior" | undefined;
  const rankRaw = pick(rec, "spec_rank").trim().toLowerCase();
  if (rankRaw) {
    if ((IMPORT_RANKS as string[]).includes(rankRaw)) {
      specRank = rankRaw as "junior" | "senior";
    } else {
      warnings.push(`ignored unknown spec_rank "${rankRaw}"`);
    }
  }

  // Due date is scheduling data, not a "timestamp" — carry it over when valid.
  let dueDate: number | null | undefined;
  const dueRaw = pick(rec, "due_date").trim();
  if (dueRaw) {
    dueDate = parseDateMs(dueRaw);
    if (dueDate == null) warnings.push(`ignored unparseable due_date "${dueRaw}"`);
  }

  const result: ImportRowResult = { rowIndex, title, errors, warnings };
  if (errors.length === 0) {
    result.issue = {
      title,
      description: pick(rec, "description"),
      status,
      priority,
      labels,
      projectId,
      assigneeId,
      spec,
      specRank,
      dueDate,
    };
  }
  return result;
}

/** Minimal RFC 4180 CSV parser (handles quoted commas, quotes and newlines). */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  const pushField = () => { row.push(field); field = ""; };
  const pushRow = () => { pushField(); rows.push(row); row = []; };
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
        inQuotes = false; i++; continue;
      }
      field += ch; i++; continue;
    }
    if (ch === '"') { inQuotes = true; i++; continue; }
    if (ch === ',') { pushField(); i++; continue; }
    if (ch === '\r') { i++; continue; } // CRLF: consume the \r, the \n ends the row
    if (ch === '\n') { pushRow(); i++; continue; }
    field += ch; i++;
  }
  // Flush a trailing field/row that wasn't terminated by a newline.
  if (field !== "" || row.length > 0) pushRow();
  return rows;
}

/** Parse a CSV document: first row is the header, the rest are data rows. */
function parseCsvRows(text: string, ctx: ImportContext): ImportRowResult[] {
  const grid = parseCsv(text);
  if (grid.length === 0) return [];
  const header = grid[0].map((h) => h.trim().toLowerCase());
  const out: ImportRowResult[] = [];
  for (let r = 1; r < grid.length; r++) {
    const cells = grid[r];
    const rec: RowRecord = {};
    header.forEach((h, idx) => {
      if (!h) return;
      rec[h] = cells[idx] ?? "";
    });
    // Skip a fully blank row (a trailing newline artifact or a stray empty line).
    if (Object.values(rec).every((v) => v === "")) continue;
    out.push(normalizeRow(rec, ctx, r)); // rowIndex = data-row number
  }
  return out;
}

/** Parse a JSON snapshot: an array of export-shaped objects. */
function parseJsonRows(text: string, ctx: ImportContext): ImportRowResult[] {
  const data = JSON.parse(text);
  if (!Array.isArray(data)) throw new Error("JSON import must be an array of issues");
  const out: ImportRowResult[] = [];
  data.forEach((item, idx) => {
    if (item == null || typeof item !== "object") {
      out.push({ rowIndex: idx + 1, title: "", errors: ["row is not an object"], warnings: [] });
      return;
    }
    out.push(normalizeRow(item as RowRecord, ctx, idx + 1));
  });
  return out;
}

/**
 * Parse + validate a CSV or JSON import document. Returns per-row outcomes (a
 * valid issue spec or a list of errors) and never throws on bad rows — only on
 * a fundamentally unreadable document (non-array JSON, empty file). An empty
 * file yields zero rows. Nothing is created here; this is the preview/validation
 * step the operator sees before confirming.
 */
export function parseImport(text: string, format: ImportFormat, ctx: ImportContext = {}): ImportParseResult {
  if (!text || !text.trim()) {
    return { format, rows: [], validCount: 0, invalidCount: 0 };
  }
  const rows = format === "csv" ? parseCsvRows(text, ctx) : parseJsonRows(text, ctx);
  return {
    format,
    rows,
    validCount: rows.filter((r) => r.issue).length,
    invalidCount: rows.filter((r) => !r.issue).length,
  };
}
