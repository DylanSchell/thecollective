// Runtime-guard for the plain-JS .mjs entrypoints (deploy-runner, dispatcher):
// `node --check` catches syntax errors, but NOT the other failure class — an
// identifier used in the module but never imported. The deploy-runner fs-import
// bug is the case in point: the convergence functions (existsSync/readFileSync/
// writeFileSync/mkdirSync) were added to the module while their `node:fs`
// import was lost in an aborted edit; node --check passed, typecheck/vitest
// never load .mjs, and every convergence tick threw `existsSync is not defined`
// at runtime.
//
// Scope-lite: for each .mjs file, collect the identifiers imported from
// `node:` builtins and the identifiers used as call expressions; report
// node-builtin identifiers that are used but never imported.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const roots = process.argv.slice(2);
const files = [];
for (const root of roots) {
  const walk = (dir) => {
    for (const entry of readdirSync(dir)) {
      const p = join(dir, entry);
      let st;
      try { st = statSync(p); } catch { continue; }
      if (st.isDirectory()) {
        if (entry === "node_modules" || entry.startsWith(".")) continue;
        walk(p);
      } else if (p.endsWith(".mjs")) {
        files.push(p);
      }
    }
  };
  walk(root);
}

// The node-builtin function identifiers a .mjs entrypoint might use. Deliberately
// narrow: a false positive fails CI, a miss only shrinks coverage.
const KNOWN = new Set([
  "readFileSync", "writeFileSync", "existsSync", "mkdirSync", "rmSync",
  "readdirSync", "statSync", "realpathSync", "readFile", "writeFile",
  "join", "resolve", "dirname", "basename", "extname", "normalize", "relative",
  "execFile", "execFileSync", "spawn", "spawnSync", "exec", "execSync",
  "cwd", "homedir", "platform", "tmpdir",
]);

let bad = false;
for (const f of files) {
  const src = readFileSync(f, "utf8");
  const imported = new Set();
  for (const m of src.matchAll(/import\s*\{([^}]+)\}\s*from\s*["']node:/g)) {
    for (const name of m[1].split(",")) imported.add(name.trim().replace(/\s+as\s+\w+$/, ""));
  }
  for (const m of src.matchAll(/import\s+([A-Za-z_$][\w$]*)\s+from\s*["']node:/g)) {
    imported.add(m[1]);
  }
  // Call-expression identifiers (skip member access: fs.readFileSync( is fine
  // as long as `fs` itself is imported — but for node: builtins we expect the
  // named-import form, so count plain calls only).
  const used = new Set();
  for (const m of src.matchAll(/[^.\w$]([A-Za-z_$][\w$]*)\s*\(/g)) used.add(m[1]);
  // Locally-bound identifiers (Promise resolvers, function/arrow params,
  // declared consts) are not node builtins even when name-identical.
  const local = new Set();
  for (const m of src.matchAll(/new\s+Promise\s*\(\s*\(\s*([^,)]+)/g)) local.add(m[1].trim());
  for (const m of src.matchAll(/(?:^|[;{}])\s*(?:const|let|var|function)\s+([A-Za-z_$][\w$]*)/g)) local.add(m[1]);
  for (const m of src.matchAll(/(?:^|\s)\(([A-Za-z_$][\w$]*)\s*,?\s*[A-Za-z_$][\w$]*\s*\)\s*=>/g)) { local.add(m[1]); }
  for (const m of src.matchAll(/\bcatch\s*\(\s*([A-Za-z_$][\w$]*)/g)) local.add(m[1]);
  const missing = [...used].filter((u) => KNOWN.has(u) && !imported.has(u) && !local.has(u)).sort();
  if (missing.length) {
    console.error(`${f}: USED but never imported from node: — ${missing.join(", ")}`);
    bad = true;
  }
}
if (bad) process.exit(1);
console.log(`builtins-ok: ${files.length} .mjs files, all node: imports satisfied`);
