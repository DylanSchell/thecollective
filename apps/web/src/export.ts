// Board/issues export to CSV and JSON (issue #249).
//
// This module is deliberately pure and framework-agnostic: it turns the board's
// already-loaded live payload (IssueDto[]) into CSV and JSON data files, with no
// React, DOM or Blob imports — so it is unit-testable in isolation
// (export.test.ts). The Board owns the client-side download wiring (Blob + an
// anchor click), which serializes whatever the operator is currently seeing
// (the filtered issue set) and hands the resulting string to a file download.
import type { IssueDto } from "@collective/contracts";

// One flattened, export-friendly row per issue. Keeps every field the live
// board payload carries that is meaningful for sharing/archiving/analysis:
// id, title, status, priority, assignee (name), labels, project (name),
// timestamps (created/updated/due) and spec.
export interface ExportRow {
  id: number;
  title: string;
  status: string;
  priority: string;
  assignee: string;
  labels: string;      // comma-separated label names
  project: string;     // project name
  spec: string;
  spec_rank: string;
  description: string;
  created_at: number;
  updated_at: number;
  due_date: number | null;
}

// Optional name resolvers. Kept optional so the serializer stays pure and
// dependency-free; the Board passes its project/assignee lookup maps so the
// export contains human-readable names rather than raw ids. When omitted (as
// in unit tests), ids fall back to empty strings.
export interface IssueExportContext {
  projectName?: (id: number | null) => string;
  assigneeName?: (id: number | null) => string;
}

export const CSV_COLUMNS: { key: keyof ExportRow; header: string }[] = [
  { key: "id", header: "id" },
  { key: "title", header: "title" },
  { key: "status", header: "status" },
  { key: "priority", header: "priority" },
  { key: "assignee", header: "assignee" },
  { key: "labels", header: "labels" },
  { key: "project", header: "project" },
  { key: "spec", header: "spec" },
  { key: "spec_rank", header: "spec_rank" },
  { key: "description", header: "description" },
  { key: "created_at", header: "created_at" },
  { key: "updated_at", header: "updated_at" },
  { key: "due_date", header: "due_date" },
];

// Flatten a single issue into a plain ExportRow, resolving names via the
// (optional) context. Never throws on a missing resolver — it falls back to a
// stable empty string so one bad id can't kill the whole export.
export function toExportRow(issue: IssueDto, ctx: IssueExportContext = {}): ExportRow {
  return {
    id: issue.id,
    title: issue.title,
    status: issue.status,
    priority: issue.priority,
    assignee: ctx.assigneeName?.(issue.assignee_id ?? null) ?? "",
    labels: issue.labels.join(","),
    project: ctx.projectName?.(issue.project_id ?? null) ?? "",
    spec: issue.spec ?? "",
    spec_rank: issue.spec_rank ?? "",
    description: issue.description ?? "",
    created_at: issue.created_at,
    updated_at: issue.updated_at,
    due_date: issue.due_date,
  };
}

// Escape a single CSV field: quote when it contains a comma, quote, newline or
// carriage return, and double any embedded quotes (RFC 4180). All values pass
// through here so numbers and nulls are stringified consistently.
function csvField(value: string | number | null): string {
  const s = value == null ? "" : String(value);
  if (s.includes(",") || s.includes('"') || s.includes("\n") || s.includes("\r")) {
    return '"' + s.replace(/"/g, '""') + '"';
  }
  return s;
}

// Serialize an issue set to a CSV document with a header row. Pure and
// dependency-free: callers decide the file extension/mime when they download.
export function issuesToCsv(issues: IssueDto[], ctx: IssueExportContext = {}): string {
  const header = CSV_COLUMNS.map((c) => c.header).join(",");
  const rows = issues.map((i) => toExportRow(i, ctx));
  const body = rows.map((r) => CSV_COLUMNS.map((c) => csvField(r[c.key])).join(","));
  return [header, ...body].join("\n");
}

// Serialize an issue set to a JSON document. Each entry is the flattened
// ExportRow (same source as the CSV export), so both formats always agree.
export function issuesToJson(issues: IssueDto[], ctx: IssueExportContext = {}): string {
  return JSON.stringify(issues.map((i) => toExportRow(i, ctx)), null, 2);
}

// Client-side download of an already-serialized string as a file. Lives here
// (rather than the Board) so it stays a tiny, testable helper, but it does use
// the DOM Blob API — the only function in this module that touches the browser.
export function downloadText(filename: string, content: string, mime = "text/plain;charset=utf-8"): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
