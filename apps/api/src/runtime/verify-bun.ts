/**
 * Startup-time runtime guard for The Collective.
 *
 * The platform is built for and depends on the **Bun** runtime. Bun reliably
 * exposes a global `Bun` object and reports a `process.versions.bun` version
 * string — Node.js has neither. We verify both signals at boot and fail fast
 * if we are running under Node.js or any other runtime, so we never boot into
 * undefined behavior.
 */

export const VERIFY_BUN_ERROR =
  "The Collective must run on Bun, but the current runtime does not expose Bun (detected Node.js or an unknown runtime). Please start with 'bun run ...' and not 'node ...'.";

/**
 * Pure predicate: true only when both Bun signals are present.
 *
 * @param bunGlobal the runtime's `globalThis.Bun` value (undefined on Node.js)
 * @param versions the runtime's `process.versions` object
 */
export function isBunRuntime(bunGlobal: unknown, versions: unknown): boolean {
  const hasBunGlobal = typeof bunGlobal !== "undefined";
  const bunVersion = (versions as { bun?: unknown } | undefined)?.bun;
  const hasBunVersion =
    typeof bunVersion === "string" && (bunVersion as string).length > 0;
  return hasBunGlobal && hasBunVersion;
}

/**
 * Returns normally when running on Bun (both signals present). Throws a clear,
 * actionable error when the current runtime is not Bun.
 *
 * Cheap and dependency-free: it reads only the standard `globalThis` and
 * `process` globals.
 */
export function verifyBunRuntime(): void {
  if (!isBunRuntime(globalThis.Bun, process.versions)) {
    throw new Error(VERIFY_BUN_ERROR);
  }
}
