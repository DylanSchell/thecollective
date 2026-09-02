import { describe, expect, it } from "bun:test";
import { parseImport, IMPORT_STATUSES, IMPORT_PRIORITIES } from "./import.js";

// The export shape (issue #249): id,title,status,priority,assignee,labels,
// project,spec,spec_rank,description,created_at,updated_at,due_date.
const CSV_HEADER = "id,title,status,priority,assignee,labels,project,spec,spec_rank,description,created_at,updated_at,due_date";

const ctx = {
  targetProjectId: 7,
  projectIdByName: (name: string) => (name.toLowerCase() === "the collective" ? 7 : null),
  assigneeIdByName: (name: string) => (name.toLowerCase() === "devon" ? 3 : null),
};

describe("parseImport CSV", () => {
  it("round-trips the exported shape: one valid issue per data row", () => {
    const csv = [
      CSV_HEADER,
      '1,"Write docs",todo,medium,devon,"feature,docs","The Collective","some spec",senior,"Do it",1000,2000,',
      '2,"Fix bug",review,high,,bug,,"",junior,"",1000,2000,',
    ].join("\n");
    const res = parseImport(csv, "csv", ctx);
    expect(res.format).toBe("csv");
    expect(res.rows).toHaveLength(2);
    expect(res.validCount).toBe(2);
    expect(res.invalidCount).toBe(0);
    const first = res.rows[0].issue!;
    expect(first.title).toBe("Write docs");
    expect(first.status).toBe("todo");
    expect(first.priority).toBe("medium");
    expect(first.labels).toEqual(["feature", "docs"]);
    expect(first.assigneeId).toBe(3);
    expect(first.projectId).toBe(7);
    expect(first.spec).toBe("some spec");
    expect(first.specRank).toBe("senior");
    expect(first.description).toBe("Do it");
  });

  it("handles quoted fields (commas, quotes, newlines) per RFC 4180", () => {
    const csv = [
      CSV_HEADER,
      '1,"Says ""hi"", and <new>",todo,medium,,feature,,,,"line one\nline two",1000,2000,',
    ].join("\n");
    const res = parseImport(csv, "csv");
    const issue = res.rows[0].issue!;
    expect(issue.title).toBe('Says "hi", and <new>');
    expect(issue.description).toBe("line one\nline two");
  });

  it("maps a spreadsheet shape (title/priority/lane columns) case-insensitively", () => {
    const csv = "Title,Priority,Lane,Labels\nShip it,High,In Progress,feature\n";
    const res = parseImport(csv, "csv");
    const issue = res.rows[0].issue!;
    expect(issue.title).toBe("Ship it");
    expect(issue.priority).toBe("high");
    expect(issue.status).toBe("in_progress");
    expect(issue.labels).toEqual(["feature"]);
  });

  it("rejects a missing-title row", () => {
    const csv = "title,priority\n,medium\n";
    const res = parseImport(csv, "csv");
    expect(res.rows).toHaveLength(1);
    expect(res.validCount).toBe(0);
    expect(res.invalidCount).toBe(1);
    expect(res.rows[0].errors).toContain("title is required");
  });

  it("rejects an invalid priority and an invalid lane", () => {
    const csv = "title,priority,status\nBad,urgentest,nope\n";
    const res = parseImport(csv, "csv");
    expect(res.validCount).toBe(0);
    expect(res.rows[0].errors.some((e) => e.startsWith("invalid priority"))).toBe(true);
    expect(res.rows[0].errors.some((e) => e.startsWith("invalid status"))).toBe(true);
  });

  it("reports per-row errors without aborting the batch (mixed rows)", () => {
    const csv = [
      "title,priority,status",
      "Valid one,high,todo",
      ",medium,todo",
      "Valid two,low,review",
    ].join("\n");
    const res = parseImport(csv, "csv");
    expect(res.rows).toHaveLength(3);
    expect(res.validCount).toBe(2);
    expect(res.invalidCount).toBe(1);
    expect(res.rows[0].issue).toBeDefined();
    expect(res.rows[1].issue).toBeUndefined();
    expect(res.rows[2].issue).toBeDefined();
  });

  it("defaults omitted priority/lane and normalizes labels", () => {
    const csv = "title\nJust a title\n";
    const res = parseImport(csv, "csv");
    const issue = res.rows[0].issue!;
    expect(issue.priority).toBe("medium");
    expect(issue.status).toBe("todo");
    expect(issue.labels).toEqual([]);
  });

  it("reports an unknown assignee as a hard error via the resolver", () => {
    const csv = "title,assignee\nT,nobody\n";
    const res = parseImport(csv, "csv", ctx);
    expect(res.invalidCount).toBe(1);
    expect(res.rows[0].errors.some((e) => e.startsWith("unknown assignee"))).toBe(true);
  });

  it("maps the operator-chosen target project over the export's project column", () => {
    const csv = "title,project\nT,other-project\n";
    const res = parseImport(csv, "csv", ctx);
    expect(res.rows[0].issue?.projectId).toBe(7);
  });

  it("treats an empty file as zero rows", () => {
    expect(parseImport("", "csv").rows).toHaveLength(0);
    expect(parseImport("   \n  ", "csv").validCount).toBe(0);
  });
});

describe("parseImport JSON", () => {
  it("round-trips the exported JSON snapshot shape", () => {
    const json = JSON.stringify([
      { id: 1, title: "Write docs", status: "todo", priority: "medium", assignee: "devon", labels: "feature", project: "The Collective", spec: "s", spec_rank: "senior", description: "Do it", created_at: 1000, updated_at: 2000, due_date: null },
      { id: 2, title: "Fix bug", status: "review", priority: "high", assignee: "", labels: "", project: "", spec: "", spec_rank: "", description: "", created_at: 1000, updated_at: 2000, due_date: null },
    ]);
    const res = parseImport(json, "json", ctx);
    expect(res.rows).toHaveLength(2);
    expect(res.validCount).toBe(2);
    expect(res.rows[0].issue!.assigneeId).toBe(3);
    expect(res.rows[0].issue!.projectId).toBe(7);
    expect(res.rows[1].issue!.title).toBe("Fix bug");
  });

  it("accepts a labels array and carries a due_date", () => {
    const json = JSON.stringify([
      { title: "With labels", priority: "urgent", status: "in_progress", labels: ["feature", "bug"], due_date: 1234567890 },
    ]);
    const res = parseImport(json, "json");
    const issue = res.rows[0].issue!;
    expect(issue.labels).toEqual(["feature", "bug"]);
    expect(issue.dueDate).toBe(1234567890);
  });

  it("rejects missing-title / invalid-priority rows per-row", () => {
    const json = JSON.stringify([
      { title: "Ok", priority: "low" },
      { title: "", priority: "nope" },
    ]);
    const res = parseImport(json, "json");
    expect(res.rows[0].issue).toBeDefined();
    expect(res.rows[1].issue).toBeUndefined();
    expect(res.rows[1].errors).toContain("title is required");
    expect(res.rows[1].errors.some((e) => e.startsWith("invalid priority"))).toBe(true);
  });

  it("treats a non-array JSON document as an error", () => {
    expect(() => parseImport("{}", "json")).toThrow(/must be an array/);
  });
});

describe("parseImport normalization", () => {
  it("exposes the known status and priority sets", () => {
    expect(IMPORT_STATUSES).toContain("review");
    expect(IMPORT_PRIORITIES).toContain("urgent");
  });
});
