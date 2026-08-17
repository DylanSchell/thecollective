import { loadEnvFile } from "node:process";
import { fileURLToPath } from "node:url";

// Load repo-root .env into process.env (does not override already-set shell vars).
// Import this module first (before db.ts) so DSH_DB / GIT_HOST_* are available early.
try {
  loadEnvFile(fileURLToPath(new URL("../../../.env", import.meta.url)));
} catch {
  // no .env file at the repo root — rely on shell environment
}
