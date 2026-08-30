import { describe, expect, it } from "bun:test";
import type { IssueDto } from "@collective/contracts";
import {
  CSV_COLUMNS, issuesToCsv, issuesToJson, toExportRow,
} from "./export.js";

function makeIssue(over: Partial<IssueDto> = {}): IssueDto {
  return {
    id: 1,
    project_id: null,
    title: "Test issue",
    description: "A description",
    status: "todo",
    priority: "medium",
    assignee_id: null,
    labels: [],
    due_date: null,
    release_id: null,
    claimed_by: null,
    spec: null,
    spec_rank: null,
    ci_error: null,
    pr_number: null,
    pr_repo: null,
    created_at: 1000,
    updated_at: 2000,
    ...over,
  };
}

const ctx = {
  projectName: (id: number | null) => (id === 7 ? "The Collective" : ""),
  assigneeName: (id: number | null) => (id === 3 ? "devon" : ""),
};

describe("issuesToCsv", () => {
  it("emits a header row for an empty set (no body)", () => {
    const csv = issuesToCsv([], ctx);
    const lines = csv.split("\n");
    expect(lines.length).toBe(1);
    expect(lines[0]).toBe(CSV_COLUMNS.map((c) => c.header).join(","));
  });

  it("header row uses every declared column in order", () => {
    const header = issuesToCsv([], ctx).split("\n")[0];
    expect(header).toBe("id,title,status,priority,assignee,labels,project,spec,spec_rank,description,created_at,updated_at,due_date");
  });

  it("serializes one row per issue, one per line", () => {
    const csv = issuesToCsv([makeIssue(), makeIssue({ id: 2 })], ctx);
    expect(csv.split("\n").length).toBe(3); // header + 2 rows
    expect(csv.split("\n")[1]).toMatch(/^1,/);
    expect(csv.split("\n")[2]).toMatch(/^2,/);
  });

  it("escapes commas, quotes, newlines and CRLF per RFC 4180", () => {
    const issue = makeIssue({
      title: 'Says "hi", and <new>',
      description: "line one\nline two\r\nline three",
      labels: ["a,b", 'c"d', "e"],
    });
    const csv = issuesToCsv([issue], ctx);
    // The description field is multi-line, so the document has embedded
    // newlines; check the whole serialized string rather than splitting on \n.
    expect(csv).toContain('"Says ""hi"", and <new>"');
    expect(csv).toContain('"line one\nline two\r\nline three"');
    // labels join to "a,b,c"d,e" -> one quoted field with a doubled quote
    expect(csv).toContain('"a,b,c""d,e"');
  });

  it("doubles embedded quotes inside a quoted field", () => {
    const issue = makeIssue({ title: 'He said "hello"' });
    const row = issuesToCsv([issue], ctx).split("\n")[1];
    expect(row).toContain('"He said ""hello"""');
  });

  it("resolves assignee and project names through the context", () => {
    const issue = makeIssue({ project_id: 7, assignee_id: 3 });
    const row = issuesToCsv([issue], ctx).split("\n")[1];
    expect(row).toContain("devon");
    expect(row).toContain("The Collective");
  });

  it("falls back to empty strings when no resolver is provided", () => {
    const issue = makeIssue({ project_id: 7, assignee_id: 3 });
    const row = issuesToCsv([issue]).split("\n")[1];
    const cols = row.split(",");
    // assignee is the 5th column, project the 7th
    expect(cols[4]).toBe("");
    expect(cols[6]).toBe("");
  });
});

describe("issuesToJson", () => {
  it("serializes an empty set to an empty array", () => {
    expect(issuesToJson([], ctx)).toBe("[]");
  });

  it("produces valid JSON with the expected fields", () => {
    const json = issuesToJson([makeIssue({ id: 42, title: "Export me" })], ctx);
    const parsed = JSON.parse(json);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatchObject({
      id: 42,
      title: "Export me",
      status: "todo",
      priority: "medium",
      spec_rank: "",
      created_at: 1000,
      updated_at: 2000,
      due_date: null,
    });
  });

  it("carries labels and spec through to JSON", () => {
    const json = issuesToJson([makeIssue({ labels: ["api", "ui"], spec: "some spec" })], ctx);
    const parsed = JSON.parse(json);
    expect(parsed[0].labels).toBe("api,ui");
    expect(parsed[0].spec).toBe("some spec");
  });
});

describe("toExportRow", () => {
  it("flattens every meaningful field of an issue", () => {
    const row = toExportRow(makeIssue({
      title: "T", status: "review", priority: "high",
      project_id: 7, assignee_id: 3, labels: ["x"], spec: "s", spec_rank: "senior",
    }), ctx);
    expect(row).toMatchObject({
      id: 1, title: "T", status: "review", priority: "high",
      assignee: "devon", labels: "x", project: "The Collective",
      spec: "s", spec_rank: "senior", due_date: null,
    });
  });
});
