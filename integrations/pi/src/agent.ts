import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { connectSession, removeSession, writeSession } from "./session.js";
import { endpointEnvOverrides, type ResolvedConfigLike } from "./endpoint.js";
import { buildLlamaSwapModelsJson, buildSettingsJson, DEFAULT_REQUEST_TIMEOUT_MS, normalizeEndpointUrl, resolveLlamaSwapBaseUrl, REASONING_BUDGET_TOKENS } from "./models-config.js";
import { tracePlan, latestSessionFile, htmlPathFor, type TracePlan } from "./trace.js";
import { developerSpecHandoff } from "@collective/agentkit/prompts";
import {
  matchProject, boardIssues, scopedIssues, workSummary,
  type CollectiveProject, type CollectiveIssue, type BoardResponse,
} from "./workspace-scope.js";
import { reviewDiffText } from "./review-diff.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const EXTENSION = join(HERE, "extension.ts");
const BASE = process.env.DSH_API ?? "http://localhost:3000";
const identity = process.env.IDENTITY ?? process.argv[2] ?? "bob@thecollective.com";
// Working directory for pi's local coding tools. Point this at a project workspace
// (e.g. a clone of an external project repo) so the agent edits THAT repo, not the
// collective's own source tree. Defaults to the current directory.
const workspaceDir = process.env.WORKSPACE_DIR && existsSync(process.env.WORKSPACE_DIR)
  ? process.env.WORKSPACE_DIR
  : process.cwd();

async function authed<T>(token: string, path: string): Promise<T> {
  const res = await fetch(BASE + path, { headers: { Authorization: "Bearer " + token } });
  if (!res.ok) throw new Error("request failed " + res.status + " on " + path);
  return res.json() as Promise<T>;
}

// Fatal-error safety net: ANY uncaught failure between connect and the pi
// spawn (e.g. an API restart mid-run makes the inbox/work fetch throw) must
// end the session before exiting — otherwise a zombie 'active' row locks the
// identity for up to the API's idle expiry. cleanup() is hoisted and guards
// on whether the session was ever established.
let gotSession = false;
process.on("uncaughtException", (err) => {
  console.error("fatal:", err instanceof Error ? err.message : err);
  void (gotSession ? cleanup() : Promise.resolve()).then(() => process.exit(1));
});
process.on("unhandledRejection", (err) => {
  console.error("fatal rejection:", err instanceof Error ? err.message : err);
  void (gotSession ? cleanup() : Promise.resolve()).then(() => process.exit(1));
});

// Graceful shutdown: docker stop/restart sends SIGTERM (then SIGKILL after the
// grace period). Without a handler the process dies immediately and CANNOT end
// its session -> zombie active row. Handle SIGTERM/SIGINT by ending the session
// cleanly (work is persisted on the board; the scheduler re-delivers it to the
// next run). Container restart kills the pi child with the container anyway, so
// there is nothing to save by waiting.
process.on("SIGTERM", () => {
  console.warn("SIGTERM received — ending session cleanly");
  void (gotSession ? cleanup() : Promise.resolve()).then(() => process.exit(0));
});
process.on("SIGINT", () => {
  console.warn("SIGINT received — ending session cleanly");
  void (gotSession ? cleanup() : Promise.resolve()).then(() => process.exit(0));
});

const session = await connectSession(BASE, identity).catch((err) => {
  const msg = err instanceof Error ? err.message : String(err);
  console.error("failed to connect to " + BASE + ": " + msg);
  if (msg.includes("409") || msg.includes("max active agents")) {
    console.error("hint: another agent is already active (the Collective runs one agent at a time). Wait for it to finish, then retry.");
  }
  process.exit(1);
});
gotSession = true;
const inbox = await authed<unknown[]>(session.token, "/api/agent/inbox");
const work = await authed<unknown[]>(session.token, "/api/agent/work");

// Resolve this role's effective runtime config through the shared fallback chain
// (role -> global -> env -> builtin) so a DB override set in the Settings UI wins
// over the host env. Host (non-in-stack) and in-stack runs share this path.
const config = await authed<ResolvedConfigLike>(session.token, "/api/agent/config").catch(() => undefined);
if (config && !config.enabled) {
  console.error("role '" + session.role + "' is disabled in agent config — exiting without invoking pi.");
  process.exit(2);
}

console.log("== Collective pi agent ==");
console.log("identity:", identity, "| role:", session.role);
console.log("inbox:", inbox.length, "messages | pending work:", work.length, "items");

// When running in a project workspace, resolve which Collective project this
// workspace belongs to (via the git remote) and scope the agent to THAT
// project's issues — otherwise the agent drifts onto other projects' work.
const workspaceProject = await (async () => {
  if (workspaceDir === process.cwd()) return null;
  try {
    const { execFileSync } = await import("node:child_process");
    const remote = execFileSync("git", ["remote", "get-url", "origin"], { cwd: workspaceDir }).toString().trim();
    const repo = remote.split("/").pop()?.replace(/\.git$/, "");
    if (!repo) return null;
    const projects = await authed<CollectiveProject[]>(session.token, "/api/projects");
    const match = matchProject(projects, repo);
    if (!match) return null;
    const board = await authed<BoardResponse>(session.token, "/api/board?projectId=" + match.id);
    return { project: match, issues: boardIssues(board), myUserId: session.userId };
  } catch { return null; }
})();

const sessionFile = writeSession(session);

// Role-dependent tool surface:
//  - coordination-only roles (manager, architect, support, release) act purely
//    through the Collective's tools and never edit source / write product code
//  - execution roles (developer, junior, marketing, documentation) also keep pi's
//    local coding tools (read/bash/edit/write) so they can write code/sites/docs in the repo
const COORDINATION_ONLY = new Set(["manager", "architect", "support", "release"]);
// Review runs (REVIEW_PR set): the architect reviews a PR in a worker with the
// repo checked out — it needs LOCAL tools to inspect the actual code, so the
// run acts like an execution worker, NOT coordination-only. The review
// contract in the instruction is the enforcement (only outcome = review_pr).
const reviewPr = process.env.REVIEW_PR ? Number(process.env.REVIEW_PR) : null;
const coordinationOnly = COORDINATION_ONLY.has(session.role) && !reviewPr;
const BRIDGE_GUIDANCE = coordinationOnly
  ? "\n\nIMPORTANT — You are connected to The Collective as a remote coordination agent through its tools interface. " +
    "Operate ONLY through the Collective tools provided to you (list_issues, update_issue_status, post_message, " +
    "list_projects, list_board, list_ideas, etc.). Do not use local coding or bash tools. " +
    "Read your work, act on it, and report back — all through those tools."
  : "\n\nIMPORTANT — You are connected to The Collective as an agent. Use your local coding tools " +
    "(read/bash/edit/write) to do hands-on work in the repository when needed, and use the Collective tools " +
    "(list_issues, update_issue_status, post_message, list_projects, list_board, etc.) to read your assigned " +
    "work, coordinate with the team, and report back on what you did.";

const systemPrompt = (session.systemPrompt ?? "") + BRIDGE_GUIDANCE;

const workspaceHint = reviewPr ? "" : (workspaceDir !== process.cwd()
  ? " Your local coding tools operate on the project workspace at " + workspaceDir +
    ". Use them to do the hands-on work: inspect the repo, implement the issue, commit, push, " +
    "and open a pull request with the open_pr Collective tool when the change is ready for review. " +
    "Prefer real work over status messages."
  : "");
// Scoped work: when we know which project the workspace belongs to, direct the
// agent at THAT project's open issues instead of the global pending feed.
// Prefer issues assigned to this agent; fall back to the project's open issues.
const scopedWork = workspaceProject ? scopedIssues(workspaceProject) : work;
const workSummaryText = workSummary(workspaceProject, work);
// Deterministic orchestration: the API claimed a SPECIFIC issue for this worker
// (ISSUE_ID passed by the dispatcher). Implement exactly that issue — no LLM pick.
const scopedIssueId = process.env.ISSUE_ID ? Number(process.env.ISSUE_ID) : null;
const scopedIssue = scopedIssueId
  ? await authed<{ id: number; title: string; description: string; status: string; priority: string; project: string | null; projectRepo: string | null; projectStatus: string | null; projectDeployable: boolean; prNumber: number | null; ciError: string | null; specBranch: string | null; specFile: string | null; openIssues: { id: number; title: string; status: string; priority: string }[]; latestReview: { state: string; body: string; user: string; submittedAt: string } | null }>(
      session.token, "/api/agent/issue/" + scopedIssueId,
    ).catch(() => null)
  : null;
// Project context rides in the prompt (never a lookup the agent must improvise):
// the repo/status/deployability + a COMPACT open-issue picture (id/title/status
// only). This is exactly what archi went looking for with a bogus get_issue
// (project id as issue id) + a 112KB list_issues dump when writing specs.
const projectContextText = scopedIssue?.projectRepo
  ? "\nProject context: " + JSON.stringify({
      project: scopedIssue.project,
      repo: scopedIssue.projectRepo,
      projectStatus: scopedIssue.projectStatus,
      deployable: scopedIssue.projectDeployable,
    }) +
    (scopedIssue.openIssues?.length
      ? " Open items in this project: " + scopedIssue.openIssues.map((o) => "#" + o.id + " [" + o.status + "] " + o.title).join("; ") + "."
      : " No other open items in this project.") +
    "\n"
  : "";
// Rework run: the claimed issue is in_progress WITH an open PR back-link —
// REQUEST_CHANGES returned it with the PR intact, so this run must push fixes
// to the SAME PR, not open a new one (open_pr refuses duplicates deterministically).
const reworkPr = scopedIssue && !reviewPr ? scopedIssue.prNumber : null;
// The PR's real head branch, resolved by the API from the git host + passed by
// the dispatcher. The rework prompt uses it verbatim so the worker pushes to
// the REAL feature branch — never to refs/pull/<n>/head (a pull-ref push makes
// Forgejo auto-create a phantom PR that never registers a board back-link;
// observed in the #90 rework loop: 18h stuck because the PR head never moved).
const reworkPrBranch = process.env.REWORK_PR_BRANCH || null;
// Rework feedback from the git host (authoritative, unlike the description note
// that only exists when a review landed while the issue sat in the review lane):
// the latest formal review on the open PR — verdict + written feedback — so the
// rework worker knows exactly why REQUEST_CHANGES was issued instead of hunting
// channels or reverse-engineering the fix from the code.
const latestReview = scopedIssue?.latestReview ?? null;
const reworkFeedbackText = latestReview && reworkPr
  ? "Latest formal review on open PR #" + reworkPr + " — " + latestReview.state +
    (latestReview.user ? " by " + latestReview.user : "") +
    (latestReview.submittedAt ? " (" + latestReview.submittedAt.slice(0, 10) + ")" : "") + ":\n" +
    (latestReview.body || "See the PR review comments for the specific lines.")
  : "";
// Role-aware instructions: coordination roles act ONLY through the Collective tools (file/track
// issues, reply in threads, move an issue) — they never edit source. Execution roles keep the
// implement-issue framing (edit files, commit, push, open a PR).
// Scoped execution work (the dispatcher claimed THIS issue): keep the prompt
// focused on the work — the inbox is coordination chatter the worker does not
// need (it can list_messages if it wants context), and a full inbox serialized
// into the instruction is pure context pollution. Unscoped runs (coordination
// agents picking work, fallback path) keep the already-scoped, time-boxed
// inbox, capped to a compact digest (the API truncates bodies to 240 chars).
const INBOX_PROMPT_MAX = 8;
function inboxDigest(raw: unknown[]): string {
  const items = (raw as any[]).slice(0, INBOX_PROMPT_MAX).map((m) => ({
    channel: m.channel,
    author: m.author,
    body: String(m.body ?? ""),
  }));
  const extra = (raw as any[]).length - items.length;
  return JSON.stringify(items) + (extra > 0 ? " (+" + extra + " older within window)" : "");
}
const inboxText = scopedIssue && !coordinationOnly
  ? ""
  : "Inbox: " + inboxDigest(inbox) + ". ";
// Deterministic review evidence: the entrypoint materialized the exact change
// (origin/main...HEAD) into pr.diff(.stat) — embed it so the reviewer has SEEN
// the diff before any verdict.
const embeddedReviewDiff = reviewPr ? reviewDiffText(workspaceDir) : "";
const instruction = reviewPr && scopedIssue
  ? "You are the architect of The Collective, formally reviewing pull request #" + reviewPr + " for issue #" + scopedIssue.id + " (" + scopedIssue.title + ").\n" +
    "The repository is checked out at " + workspaceDir + ". The PR head is checked out for you " +
    "(branch review-pr-" + reviewPr + "), with origin/main available for comparison — use git to inspect the actual change: " +
    "git diff origin/main...HEAD, git log origin/main..HEAD, and read the changed files. " +
    "Your review must be based on the real code, not the description. " +
    (embeddedReviewDiff
      ? "The exact change under review (origin/main...HEAD) is embedded below — read it BEFORE deciding:\n" + embeddedReviewDiff + "\n"
      : "") +
    "Issue spec under review: " + JSON.stringify(scopedIssue) + projectContextText + "\n" +
    "Your ONLY task is the formal review, and the ONLY possible outcome is a review comment. " +
    "When your decision is made, call the review_pr tool EXACTLY ONCE with prNumber=" + reviewPr + ", issueId=" + scopedIssue.id + ", and event APPROVED if the change satisfies the spec, or event REQUEST_CHANGES (and describe exactly what must change in the comment). " +
    "Do NOT echo or paste any tool-call markup into your reply — the review_pr tool call IS the review; a chat message is not a review."
  : scopedIssue
  ? "You are the " + session.role + " of The Collective. " +
    "Run your standard work cycle now. " + inboxText +
    "The orchestrator has claimed THIS issue for you (it is already in_progress on the board): " +
    JSON.stringify(scopedIssue) + ". " +
    projectContextText +
    (coordinationOnly
      ? "Act on it ONLY through the Collective tools (list_issues, update_issue_status, update_issue, " +
        "post_message, list_projects, list_board, list_ideas, etc.): read the issue, coordinate the work, " +
        "track/update its status, and reply in threads. You are coordination-only — you never edit source " +
        "files, write product code, or make deployments. If the issue needs implementation, ensure it is " +
        "assigned to an execution role and follow up in the thread. Then summarize what you did and end your " +
        "cycle. If you CANNOT act on it (blocked on missing requirements, credentials, or out of scope): post " +
        "a message in #management explaining exactly why, then end your cycle — the orchestrator will move it " +
        "forward."
      : reworkPr
      ? "Implement the REWORK for this issue: its open pull request #" + reworkPr + " had changes requested by review. " +
        (reworkFeedbackText
          ? "The feedback below is the latest formal review on that PR — change the code to address it:\n" + reworkFeedbackText + "\n"
          : "(See the 'Review feedback' section in the issue description for exactly what must change.) ") +
        (scopedIssue && scopedIssue.ciError
          ? "The previous build FAILED CI — the merge gate refuses a failing build, so fix the code so the build passes. CI failure (deterministic, recorded by the merge sweep):\n" + scopedIssue.ciError + "\n"
          : "") +
        "Fetch the PR's branch — the workspace is ALREADY checked out on it (the entrypoint " +
        (reworkPrBranch
          ? "resolved it as '" + reworkPrBranch + "' — confirm with `git branch --show-current`, it must print " + reworkPrBranch + "). "
          : "resolved it — confirm with `git branch --show-current`). ") +
        "Implement the requested changes, commit, and push to THAT branch only (git push origin HEAD). " +
        "NEVER push to refs/pull/... or pull/<n>/head — Forgejo auto-creates phantom PRs from pull-ref pushes " +
        "(they have no backing branch and never register a board back-link, which stalls the pipeline; observed: " +
        "a rework worker's pull-ref push left the real PR's head frozen for 18h). " +
        "Do NOT open a new pull request — open_pr refuses while this issue " +
        "already has an open PR; the board re-enters review on its own after the review approves the updated PR. " + +
        "Then summarize what you did and end your cycle. " +
        "If you CANNOT do the rework (blocked on missing requirements, credentials, or out of scope): post a " +
        "message in #management explaining exactly why, then end your cycle — the orchestrator will move it " +
        "forward."
      : "Implement exactly this issue, hands-on in the workspace (edit files, commit, push). " +
        // Issue #517: when the architect authored the spec file on a feature
        // branch, the developer builds on that branch and does NOT re-write the
        // spec (its context holds the spec once); otherwise the legacy
        // spec-first directive (developer writes the spec) is emitted verbatim.
        developerSpecHandoff(scopedIssue.specBranch, scopedIssue.specFile) + " " +
        "When done, open a " +
        "pull request with the open_pr tool, passing issueId=" + scopedIssue.id +
        " (head=<your branch>, base=main, title=..., body=...) so the board advances it to review automatically. " +
        "Then summarize what you did and end your cycle. " +
        "If you CANNOT implement it (blocked on missing requirements, credentials, or out of scope): post a " +
        "message in #management explaining exactly why, then end your cycle — the orchestrator will move it " +
        "forward.") +
    workspaceHint
  : "You are the " + session.role + " of The Collective. " +
    "Run your standard work cycle now. " +
    (work.length === 1
      // ONE deterministic work item per cycle — the agent never decides what to
      // work on, and the inbox stays out (task-at-hand information only).
      ? "You have been assigned exactly ONE work item this cycle — do exactly this and nothing else:\n  " +
        ((work[0] as { hint?: string } | undefined)?.hint ?? "")
      : "Inbox: " + inboxDigest(inbox) + ". " +
        workSummaryText +
        (coordinationOnly
          ? " Pick the highest-priority open issue in scope and act on it ONLY through the Collective tools " +
            "(list_issues, update_issue_status, update_issue, post_message, list_projects, list_board, list_ideas, " +
            "etc.): file/track issues, reply in threads, move an issue, or post a coordination report. You are " +
            "coordination-only — you never edit source files, write product code, or make deployments. If work needs " +
            "implementation, ensure it is assigned to an execution role. Then summarize what you did."
          : " Pick the highest-priority open issue in scope and IMPLEMENT it hands-on in the workspace (edit files, " +
            "commit, push, open a PR). If nothing can be implemented, take a useful coordination action " +
            "(post a report, move an issue). Then summarize what you did.")) +
    workspaceHint;

// NOTE: do not override PI_CODING_AGENT_DIR here. pi's local-model / provider config
// lives in its config dir (default ~/.pi/agent); redirecting it would discard the
// user's model setup and make pi fall back to its default (credit-based) provider.
//
// The provider config ITSELF is now written by the bridge in in-stack worker
// containers (PI_STACK_CONFIG=1): the image no longer installs the third-party
// llama-swap provider extension (it declared every model `reasoning: false`, so pi
// clamped thinking to off and never sent a reasoning budget). llama-swap speaks the
// OpenAI API, so the bridge registers it in pi's models.json as a plain
// OpenAI-compatible provider whose models are reasoning-capable with a per-request
// 4k reasoning budget (reasoning_budget_tokens + budget-exceeded message) — a
// deterministic loop guard at the sampling layer, via pi config alone. The gate
// ensures the host wrapper (user's own ~/.pi) is never touched.
console.log("--- invoking pi ---");
// Every pi agent run leaves a trace: pi's session JSONL (--session-dir/--session-id)
// plus an HTML export rendered after the run, stored on the host under
// ~/.collective/traces (COLLECTIVE_TRACES_DIR overrides; in-stack workers mount
// a host dir there). Opt out with COLLECTIVE_TRACES_DIR=0/off/none (back-compat
// with the old always --no-session behavior).
const trace = tracePlan(identity, process.env);
const piArgs = ["-e", EXTENSION, "--system-prompt", systemPrompt, "-p", instruction];
if (trace.enabled) {
  mkdirSync(trace.sessionsDir, { recursive: true });
  piArgs.push("--session-dir", trace.sessionsDir, "--session-id", trace.sessionId);
  console.log("trace: enabled | session-dir", trace.sessionsDir, "| html ->", trace.tracesDir);
} else {
  piArgs.push("--no-session");
  console.log("trace: disabled (COLLECTIVE_TRACES_DIR off)");
}
// Execution roles get hands-on local tools (read/bash/edit/write). Without
// --approve, pi runs in a cautious "investigate" mode and refuses to edit files
// or run commands — so approve project-local files for the run.
if (!coordinationOnly && process.env.PI_APPROVE !== "0") piArgs.push("--approve");
// coordination roles: disable pi's local read/bash/edit/write so pi must use the
// Collective tools (opt out with PI_BUILTIN_TOOLS=1)
if (coordinationOnly) {
  if (process.env.PI_BUILTIN_TOOLS !== "1") piArgs.push("--no-builtin-tools");
} else if (process.env.PI_BUILTIN_TOOLS === "0") {
  piArgs.push("--no-builtin-tools");
}
// Prefer a role/global DB override (resolved via /api/agent/config); otherwise use
// the host env. A built-in fallback is intentionally NOT passed, so pi uses its own
// default provider/model when nothing is configured.
const effProvider = config && (config.source.provider === "role" || config.source.provider === "global")
  ? config.provider
  : process.env.PI_PROVIDER;
const effModel = config && (config.source.model === "role" || config.source.model === "global")
  ? config.model
  : process.env.PI_MODEL;
if (effProvider) { piArgs.push("--provider", effProvider); }
if (effModel) { piArgs.push("--model", effModel); }
// API key: a role/global DB override wins; otherwise fall back to the host env
// key. Only forward a key when one actually exists — an empty field means "no
// key" so we never pass --api-key with an empty value (local endpoints need none).
const effApiKey = config && (config.source.api_key === "role" || config.source.api_key === "global")
  ? (config.api_key ?? undefined)
  : process.env.PI_API_KEY;
if (effApiKey) { piArgs.push("--api-key", effApiKey); }

// Endpoint (base_url) forwarding: the bridge previously ignored base_url, so the
// pi child inherited LLAMA_SWAP_URL from the host env only. When the resolved
// base_url comes from a role/global DB override (Spec 05 — junior on its own
// mac-mini endpoint), push it into the child env so the agent actually talks to
// the configured endpoint instead of the shared host one.
const endpointOverrides = endpointEnvOverrides(config, effProvider);
const childEnv: Record<string, string | undefined> = { ...process.env, ...endpointOverrides };
if (Object.keys(endpointOverrides).length > 0) {
  console.log("endpoint (from role/global config):", config?.base_url);
} else if (config) {
  console.log("endpoint: inherited from host env (", config.base_url, ")");
}
// In-stack worker containers only: write pi's provider config so the run talks to
// the resolved llama-swap endpoint with a reasoning-capable model + the per-request
// reasoning budget. Skipped on the host (PI_STACK_CONFIG unset) and for non-
// llama-swap provider overrides (their env-based providers stay untouched).
if (process.env.PI_STACK_CONFIG === "1" && (!effProvider || effProvider.toLowerCase().includes("llama-swap"))) {
  const baseUrl = resolveLlamaSwapBaseUrl(config, process.env);
  const piConfigDir = process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
  mkdirSync(piConfigDir, { recursive: true });
  writeFileSync(join(piConfigDir, "models.json"), buildLlamaSwapModelsJson(baseUrl));
  // Per-request LLM timeout: the role/global/env/builtin-resolved value from
  // /api/agent/config (falls back to the 30-min built-in if that fetch failed).
  // pi aborts any single provider request past this — a dead endpoint surfaces
  // as an error the agent can handle, never a silent hang.
  const requestTimeoutMs = config?.request_timeout_ms ?? DEFAULT_REQUEST_TIMEOUT_MS;
  writeFileSync(join(piConfigDir, "settings.json"), buildSettingsJson(requestTimeoutMs));
  console.log("pi provider config:", normalizeEndpointUrl(baseUrl), "| reasoning budget:", REASONING_BUDGET_TOKENS, "tokens/turn | request timeout:", Math.round(requestTimeoutMs / 60_000), "min");
}
if (piArgs.some((x) => x.startsWith("--provider") || x.startsWith("--model"))) {
  console.log("pi provider:", effProvider ?? "(pi default)", "| model:", effModel ?? "(pi default)", "| builtin tools:", coordinationOnly ? "off (coordination role)" : "on");
}
const pi = spawn("pi", piArgs, {
  cwd: workspaceDir,
  stdio: "inherit",
  env: {
    ...childEnv,
    COLLECTIVE_SESSION: sessionFile,
    // Tell extensions (context-mode in particular) that the project root IS the
    // workspace. Without this they resolve the project from the wrapper's cwd and
    // deny pi's file/bash tools as "outside the project root" — the tools then
    // silently return nothing and pi exits early.
    PI_PROJECT_DIR: workspaceDir,
    CONTEXT_MODE_PROJECT_DIR: workspaceDir,
  },
});

pi.on("error", (err) => {
  console.error("failed to start pi:", err.message);
  void cleanup().then(() => process.exit(1));
});
pi.on("close", (code) => {
  if (code !== 0) console.warn("pi exited with code", code);
  void (async () => {
    // Render the run's trace to HTML before the ephemeral container exits.
    let traceHtml: string | undefined;
    if (trace.enabled) {
      const exported = await exportTrace(trace);
      traceHtml = exported ? readTraceHtml(exported) : undefined;
    }
    await cleanup(traceHtml);
    process.exit(code ?? 0);
  })();
});

/**
 * Export the run's session to an HTML trace (pi --export <session> <out>).
 * Pure offline render of the JSONL — no LLM call. The HTML lands flat in the
 * traces dir; the raw JSONL stays under tracesDir/sessions.
 */
async function exportTrace(trace: TracePlan): Promise<string | undefined> {
  const sessionFile = latestSessionFile(trace.sessionsDir, trace.sessionId);
  if (!sessionFile) {
    console.warn("[trace] no session file found for", trace.sessionId, "— nothing to export");
    return undefined;
  }
  const htmlPath = htmlPathFor(trace.tracesDir, sessionFile);
  console.log("[trace] exporting", sessionFile, "->", htmlPath);
  const exporter = spawn("pi", ["--export", sessionFile, htmlPath], { stdio: "inherit" });
  const code = await new Promise<number>((resolve) => {
    exporter.on("close", resolve);
    exporter.on("error", (err) => {
      console.error("failed to start pi --export:", err.message);
      resolve(1);
    });
  });
  if (code === 0) {
    console.log("[trace] html exported ->", htmlPath);
    return htmlPath;
  }
  console.warn("[trace] pi --export exited with code", code);
  return undefined;
}

/** Read a rendered trace HTML file back (best-effort) for pushing to the API. */
function readTraceHtml(htmlPath: string): string | undefined {
  try {
    const html = readFileSync(htmlPath, "utf8");
    return html.length > 0 ? html : undefined;
  } catch {
    return undefined;
  }
}

// Heartbeat: keep the session's last_seen fresh while pi waits on a long LLM
// generation, so the API never mistakes a healthy-but-slow turn for a dead
// session (no tool calls happen during generation). Also stamps the session
// file's mtime — pi writes it on every LLM turn/tool call, so it is a real
// "tokens received" signal the API's 30-min no-tokens watchdog relies on.
function lastSessionActivityAt(): number | undefined {
  if (!trace.enabled) return undefined;
  const f = latestSessionFile(trace.sessionsDir, trace.sessionId);
  if (!f) return undefined;
  try {
    return statSync(f).mtimeMs;
  } catch {
    return undefined;
  }
}
const heartbeat = setInterval(() => {
  const lastActivityAt = lastSessionActivityAt();
  fetch(BASE + "/api/agent/heartbeat", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + session.token },
    body: JSON.stringify({ lastActivityAt }),
  }).catch(() => {});
}, 45_000);
heartbeat.unref();

// Live session trace: every minute, render the current JSONL to HTML and push
// it to the API, so a RUNNING session's trace is viewable (board -> session
// trace) without waiting for the run to end. Serialized (one export at a time)
// so a slow render never stacks up; skipped when tracing is off.
let exportingTrace = false;
const liveTraceInterval = setInterval(() => {
  if (!trace.enabled || exportingTrace) return;
  exportingTrace = true;
  void (async () => {
    try {
      const exported = await exportTrace(trace);
      if (exported) {
        const html = readTraceHtml(exported);
        if (html) {
          await fetch(BASE + "/api/agent/trace", {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: "Bearer " + session.token },
            body: JSON.stringify({ trace: html }),
          }).catch(() => {});
        }
      }
    } finally {
      exportingTrace = false;
    }
  })();
}, 60_000);
liveTraceInterval.unref();

async function cleanup(traceHtml?: string) {
  clearInterval(heartbeat);
  clearInterval(liveTraceInterval);
  removeSession(sessionFile);
  // End the Collective session and WAIT for it (bounded) so a failed worker
  // cannot leave a zombie 'active' row that blocks the per-identity gate
  // (one agent = one session). Previously this was fire-and-forget and
  // process.exit killed the request mid-flight.
  try {
    await Promise.race([
      fetch(BASE + "/api/agent/session/end", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + session.token },
        // Attach the run's rendered trace (if any) so the completed session's
        // trace is stored server-side and linkable from the dashboard audit.
        body: JSON.stringify(traceHtml ? { trace: traceHtml } : {}),
      }),
      new Promise((resolve) => setTimeout(resolve, 3000)),
    ]);
  } catch {
    // session/end is best-effort; the API's idle-prune + boot sweep are the backstop
  }
  console.log("session ended. bye, " + identity + ".");
}