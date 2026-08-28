import { ContinuousAgentScheduler, OpenAICompatibleProvider, StubProvider } from "@collective/agentkit";
import { runOneShot } from "./one-shot.js";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

// bun runs package scripts from the package dir, but `agent:pi` is a workspace
// ROOT script — spawn from the repo root so the recursive exec resolves it.
const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

/**
 * The Collective continuous agent runtime.
 *
 * Default: run all role agents on a schedule so the Collective works the
 * backlog autonomously. Set RUN_ONCE=1 for a single tick (useful in CI), or
 * IDENTITIES to override which agents run.
 *
 * Env:
 *   DSH_API         API base URL            (default http://localhost:3000)
 *   IDENTITIES      comma-separated emails  (default all seeded agents)
 *   TICK_MS         scheduler tick interval (default 60000)
 *   COOLDOWN_MS     per-agent cooldown      (default 120000)
 *   RUN_ONCE        "1" -> run a single tick then exit
 *   LLM             "openai" | "auto" (default auto)
 *   STUB_LLM        "1" -> deterministic stub provider
 *   LLM_BASE_URL    OpenAI-compatible endpoint (e.g. http://localhost:8080/v1 for llama-swap)
 *   LLM_MODEL       model id to use (default gpt-4o-mini)
 *   LLM_API_KEY     optional key for the endpoint
 */
const DSH_API = process.env.DSH_API ?? "http://localhost:3000";
const TICK_MS = Number(process.env.TICK_MS ?? 60_000);
const COOLDOWN_MS = Number(process.env.COOLDOWN_MS ?? 120_000);
const RUN_ONCE = process.env.RUN_ONCE === "1";

function chooseProvider() {
  const which = (process.env.LLM ?? "auto").toLowerCase();
  if (which === "openai") return new OpenAICompatibleProvider();
  // A custom base URL (e.g. local llama-swap/Ollama/vLLM) is a real endpoint even
  // without a key; otherwise require a key or fall back to the stub.
  const hasEndpoint = !!(process.env.LLM_BASE_URL || process.env.DSH_LLM_BASE_URL);
  const hasKey = !!(process.env.OPENAI_API_KEY || process.env.DSH_LLM_KEY || process.env.LLM_API_KEY);
  return process.env.STUB_LLM === "1" || (!hasEndpoint && !hasKey)
    ? new StubProvider()
    : new OpenAICompatibleProvider();
}

// Default identities: the seeded agent accounts (coordination + review roles run
// on the scheduler; execution roles — devon/rex/juniorbot/pebble — run via the
// dispatcher).
const DEFAULT_IDENTITIES = [
  "managerbot@thecollective.com",
  "archi@thecollective.com",
  "vitruvius@thecollective.com",
];

function parseIdentities(): string[] {
  if (process.env.IDENTITIES) {
    return process.env.IDENTITIES.split(",").map((s) => s.trim()).filter(Boolean);
  }
  return DEFAULT_IDENTITIES;
}

const identities = parseIdentities();
const llm = chooseProvider();

// Standard-agent execution: delegate each scheduled cycle to the pi bridge
// (integrations/pi, `bun run agent:pi`) instead of the legacy in-process agentkit
// tool-loop, so every LLM session is a real pi session that exports an HTML
// trace to the host (~/.collective/traces) — the same runtime + traces as the
// dispatcher's execution workers. The bridge connects/ends its own session;
// the scheduler only decides WHEN (peek fingerprint / cooldown).
const PI_EXECUTOR = process.env.PI_EXECUTOR !== "0";
const executor = PI_EXECUTOR
  ? async (identity: string): Promise<void> => {
      const child = spawn("bun", ["run", "agent:pi"], {
        cwd: process.env.PI_BRIDGE_CWD ?? REPO_ROOT,
        stdio: "inherit",
        env: { ...process.env, IDENTITY: identity },
      });
      const code = await new Promise<number>((resolve) => {
        child.on("close", resolve);
        child.on("error", (e) => {
          console.error("[agents] pi spawn failed:", e.message);
          resolve(1);
        });
      });
      if (code !== 0) throw new Error("pi agent run exited with code " + code);
    }
  : undefined;

console.log("[agents] continuous runtime | api=" + DSH_API + " tick=" + TICK_MS + "ms cooldown=" + COOLDOWN_MS + "ms runOnce=" + RUN_ONCE);
console.log("[agents] identities: " + identities.join(", "));
console.log("[agents] llm: " + (llm.stub ? "stub" : "openai-compatible"));
console.log("[agents] executor: " + (PI_EXECUTOR ? "pi (standard agent, traces on)" : "agentkit tool-loop (legacy)"));

if (process.argv.includes("--once") || process.env.AGENT_MODE === "once") {
  const out = await runOneShot();
  console.log("[one-shot] output: " + out);
  process.exit(0);
}

const scheduler = new ContinuousAgentScheduler({
  apiBase: DSH_API,
  llm,
  identities,
  tickMs: TICK_MS,
  cooldownMs: COOLDOWN_MS,
  executor,
  onTick: (report) => {
    for (const run of report.runs) {
      if (run.acted) {
        console.log("[tick " + report.tick + "] " + run.identity + " acted: " + (run.output ?? "").slice(0, 120));
      } else if (run.skipped === "error") {
        console.error("[tick " + report.tick + "] " + run.identity + " error: " + run.error);
      } else {
        console.log("[tick " + report.tick + "] " + run.identity + " skipped: " + run.skipped);
      }
    }
  },
});

const shutdown = () => {
  console.log("[agents] shutting down...");
  scheduler.stop();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

if (RUN_ONCE) {
  const report = await scheduler.tick();
  console.log("[agents] run-once complete, tick=" + report.tick);
} else {
  // Issue #167: subscribe to the API's board-change stream so new work (feature
  // requests, seeded ideas, ticket state changes) wakes the loop immediately
  // instead of waiting for the next timer tick. The timer stays as a backstop.
  scheduler.watchBoard().catch((e) => console.error("[agents] board watcher stopped:", e));
  await scheduler.runForever();
}
