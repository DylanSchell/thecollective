/**
 * env-expect.ts — derive the EXPECTED/REQUIRED/OPTIONAL environment variables of a
 * deployable application from its own repository, and combine them with the
 * operator's currently-configured values (the persisted projects.env_vars map).
 *
 * Issue #327: the deploy-config screen for an app like Booker was empty — the
 * operator had no idea which env vars the app needs. This module is the pure,
 * dependency-free core (no I/O) that turns repo text / source into a typed,
 * ordered, classified list. All file access is injected via a RepoReader so the
 * logic is fully unit-testable without a git host.
 */

/** Where the expected list was derived from. */
export type EnvSource = "env.example.json" | "env.example" | "scan";

/** A single expected/declared environment variable. */
export interface ExpectedEnvVar {
  key: string;
  required: boolean;
  description: string;
  default: string;
  source: EnvSource;
}

/** An expected var combined with the operator's configured state. */
export interface ClassifiedEnvVar extends ExpectedEnvVar {
  /** Whether the operator has set this var in the persisted env_vars map. */
  configured: boolean;
  /** Required AND unset → the operator should fill it in. */
  missing: boolean;
}

/** Raw entry parsed out of a declaration file (before source/classification). */
interface ParsedEntry {
  key: string;
  required: boolean;
  description: string;
  default: string;
}

/** Index of the first `#` that starts a trailing comment (preceded by space/start). */
function commentIndex(s: string): number {
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "#" && (i === 0 || /\s/.test(s[i - 1]))) return i;
  }
  return -1;
}

function stripQuotes(v: string): string {
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
    return v.slice(1, -1);
  }
  return v;
}

/**
 * Parse a `.env.example` / `.env.sample` file into typed entries.
 *
 * Handles: comments, blank lines, inline comments, `KEY=VALUE` with optional
 * quotes, `# required` (inline or full-line) markers, and a `# description: ...`
 * trailing comment or a preceding `#` comment block as the description. Malformed
 * lines are skipped. Ordering is as-authored; duplicate keys keep the first.
 */
export function parseEnvExample(content: string): ParsedEntry[] {
  const lines = content.split(/\r?\n/);
  const out: ParsedEntry[] = [];
  const seen = new Set<string>();
  let pendingDescription = "";
  let pendingRequired = false;

  for (const raw of lines) {
    const trimmed = raw.trim();
    if (trimmed === "") continue;

    // Full-line comment: a bare `# required` marks the next variable required;
    // anything else accumulates as a pending description for the next KEY line.
    if (trimmed.startsWith("#")) {
      const comment = trimmed.replace(/^#+\s?/, "").trim();
      if (/^required\b/i.test(comment)) {
        pendingRequired = true;
        continue;
      }
      if (comment) pendingDescription = pendingDescription ? `${pendingDescription} ${comment}` : comment;
      continue;
    }

    // KEY=VALUE line, possibly with an inline comment carrying required/description.
    let code = trimmed;
    let required = pendingRequired;
    let descOverride: string | undefined;
    let trailingComment = "";
    const hi = commentIndex(code);
    if (hi >= 0) {
      const comment = code.slice(hi + 1).trim();
      code = code.slice(0, hi).trim();
      if (/required/i.test(comment)) required = true;
      const dm = comment.match(/description\s*[:=]\s*(.+)/i);
      if (dm) {
        descOverride = dm[1].trim();
      } else {
        // A generic trailing comment (e.g. "# the port") doubles as the description.
        trailingComment = comment.replace(/^required\b/i, "").trim();
      }
    }

    const eq = code.indexOf("=");
    if (eq <= 0) continue; // no key, or no '=' → malformed
    const key = code.slice(0, eq).trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const value = stripQuotes(code.slice(eq + 1).trim());
    const description = descOverride ?? (trailingComment || pendingDescription);
    out.push({ key, required, description, default: value });
    pendingDescription = "";
    pendingRequired = false;
  }

  return out;
}

/**
 * Parse the explicit `env.example.json` declaration form into typed entries.
 * Validates the shape and tolerates missing optional fields; invalid JSON
 * (or a non-object document) yields an empty list.
 */
export function parseEnvExampleJson(content: string): ParsedEntry[] {
  let data: unknown;
  try {
    data = JSON.parse(content);
  } catch {
    return [];
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return [];
  const out: ParsedEntry[] = [];
  for (const [key, val] of Object.entries(data as Record<string, unknown>)) {
    if (!key) continue;
    if (typeof val === "string") {
      out.push({ key, required: false, description: "", default: val });
    } else if (val && typeof val === "object" && !Array.isArray(val)) {
      const o = val as Record<string, unknown>;
      out.push({
        key,
        required: o.required === true,
        description: typeof o.description === "string" ? o.description : "",
        default: typeof o.default === "string" ? o.default : "",
      });
    }
  }
  return out;
}

/**
 * Scan source text for environment-variable references and return the ordered
 * set of keys found, via `process.env.KEY`, `Bun.env.KEY`, and
 * `Deno.env.get("KEY")`. Deterministic (first-seen order, deduped).
 */
export function scanEnvRefs(sources: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const reDot = /(?:process\.env|Bun\.env)\.([A-Za-z_][A-Za-z0-9_]*)/g;
  const reDeno = /Deno\.env\.get\(\s*["']([A-Za-z_][A-Za-z0-9_]*)["']\s*\)/g;
  for (const src of sources) {
    for (const m of src.matchAll(reDot)) add(m[1]);
    for (const m of src.matchAll(reDeno)) add(m[1]);
  }
  function add(k: string) {
    if (!seen.has(k)) { seen.add(k); out.push(k); }
  }
  return out;
}

/**
 * Combine a parsed expected list with the configured map, classifying each var
 * as configured and/or missing (required + unset). Deterministic.
 */
export function classifyEnv(expected: ExpectedEnvVar[], configured: Record<string, string>): ClassifiedEnvVar[] {
  return expected.map((e) => {
    const has = Object.prototype.hasOwnProperty.call(configured, e.key);
    const isConfigured = has && configured[e.key] !== null && configured[e.key] !== undefined && configured[e.key] !== "";
    return { ...e, configured: isConfigured, missing: e.required && !isConfigured };
  });
}

/** Sort expected vars required-first, then by key (the API/UI ordering). */
export function sortExpected<T extends { required: boolean; key: string }>(list: T[]): T[] {
  return [...list].sort((a, b) =>
    a.required === b.required ? a.key.localeCompare(b.key) : a.required ? -1 : 1,
  );
}

/** File extensions we scan for env references in the source-scan fallback. */
const SOURCE_EXTS = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".py", ".go", ".rs", ".rb", ".java", ".php", ".sh", ".mts", ".cts"];

function isSourceFile(p: string): boolean {
  if (p.includes("node_modules/") || p.includes("/.git/")) return false;
  return SOURCE_EXTS.some((ext) => p.endsWith(ext));
}

/** Cap on how many source files we actually read during the scan fallback. */
const MAX_SCAN_FILES = 40;

/** Injected I/O so the derivation logic is pure and unit-testable. */
export interface RepoReader {
  /** Read a file's text content from the app repo root; null when absent. */
  readFile(path: string): Promise<string | null>;
  /** List tracked file paths on the default branch (recursive). */
  listFiles(): Promise<string[]>;
}

/** Result of loading the expected env list from a repo. */
export interface LoadedEnv {
  entries: ExpectedEnvVar[];
  source: EnvSource | null;
  /** Whether a scan fallback actually ran (so the API can render the right empty state). */
  scanned: boolean;
}

/**
 * Load the expected env list from a repo using the injected reader.
 * Precedence (first match wins): env.example.json → .env.example → .env.sample
 * → source scan. Degrades gracefully (empty result) when nothing is declared.
 */
export async function loadEnvConfig(reader: RepoReader): Promise<LoadedEnv> {
  // 1. env.example.json
  const json = await reader.readFile("env.example.json");
  if (json != null) {
    const parsed = parseEnvExampleJson(json);
    if (parsed.length) {
      return { entries: parsed.map((e) => ({ ...e, source: "env.example.json" as const })), source: "env.example.json", scanned: false };
    }
  }

  // 2. .env.example / .env.sample
  for (const name of [".env.example", ".env.sample"]) {
    const text = await reader.readFile(name);
    if (text != null) {
      const parsed = parseEnvExample(text);
      if (parsed.length) {
        return { entries: parsed.map((e) => ({ ...e, source: "env.example" as const })), source: "env.example", scanned: false };
      }
    }
  }

  // 3. source scan fallback
  let files: string[] = [];
  try {
    files = await reader.listFiles();
  } catch {
    files = [];
  }
  const sourceFiles = files.filter(isSourceFile);
  const texts: string[] = [];
  for (const f of sourceFiles.slice(0, MAX_SCAN_FILES)) {
    const t = await reader.readFile(f);
    if (t != null) texts.push(t);
  }
  const keys = scanEnvRefs(texts);
  if (keys.length) {
    return {
      entries: keys.map((key) => ({ key, required: false, description: "", default: "", source: "scan" as const })),
      source: "scan",
      scanned: true,
    };
  }

  // 4. nothing found
  return { entries: [], source: null, scanned: files.length > 0 };
}
