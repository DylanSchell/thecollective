import { describe, it, expect } from "bun:test";
import {
  parseEnvExample,
  parseEnvExampleJson,
  scanEnvRefs,
  classifyEnv,
  sortExpected,
  loadEnvConfig,
  type RepoReader,
  type ExpectedEnvVar,
} from "./index.js";

describe("parseEnvExample (.env.example)", () => {
  it("parses a simple KEY=VALUE file", () => {
    const entries = parseEnvExample("PORT=8088\nHOST=0.0.0.0\n");
    expect(entries).toEqual([
      { key: "PORT", required: false, description: "", default: "8088" },
      { key: "HOST", required: false, description: "", default: "0.0.0.0" },
    ]);
  });

  it("handles empty/blank input", () => {
    expect(parseEnvExample("")).toEqual([]);
    expect(parseEnvExample("   \n\n# just a comment\n")).toEqual([]);
  });

  it("handles comments, blank lines, and inline comments", () => {
    const entries = parseEnvExample("# a header\n\nPORT=8088 # the port\nHOST=0.0.0.0\n");
    expect(entries).toEqual([
      { key: "PORT", required: false, description: "the port", default: "8088" },
      { key: "HOST", required: false, description: "", default: "0.0.0.0" },
    ]);
  });

  it("handles the # required marker", () => {
    const entries = parseEnvExample("LLM_BASE_URL=http://x # required\nPORT=8088\n");
    expect(entries[0].required).toBe(true);
    expect(entries[1].required).toBe(false);
  });

  it("handles a full-line # required marker", () => {
    const entries = parseEnvExample("# required\nAPI_KEY=sk-123\nPORT=8088\n");
    expect(entries[0].required).toBe(true);
    expect(entries[1].required).toBe(false);
  });

  it("handles # description: trailing comment", () => {
    const entries = parseEnvExample('PORT=8088 # description: HTTP listen port\n');
    expect(entries[0].description).toBe("HTTP listen port");
  });

  it("uses a preceding comment block as the description", () => {
    const entries = parseEnvExample("# The bind address.\n# Usually 0.0.0.0\nHOST=0.0.0.0\n");
    expect(entries[0].description).toBe("The bind address. Usually 0.0.0.0");
  });

  it("handles quoted values", () => {
    const entries = parseEnvExample('GREETING="hello world"\nSINGLE=\'hi there\'\n');
    expect(entries[0].default).toBe("hello world");
    expect(entries[1].default).toBe("hi there");
  });

  it("skips malformed lines and dedupes keys keeping the first", () => {
    const entries = parseEnvExample("NOVALUE\n=noval\nPORT=8088\nPORT=9999\n");
    expect(entries).toEqual([{ key: "PORT", required: false, description: "", default: "8088" }]);
  });
});

describe("parseEnvExampleJson (env.example.json)", () => {
  it("parses a valid declaration", () => {
    const entries = parseEnvExampleJson(JSON.stringify({
      PORT: { required: true, description: "HTTP listen port", default: "8088" },
      HOST: { required: false, description: "Bind address", default: "0.0.0.0" },
      CACHE_DIR: { required: false },
    }));
    expect(entries).toEqual([
      { key: "PORT", required: true, description: "HTTP listen port", default: "8088" },
      { key: "HOST", required: false, description: "Bind address", default: "0.0.0.0" },
      { key: "CACHE_DIR", required: false, description: "", default: "" },
    ]);
  });

  it("tolerates string values and missing optional fields", () => {
    const entries = parseEnvExampleJson(JSON.stringify({ PORT: "8088", FLAG: { required: true } }));
    expect(entries).toEqual([
      { key: "PORT", required: false, description: "", default: "8088" },
      { key: "FLAG", required: true, description: "", default: "" },
    ]);
  });

  it("rejects invalid JSON and non-object docs gracefully", () => {
    expect(parseEnvExampleJson("not json")).toEqual([]);
    expect(parseEnvExampleJson("[]")).toEqual([]);
    expect(parseEnvExampleJson('"str"')).toEqual([]);
    expect(parseEnvExampleJson("null")).toEqual([]);
  });
});

describe("scanEnvRefs", () => {
  it("finds process.env, Bun.env, and Deno.env.get references", () => {
    const keys = scanEnvRefs([
      'const a = process.env.PORT;',
      'const b = Bun.env.HOST;',
      'const c = Deno.env.get("API_KEY");',
      'const d = Deno.env.get(\'TOKEN\');',
    ]);
    expect(keys).toEqual(["PORT", "HOST", "API_KEY", "TOKEN"]);
  });

  it("dedupes and keeps first-seen order across sources", () => {
    const keys = scanEnvRefs(['process.env.PORT;', 'process.env.HOST;', 'Bun.env.PORT;']);
    expect(keys).toEqual(["PORT", "HOST"]);
  });

  it("no false positives", () => {
    expect(scanEnvRefs(["const x = foo.env.BAR; process.envX.Y;"])).toEqual([]);
  });
});

describe("classifyEnv", () => {
  it("flags required+unset as missing", () => {
    const expected: ExpectedEnvVar[] = [
      { key: "PORT", required: true, description: "", default: "", source: "env.example" },
      { key: "HOST", required: false, description: "", default: "", source: "env.example" },
      { key: "API_KEY", required: true, description: "", default: "", source: "env.example" },
    ];
    const classified = classifyEnv(expected, { PORT: "8088" });
    expect(classified).toEqual([
      { ...expected[0], configured: true, missing: false },
      { ...expected[1], configured: false, missing: false },
      { ...expected[2], configured: false, missing: true },
    ]);
  });
});

describe("sortExpected", () => {
  it("orders required-first then by key", () => {
    const list: ExpectedEnvVar[] = [
      { key: "ZED", required: false, description: "", default: "", source: "scan" },
      { key: "API_KEY", required: true, description: "", default: "", source: "scan" },
      { key: "PORT", required: true, description: "", default: "", source: "scan" },
    ];
    expect(sortExpected(list).map((e) => e.key)).toEqual(["API_KEY", "PORT", "ZED"]);
  });
});

describe("loadEnvConfig", () => {
  function reader(files: Record<string, string>): RepoReader {
    return {
      readFile: async (p) => (p in files ? files[p] : null),
      listFiles: async () => Object.keys(files),
    };
  }

  it("prefers env.example.json", async () => {
    const r = reader({
      "env.example.json": JSON.stringify({ PORT: { required: true } }),
      ".env.example": "OTHER=1\n",
      "src/index.ts": "process.env.IGNORED",
    });
    const loaded = await loadEnvConfig(r);
    expect(loaded.source).toBe("env.example.json");
    expect(loaded.entries.map((e) => e.key)).toEqual(["PORT"]);
  });

  it("falls back to .env.example", async () => {
    const r = reader({ ".env.example": "PORT=8088\n" });
    const loaded = await loadEnvConfig(r);
    expect(loaded.source).toBe("env.example");
    expect(loaded.entries.map((e) => e.key)).toEqual(["PORT"]);
  });

  it("falls back to .env.sample", async () => {
    const r = reader({ ".env.sample": "HOST=0.0.0.0\n" });
    const loaded = await loadEnvConfig(r);
    expect(loaded.source).toBe("env.example");
    expect(loaded.entries.map((e) => e.key)).toEqual(["HOST"]);
  });

  it("falls back to source scan when no example file declares vars", async () => {
    const r = reader({
      "src/index.ts": "const p = process.env.PORT;",
      "lib/util.js": "Bun.env.HOST;",
    });
    const loaded = await loadEnvConfig(r);
    expect(loaded.source).toBe("scan");
    expect(loaded.entries.map((e) => e.key)).toEqual(["PORT", "HOST"]);
    expect(loaded.scanned).toBe(true);
  });

  it("returns empty when nothing is found", async () => {
    const r = reader({ "README.md": "no env refs here" });
    const loaded = await loadEnvConfig(r);
    expect(loaded.entries).toEqual([]);
    expect(loaded.source).toBeNull();
  });
});
