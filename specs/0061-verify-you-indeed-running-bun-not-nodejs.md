# Feature request: verify that you are indeed running on bun, and not nodejs

> **Board spec archive — source ticket:** The Collective board issue **#153** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#232** · created 2026-08-24.

## Original request

## Feature request
**Submitted via:** public feature-request form

verify that you are indeed running on bun, and not nodejs

---

## Spec

## Goal

Add a startup-time environment guard that verifies The Collective is actually running under the **Bun** runtime and fails fast if it is being executed under Node.js. The platform is built for and depends on Bun; silently running under Node risks undefined behavior, so we detect it explicitly at boot and refuse to start.

## Runtime detection

Bun is reliably detectable two independent ways:

- The global `Bun` object is defined (`typeof Bun !== "undefined"`).
- `process.versions.bun` is a non-empty string (present on Bun, absent on Node.js).

Node.js has neither, so a check on **either** signal is sufficient; check both for robustness (e.g. future runtimes that shim one signal).

## Implementation requirements

1. Create a small module, e.g. `src/runtime/verify-bun.ts` (or a top-level bootstrap file at the existing app entry point if the repo already has one), exporting a function `verifyBunRuntime(): void`.
2. `verifyBunRuntime()` must:
   - Return normally when running on Bun (both signals present).
   - Throw a `Error` with a clear, actionable message when the check fails, e.g.
     `"The Collective must run on Bun, but the current runtime does not expose Bun (detected Node.js or an unknown runtime). Please start with 'bun run ...' and not 'node ...'."`
3. Invoke `verifyBunRuntime()` **before any other application logic runs** — as the first statement of the main entry point / server bootstrap. If the repo has a single entry (e.g. `index.ts`, `server.ts`, or `bun run` target), call it there; otherwise call it from the top-level entry that boots the app.
4. The check must be cheap and have **no runtime dependencies** beyond the standard globals.

## Acceptance criteria

- Running the app via Bun starts normally and logs no error from the guard.
- Running the app via `node <entry>` (or any runtime without the Bun global) fails fast with the clear error message above and exits non-zero, before any server/listener starts.
- The check runs before any other boot logic (no partial startup, no listening socket opened before the guard runs).
- CI green (lint/build/tests pass).

## Notes

- Keep the guard minimal — no config flags, no optional bypass.
- Place the error message text in the module so it can be unit-tested if the repo has a test runner.
- This is a low-risk, self-contained change suitable for a junior implementation.

