import { describe, expect, it } from "bun:test";
import { detectFormat, parseImportFile } from "./import.js";

describe("detectFormat", () => {
  it("detects format from the file extension", () => {
    expect(detectFormat("board.json", "[]")).toBe("json");
    expect(detectFormat("board.csv", "a,b\n1,2")).toBe("csv");
  });

  it("falls back to content sniffing for an unknown extension", () => {
    expect(detectFormat("board.txt", "[{ \"title\": \"x\" }]")).toBe("json");
    expect(detectFormat("board.txt", "title,priority\nx,high")).toBe("csv");
  });
});

describe("parseImportFile", () => {
  it("parses a CSV export-shaped file into a preview", () => {
    const csv = "title,priority,status\nWrite docs,medium,todo\n";
    const { format, result } = parseImportFile(csv, "board.csv");
    expect(format).toBe("csv");
    expect(result.validCount).toBe(1);
    expect(result.invalidCount).toBe(0);
    expect(result.rows[0].issue?.title).toBe("Write docs");
  });

  it("parses a JSON snapshot and reports per-row errors", () => {
    const json = JSON.stringify([{ title: "Ok", priority: "low" }, { title: "", priority: "nope" }]);
    const { format, result } = parseImportFile(json, "board.json");
    expect(format).toBe("json");
    expect(result.validCount).toBe(1);
    expect(result.invalidCount).toBe(1);
    expect(result.rows[1].errors.length).toBeGreaterThan(0);
  });
});
