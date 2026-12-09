import { createBunWebSocket } from "hono/bun";
import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import { zValidator } from "@hono/zod-validator";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import * as chat from "@collective/chat";
import * as projects from "@collective/projects";
import { ROLES, ROLE_CAPABILITIES, can } from "@collective/auth";
import * as configStore from "@collective/config";
import { TOOLS, callTool, maybeMergeApprovedReview, type ToolCtx } from "@collective/mcp";
import * as issues from "@collective/issues";
import { subscribeBoard, emitBoard } from "@collective/issues";
import * as releases from "@collective/releases";
import * as search from "@collective/search";
import { gitHostFromEnv } from "@collective/gitproviders";
import { gitOpsFromEnv, seedEmptyRepo, type GitWorkspace } from "@collective/gitops";
import { roleSystemPrompt } from "@collective/agentkit";
import { getCounts, listActivity, listSessions, listUsers, startSession, endSessionByToken, expireStaleSessions, logActivity, touchSession, setSessionActivity, endSessionsForIdentity, setSessionTrace, setSessionTraceOnDisk, getSessionTrace, type ActivityActor } from "@collective/core";
import { readTraceFile, resolveTraceDir, writeTraceFile } from "./trace-store.js";
import { AGENT_USERS } from "./agent-users.js";
import { buildAgentHealth, type AgentHealthInput } from "./agent-health.js";
import { endIdentitySessions, recordKill, recentlyKilled, pruneStaleKills, DEFAULT_KILL_COOLDOWN_MS } from "./agent-kill.js";
import { buildAnalytics, type AgentMetric, type AnalyticsWindow, type IssueMetric, type ActivityMetric } from "./analytics.js";

/** Roles driven by the scheduler tick, not the dispatcher. */
const COORDINATION_ROLES = new Set(["manager", "release", "architect"]);

/** One-line subject of a feat-scoped conventional commit, e.g. "feat(core): add x" -> "add x" (architect duplicate guard #260). */
function featSubject(message: string): string {
  const first = message.split(/\r?\n/, 1)[0]?.trim() ?? "";
  return first.replace(/^[a-z]+(\([^)]*\))?(!)?:/i, "").trim();
}

/**
 * Canonicalize an endpoint URL to its host:port key, ignoring protocol and any
 * path/trailing slash — so http://host:8080 and http://host:8080/v1 collapse to
 * the same concurrency-accounting key (issue #206). Distinct hosts/ports stay
 * separate endpoints.
 */
function normalizeEndpointKey(baseUrl: string): string {
  if (!baseUrl) return "";
  const noProto = baseUrl.replace(/^https?:\/\//i, "").replace(/\/+$/, "");
  // Authority is everything up to the first path separator.
  return noProto.split("/")[0].toLowerCase();
}

/**
 * Store a session trace on disk (disk is the source of truth) and clear the
 * legacy DB body. If the file write fails, keep the DB fallback so a transient
 * volume error never loses the trace. The session id is resolved from the
 * bearer token; an invalid token is a no-op (same as the old UPDATE).
 */
async function persistSessionTrace(db: Db, traceDir: string, token: string, trace: string): Promise<void> {
  const row = db.get<{ id: number }>("SELECT id FROM sessions WHERE token = ?", token);
  if (!row) return;
  try {
    await writeTraceFile(traceDir, row.id, trace);
    setSessionTraceOnDisk(db, token);
  } catch (err) {
    console.error("[trace] disk write failed; storing in DB:", err instanceof Error ? err.message : err);
    setSessionTrace(db, token, trace);
  }
}
import type { Db, Role } from "@collective/core";
import { CreateChannelInput, CreateMessageInput, CreateIdeaInput, CreateProjectInput, CreateIssueInput, UpdateIssueInput, ReorderIssuesInput, UpdateProjectInput, CreateReleaseInput, UpdateReleaseInput, CreateRecurrenceInput, UpdateRecurrenceInput, CreateViewInput, UpdateViewInput, ImportIssuesInput, WatchInput } from "@collective/contracts";

/**
 * Build the Collective API as a Hono app over a given Db. Factored out of the
 * server bootstrap so tests can construct an app over an in-memory DB and call
 * routes directly via app.request() (no port needed). Each call gets its own
 * in-memory SESSIONS map, so instances are isolated.
 */
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, normalize, extname } from "node:path";
export interface CollectiveApp { app: Hono; websocket: ReturnType<typeof createBunWebSocket>["websocket"]; }

/**
 * Build marker for the self-deploy verify loop (issue #166). This is the canonical
 * tag the running API advertises (startup log + /health + /api/ping). Bumping it
 * on a merge triggers a rebuild + redeploy, and the marker proves the updated
 * image came back up after the self-update hand-off (see STATE.md "API log marker").
 */
export const BUILD_MARKER = "self-deploy-v3";
export function createApp(db: Db, opts: { git?: GitWorkspace | null; webDist?: string | null; traceDir?: string; sessionTtlMs?: number; maxActivePerEndpoint?: number; maxAgentIdleMs?: number; workerStallMs?: number } = {}): CollectiveApp {
  const gitWorkspace = opts.git !== undefined ? opts.git : gitOpsFromEnv();
  // Session traces live on the /data volume (apps/api/src/trace-store.ts), not
  // in SQLite. resolveTraceDir derives /data/traces from DSH_DB in production;
  // tests pass an explicit temp dir.
  const traceDir = resolveTraceDir(opts.traceDir);
  const webDist = opts.webDist !== undefined ? opts.webDist : (process.env.WEB_DIST || null);
  const sessionTtlMs = opts.sessionTtlMs !== undefined ? opts.sessionTtlMs : Number(process.env.SESSION_TTL_MS || 24 * 3600 * 1000);
  // Concurrency model (Spec 05): ONE agent = ONE individual = one active
  // session (the per-identity gate below), and capacity is per ENDPOINT, not
  // global — two different personas may share an endpoint up to its cap. There
  // is intentionally NO global agent cap: to use more resources you provision
  // more personas (more users), never more sessions for the same one. The
  // endpoint caps mirror the hardware: llama-swap (local) and the mac-mini both
  // multiplex two slower generations, so the default cap is 2 per endpoint.
  // Tune with MAX_ACTIVE_PER_ENDPOINT (default 1).
  const maxActivePerEndpoint = opts.maxActivePerEndpoint !== undefined ? opts.maxActivePerEndpoint : Number(process.env.MAX_ACTIVE_PER_ENDPOINT || 1);
  // A session whose agent stopped calling tools (crash, swallowed end-error) must not
  // hold the single slot: idle sessions are pruned after maxAgentIdleMs.
  const maxAgentIdleMs = opts.maxAgentIdleMs !== undefined ? opts.maxAgentIdleMs : Number(process.env.MAX_AGENT_IDLE_MS || 15 * 60 * 1000);
  // 30-min no-tokens watchdog: a worker whose session file stopped being
  // written (no LLM tokens for this long) is killed and relaunched. Generous
  // on purpose — llama.cpp can legitimately reprocess a large session for up
  // to ~30 minutes before producing its first token.
  const workerStallMs = Number(process.env.WORKER_STALL_MS || 30 * 60 * 1000);
  // Kill cooldown (issue #485): how long a freshly-killed identity is held off
  // from being respawned by the dispatcher, so the operator's kill sticks.
  const killCooldownMs = Number(process.env.KILL_COOLDOWN_MS || DEFAULT_KILL_COOLDOWN_MS);
  // Per-role tool surface (structural): a role whose workflow has no use for a
  // tool must not even see it. The architect is deterministically scoped to ONE
  // item per cycle (spec or review) — its project context rides in the prompt
  // (get_issue/get_project for lookups), so list_issues (which dumps the whole
  // board incl. done into context — observed: a 112KB pollution) is removed
  // from its surface entirely: hidden from the manifest AND refused at the
  // dispatch layer, so the class is impossible, not just discouraged.
  const ROLE_TOOL_BLOCKLIST: Record<string, Set<string>> = {
    architect: new Set(["list_issues", "list_messages"]),
    // list_messages is the ad-hoc archive read (FULL channel history pulled into
    // context — observed 630-670K-char dumps in pebble/juniorbot/archi traces).
    // The deterministic inbox digest (24h, mention-scoped, truncated) is what
    // feeds agents context, so only support has a demonstrated need for the raw
    // archive (reading recent support-channel messages). Every other role loses
    // it: hidden from the manifest AND refused at the dispatch layer, so the
    // class is impossible, not just discouraged.
    manager: new Set(["list_messages"]),
    developer: new Set(["list_messages"]),
    junior: new Set(["list_messages"]),
    marketing: new Set(["list_messages"]),
    documentation: new Set(["list_messages"]),
    release: new Set(["list_messages"]),
  };
  const toolsForRole = (role: string) => TOOLS.filter((t) => !ROLE_TOOL_BLOCKLIST[role]?.has(t.name));
  const gitHostBaseUrl = process.env.GIT_HOST_BASE_URL ?? "";

  const app = new Hono();
  app.use("*", cors());
  const { upgradeWebSocket, websocket } = createBunWebSocket();

  // ---------- Agent sessions (identity -> role -> tools) ----------
  interface Session { userId: number; role: Role; email: string | null; name: string; startedAt: number; lastSeen: number; endpoint: string; }
  const SESSIONS = new Map<string, Session>(); // token -> session

  // Periodic dead-session sweep (self-heal). A run killed without cleanup
  // (SIGKILL, OOM, docker restart before the bridge's SIGTERM handler ends its
  // session) leaves a zombie 'active' row. The liveness window is tied to the
  // heartbeat cadence (bridge heartbeats every 45s), NOT the 15-min idle gate:
  // any row idle >2.5 min is dead by definition — a live bridge is never more
  // than ~45s fresh. Without this, recovery waits out maxAgentIdleMs and a
  // fresh-looking zombie (killed moments before an API restart) locks the
  // identity for the full 15 min.
  const sessionLivenessMs = Number(process.env.SESSION_LIVENESS_MS || 150_000);
  // Stray-PR sweep (deterministic, no LLM): Forgejo auto-creates a phantom PR
  // for a push landing on refs/pull/<n>/head — its head ref IS the pull ref, it
  // has no backing feature branch, and it never registers a board back-link
  // (observed: phantom PRs #196/#197 in the #90 rework loop — the rework worker
  // pushed to pull refs so the real PR's head never moved). Close every open PR
  // with a pull-ref head across every git-backed repo the platform knows.
  async function sweepStrayPrsAcrossRepos(): Promise<void> {
    if (!gitWorkspace) return;
    const repos = new Set<string>();
    for (const r of db.query("SELECT DISTINCT pr_repo FROM issues WHERE pr_repo IS NOT NULL AND pr_repo != ''")) repos.add(String(r.pr_repo));
    for (const r of db.query("SELECT DISTINCT git_repo FROM projects WHERE git_repo IS NOT NULL AND git_repo != ''")) repos.add(String(r.git_repo));
    if (process.env.WORKSPACE_REPO) repos.add(process.env.WORKSPACE_REPO);
    for (const full of repos) {
      const [owner, name] = full.split("/", 2);
      if (!owner || !name) continue;
      try {
        const closed = await gitWorkspace.closeStrayPrs({ owner, repo: name });
        for (const n of closed) console.log("[pr-sweep] closed stray PR #" + n + " (pull-ref head, no backing branch) in " + full);
      } catch (e) {
        console.log("[pr-sweep] skipped " + full + ": " + ((e as Error).message || e));
      }
    }
  }
  const staleSweep = setInterval(() => {
    const now = Date.now();
    for (const [token, s] of [...SESSIONS]) {
      if (now - s.lastSeen >= sessionLivenessMs) {
        SESSIONS.delete(token);
        endSessionByToken(db, token); // keep the persisted row consistent
        console.log("[session] reaped dead session " + s.name + " (liveness expired)");
      }
    }
    // Persisted-only rows (no in-memory entry — e.g. the API restarted while
    // the run was mid-turn): sweep the table directly.
    db.run("UPDATE sessions SET status='ended', ended_at=? WHERE status='active' AND last_seen_at < ?", now, now - sessionLivenessMs);
    // Deterministic merge sweep on a fast cadence (every 60s): merges are a
    // pure function of board + git-host state (open + formally approved + CI
    // not failing), so they must not wait for the dispatcher's 5-min poll — an
    // APPROVED review merges within the next tick.
    sweepMergeableReviewItems().catch((e) => console.log("[merge] sweep error: " + ((e as Error).message || e)));
    sweepStrayPrsAcrossRepos().catch((e) => console.log("[pr-sweep] sweep error: " + ((e as Error).message || e)));
    // Issue #321: recurring scheduled issues — materialize any due recurrence
    // into a new issue from its template (deterministic, pausable, no dup runs).
    try {
      const made = issues.sweepRecurrences(db);
      if (made.length) {
        for (const m of made) console.log(`[recurring] created issue #${m.issueId} "${m.title}" (recurrence #${m.recurrenceId})`);
      }
    } catch (e) {
      console.log("[recurring] sweep error: " + ((e as Error).message || e));
    }
  }, 60_000);
  staleSweep.unref?.();

  // Boot hygiene WITHOUT killing live work: sessions are persisted state, not
  // process memory. A worker can be mid-turn across an API restart (platform
  // self-deploy), so a fresh last_seen_at means it is STILL WORKING — only end
  // persisted rows whose liveness has already lapsed (or never started). Stale
  // rows are also superseded on the next connect and swept by claim recovery.
  db.run(
    "UPDATE sessions SET status='ended', ended_at=? WHERE status='active' AND (last_seen_at IS NULL OR last_seen_at < ?)",
    Date.now(), Date.now() - maxAgentIdleMs,
  );

  // Restart resilience: rebuild the in-memory session from the persisted row
  // (token survives in the DB across an API restart). Returns null when the row
  // is gone, not active, or the identity can no longer be resolved.
  function sessionFromDb(token: string, now = Date.now()): Session | null {
    const row = db.get<{ identity: string; role: string; status: string; started_at: number; last_seen_at: number | null }>(
      "SELECT identity, role, status, started_at, last_seen_at FROM sessions WHERE token = ? ORDER BY id DESC LIMIT 1",
      token,
    );
    if (!row || row.status !== "active") return null;
    const u = db.get<{ id: number; name: string; email: string | null }>(
      "SELECT id, name, email FROM users WHERE email = ? OR name = ?", row.identity, row.identity,
    );
    if (!u) return null;
    let endpoint = "";
    try {
      endpoint = configStore.resolveAgentConfig(db, row.role as Role).base_url;
    } catch {
      return null;
    }
    return { userId: u.id, role: row.role as Role, email: u.email, name: u.name, startedAt: row.started_at, lastSeen: row.last_seen_at ?? now, endpoint };
  }

  function pruneSessions(now = Date.now()): void {
    for (const [token, s] of SESSIONS) {
      if (now - s.startedAt >= sessionTtlMs || now - s.lastSeen >= maxAgentIdleMs) {
        SESSIONS.delete(token);
        endSessionByToken(db, token); // keep the persisted row consistent
        console.log("[session] pruned " + s.name + " (" + (now - s.startedAt >= sessionTtlMs ? "ttl" : "idle") + ")");
      }
    }
  }

  function bearer(c: Context): Session | null {
    const auth = c.req.header("Authorization");
    const token = auth?.replace(/^Bearer\s+/i, "");
    if (!token) return null;
    const now = Date.now();
    pruneSessions(now);
    let s: Session | null | undefined = SESSIONS.get(token);
    if (!s) s = sessionFromDb(token, now);
    if (!s) return null;
    if (now - s.startedAt >= sessionTtlMs || now - s.lastSeen >= maxAgentIdleMs) {
      // token has expired (TTL or idle): end the persisted row and drop the entry
      SESSIONS.delete(token);
      endSessionByToken(db, token);
      return null;
    }
    s.lastSeen = now;
    touchSession(db, token, now);
    return s;
  }

  // Build the activity actor from a live session (or undefined for a sessionless
  // human operator — the domain packages then attribute to the system actor).
  function actorFrom(s?: Session | null): ActivityActor | undefined {
    return s ? { actorId: s.userId, actorEmail: s.email, actorRole: s.role } : undefined;
  }

  function summarizeTool(name: string, args: Record<string, unknown> | undefined): string {
    const a = args ?? {};
    switch (name) {
      case "post_message": return "posted a message to channel #" + a.channelId;
      case "list_messages": return "read messages in channel #" + a.channelId;
      case "update_issue_status": return "moved issue #" + a.issueId + " to " + a.status;
      case "create_issue": return "created issue \"" + a.title + "\"";
      case "assign_issue": return "assigned issue #" + a.issueId + " to user " + a.assigneeId;
      case "create_project": return "created project \"" + a.name + "\"";
      case "create_idea": return "seeded idea \"" + a.title + "\"";
      case "list_issues": return "listed issues" + (a.projectId ? " for project " + a.projectId : "");
      case "list_board": return "viewed the board";
      case "list_projects": return "listed projects";
      case "list_channels": return "listed channels";
      case "list_ideas": return "listed ideas";
      case "list_releases": return "listed releases";
      case "create_release": return "created release \"" + a.name + "\"";
      case "update_release": return "updated release #" + a.releaseId;
      case "get_release": return "read release #" + a.releaseId;
      case "assign_issue_to_release": return "assigned issue #" + a.issueId + " to release " + a.releaseId;
      case "watch_issue": return "started watching issue #" + a.issueId;
      case "unwatch_issue": return "stopped watching issue #" + a.issueId;
      case "trigger_deploy": return "triggered deploy of release #" + a.releaseId;
      default: return name;
    }
  }

  app.get("/health", (c) => c.json({ ok: true, service: "thecollective", build: BUILD_MARKER }));
  app.get("/api/ping", (c) => c.json({ ok: true, service: "thecollective", build: BUILD_MARKER }));
  // Migration validation dummy (issue #173): a tiny endpoint that returns {ok:true}
  // so the org transfer to thecollective/thecollective can be verified end-to-end
  // (todo->spec->devon PR->review->merge->deploy). It needs no auth and no state.
  app.get("/api/migration-check", (c) => c.json({ ok: true, service: "thecollective", build: BUILD_MARKER }));
  app.get("/api/roles", (c) => c.json(ROLES));

  // ---------- Board-change event stream (issue #167) ----------
  // Server-sent-events feed for the scheduler: every board mutation (feature
  // request, seeded idea, ticket state change, new issue/project) is emitted by
  // the domain layer (emitBoard) and streamed here, so the scheduler can wake
  // immediately instead of waiting for the next timer tick. The timer remains
  // as a backstop, so a missed event (connection dropped before subscribe, SSE
  // reconnect gap) never strands work.
  app.get("/api/events/board", (c) => {
    let unsub: (() => void) | undefined;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        unsub = subscribeBoard((e) => {
          controller.enqueue(new TextEncoder().encode("data: " + JSON.stringify(e) + "\n\n"));
        });
        controller.enqueue(new TextEncoder().encode("data: " + JSON.stringify({ type: "hello", service: "thecollective" }) + "\n\n"));
      },
      cancel() {
        unsub?.();
      },
    });
    return new Response(stream, {
      headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" },
    });
  });

  // ---------- Agent runtime configuration (Spec 03) ----------
  // The web UI has no login, so a sessionless request is allowed; if a Bearer
  // session IS presented, the caller's role must hold the config.manage cap.
  function requireConfigManager(c: Context): Response | null {
    const s = bearer(c);
    if (s && !can(s.role, "config.manage")) {
      return c.json({ error: "forbidden: role " + s.role + " requires config.manage" }, 403);
    }
    return null;
  }
  const ConfigRow = z.object({
    role: z.string().min(1),
    provider: z.string().min(1).nullable().optional(),
    model: z.string().min(1).nullable().optional(),
    base_url: z.string().min(1).nullable().optional(),
    api_key: z.string().nullable().optional(),
    // Per-request LLM timeout in ms: absent = keep existing, null = inherit, 0 = no timeout.
    request_timeout_ms: z.number().int().min(0).nullable().optional(),
    enabled: z.union([z.boolean(), z.number()]).optional(),
  });
  const ConfigPatchInput = z.object({
    rows: z.array(ConfigRow),
    resetRoles: z.array(z.string().min(1)).optional(),
  });

  app.get("/api/config/agents", (c) => {
    const denied = requireConfigManager(c);
    if (denied) return denied;
    // Read-back policy: the web UI only ever sees a masked "set" marker for API
    // keys — the raw secret is exposed only on the resolution path that feeds
    // the pi bridge (`/api/agent/config`).
    const env = configStore.envConfig();
    return c.json({
      rows: configStore.listAgentConfigs(db).map((r) => ({ ...r, api_key: configStore.maskApiKey(r.api_key) })),
      env: {
        provider: env.provider,
        model: env.model,
        base_url: env.base_url,
        api_key: configStore.maskApiKey(env.api_key) ?? undefined,
        request_timeout_ms: env.request_timeout_ms,
      },
      builtin: {
        provider: configStore.BUILTIN_PROVIDER,
        model: configStore.BUILTIN_MODEL,
        base_url: configStore.BUILTIN_BASE_URL,
        api_key: null,
        request_timeout_ms: configStore.DEFAULT_REQUEST_TIMEOUT_MS,
      },
      effective: configStore.resolveAll(db, ROLES as string[]).map((e) => ({ ...e, api_key: configStore.maskApiKey(e.api_key) })),
    });
  });

  app.patch("/api/config/agents", zValidator("json", ConfigPatchInput), (c) => {
    const denied = requireConfigManager(c);
    if (denied) return denied;
    const { rows, resetRoles = [] } = c.req.valid("json");
    const known = new Set([...ROLES, configStore.GLOBAL_ROLE]);
    for (const row of rows) {
      if (!known.has(row.role)) {
        return c.json({ error: "unknown role: " + row.role, known: [...known] }, 422);
      }
    }
    for (const role of resetRoles) {
      if (!known.has(role) || role === configStore.GLOBAL_ROLE) {
        return c.json({ error: "invalid reset role: " + role, known: [...known] }, 422);
      }
    }
    const saved = rows.map((row) =>
      configStore.upsertAgentConfig(db, {
        role: row.role,
        provider: row.provider ?? null,
        model: row.model ?? null,
        base_url: row.base_url ?? null,
        // api_key: absent = keep existing, null/empty = clear, string = set
        api_key: row.api_key,
        // request_timeout_ms: absent = keep existing, null = inherit, number = set
        request_timeout_ms: row.request_timeout_ms,
        enabled: row.enabled === undefined ? undefined : (row.enabled ? 1 : 0),
      }),
    );
    if (resetRoles.length > 0) configStore.clearRoleConfigs(db, resetRoles);
    const touched = rows.length > 0 || resetRoles.length > 0;
    if (touched) {
      const names = [...rows.map((r) => r.role), ...resetRoles.map((r) => r + " (reset)")].join(", ");
      logActivity(db, {
        actorId: 1, actorEmail: "admin@thecollective.com", actorRole: "manager",
        action: "config.update", summary: "updated agent config for " + names,
      });
    }
    return c.json({ rows: saved, resetRoles, effective: configStore.resolveAll(db, ROLES as string[]) });
  });

  // Effective resolved config for the session's role (Bearer, any agent).
  app.get("/api/agent/config", (c) => {
    const s = bearer(c);
    if (!s) return c.json({ error: "unauthorized" }, 401);
    return c.json(configStore.resolveAgentConfig(db, s.role));
  });

  // ---------- Ideas ----------
  app.get("/api/ideas", (c) => c.json(projects.listIdeas(db)));
  app.post("/api/ideas", zValidator("json", CreateIdeaInput), (c) => {
    const { title, description, submittedBy } = c.req.valid("json");
    return c.json(projects.createIdea(db, { title, description, submittedBy }), 201);
  });

  // ---------- Projects ----------
  const withRepoUrl = (p: { git_host: string | null; git_repo: string | null }) => ({
    ...p,
    repo_url: p.git_repo ? (gitHostBaseUrl || "https://" + (p.git_host ?? "git")) + "/" + p.git_repo : null,
  });
  app.get("/api/projects", (c) => c.json(projects.listProjects(db).map(withRepoUrl)));
  app.get("/api/projects/:id", (c) => {
    const p = projects.getProject(db, Number(c.req.param("id")));
    return p ? c.json(p) : c.json({ error: "not found" }, 404);
  });
  app.post("/api/projects", zValidator("json", CreateProjectInput), (c) => {
    const input = c.req.valid("json");
    return c.json(projects.createProject(db, input, actorFrom(bearer(c))), 201);
  });
  app.patch("/api/projects/:id", zValidator("json", UpdateProjectInput), (c) => {
    const out = projects.updateProject(db, Number(c.req.param("id")), c.req.valid("json"), actorFrom(bearer(c)));
    return out ? c.json(out) : c.json({ error: "not found" }, 404);
  });

  /**
   * GET /api/projects/:id/env-config — derive a deployable app's EXPECTED
   * (required/optional) env vars from its repo and combine them with the
   * operator's currently-configured values (issue #327). Read-only; the write
   * path for env_vars is unchanged (updateProject.envVars).
   */
  app.get("/api/projects/:id/env-config", async (c) => {
    const project = projects.getProject(db, Number(c.req.param("id")));
    if (!project) return c.json({ error: "not found" }, 404);
    const configured = project.env_vars ?? {};
    const host = gitHostFromEnv();
    if (!project.git_repo || !host) {
      return c.json({ configured, expected: [], source: null, emptyState: "no-repo" });
    }
    const [owner, repo] = project.git_repo.split("/", 2);
    const reader: projects.RepoReader = {
      readFile: (path) => host.getFileContent(owner, repo, path),
      listFiles: () => host.listRepoFiles(owner, repo),
    };
    try {
      const loaded = await projects.loadEnvConfig(reader);
      const expected = projects.sortExpected(projects.classifyEnv(loaded.entries, configured));
      const emptyState = loaded.entries.length ? "none" : (loaded.scanned ? "scan-empty" : "no-repo");
      return c.json({ configured, expected, source: loaded.source, emptyState });
    } catch {
      // git read failed — degrade to a helpful empty state rather than 500.
      return c.json({ configured, expected: [], source: null, emptyState: "no-repo" });
    }
  });

  // ---------- File / git store ----------
  app.post("/api/projects/:id/git-repo", async (c) => {
    const project = projects.getProject(db, Number(c.req.param("id")));
    if (!project) return c.json({ error: "not found" }, 404);
    const host = gitHostFromEnv();
    if (!host) {
      return c.json({ error: "no git host configured", hint: "set GIT_HOST_KIND, GIT_HOST_TOKEN (and GIT_HOST_BASE_URL for forgejo)" }, 400);
    }
    try {
      const repo = await host.createRepo({
        name: project.name.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "project-" + project.id,
        description: project.description || undefined,
      });
      // Deterministic seed (same as the create_repo tool path): the fresh repo
      // must have a main branch with the initial README before any agent works
      // against it — an empty repo has no base branch for the first PR.
      seedEmptyRepo(repo, host.pushUrl(repo.owner, repo.name), {
        title: project.name,
        description: project.description,
      });
      const updated = projects.updateProjectGit(db, project.id, host.kind, repo.fullName);
      return c.json({ project: updated, repo });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 502);
    }
  });

  // ---------- Issues + Board ----------
  app.get("/api/issues", (c) => c.json(issues.listIssues(db, {
    projectId: c.req.query("projectId") ? Number(c.req.query("projectId")) : undefined,
    status: c.req.query("status") ?? undefined,
    priority: c.req.query("priority") ?? undefined,
    assigneeId: c.req.query("assigneeId") ? Number(c.req.query("assigneeId")) : undefined,
    label: c.req.query("label") ?? undefined,
  })));
  app.get("/api/board", (c) => {
    const board = issues.listBoard(db, c.req.query("projectId") ? Number(c.req.query("projectId")) : undefined, {
      priority: c.req.query("priority") ?? undefined,
      assigneeId: c.req.query("assigneeId") ? Number(c.req.query("assigneeId")) : undefined,
      label: c.req.query("label") ?? undefined,
      // The web board always renders its hardcoded done lane; the core listBoard
      // default excludes done for agents, so the web caller opts back in.
      includeDone: true,
    });
    // Feature #91: review-lane issues surface a link to their open pull request.
    // The issue's pr_repo + pr_number back-link (set by open_pr) is resolved to
    // a git-host URL here so the web UI can render a clickable link. Issues with
    // no open PR keep prUrl null (clean no-PR state).
    const gitBase = gitHostBaseUrl || "https://git";
    board.columns.forEach((col) => {
      if (col.status !== "review") return;
      col.issues.forEach((i) => {
        i.prUrl = i.pr_repo && i.pr_number ? `${gitBase}/${i.pr_repo}/pulls/${i.pr_number}` : null;
      });
    });
    return c.json(board);
  });
  // Issue #278: cross-project global search. A read-only endpoint that searches
  // across every project for issues, projects, releases, and PRs and returns a
  // deterministic, grouped, ranked payload. Complementary to the per-project
  // board search — it never replaces it. Soft-deleted issues are excluded by
  // the search package (consistent with board semantics).
  app.get("/api/search", (c) => {
    const q = c.req.query("q") ?? "";
    const perGroup = c.req.query("limit") ? Number(c.req.query("limit")) : undefined;
    return c.json(search.searchAll(db, q, { gitBase: gitHostBaseUrl || "https://git", perGroup }));
  });
  // Issue #338 — Deleted view: list soft-deleted issues (newest first),
  // optionally scoped to one project via ?projectId=. Registered before the
  // /api/issues/:id route so "deleted" is not parsed as an id.
  app.get("/api/issues/deleted", (c) => {
    const projectId = c.req.query("projectId") ? Number(c.req.query("projectId")) : undefined;
    return c.json(issues.listDeleted(db, projectId != null ? { projectId } : undefined));
  });
  app.get("/api/issues/:id", (c) => {
    const i = issues.getIssue(db, Number(c.req.param("id")));
    return i ? c.json(i) : c.json({ error: "not found" }, 404);
  });
  app.post("/api/issues", zValidator("json", CreateIssueInput), (c) => c.json(issues.createIssue(db, c.req.valid("json"), actorFrom(bearer(c))), 201));
  // Guarded import of issues from CSV/JSON (issue #367): the operator uploads a
  // previously-exported (or spreadsheet-shaped) document; the server parses and
  // validates it via the pure parseImport, then creates each valid row through
  // the normal createIssue path. Invalid/empty rows are skipped and reported
  // per-row — the batch never aborts. Nothing is created from an empty file.
  app.post("/api/issues/import", zValidator("json", ImportIssuesInput), (c) => {
    const { format, content, projectId } = c.req.valid("json");
    let parsed;
    try {
      parsed = issues.parseImport(content, format, {
        targetProjectId: projectId,
        projectIdByName: (name) => projects.listProjects(db).find((p) => p.name.toLowerCase() === name.toLowerCase())?.id ?? null,
        assigneeIdByName: (name) => listUsers(db).find((u) => u.name.toLowerCase() === name.toLowerCase())?.id ?? null,
      });
    } catch (e) {
      return c.json({ error: (e as Error).message, total: 0, created: 0, invalid: 0, results: [] }, 400);
    }
    if (parsed.rows.length === 0) {
      return c.json({ error: "empty or invalid import file", total: 0, created: 0, invalid: 0, results: [] }, 400);
    }
    const out = issues.importIssues(db, parsed, actorFrom(bearer(c)));
    return c.json(out);
  });
  app.post("/api/issues/reorder", zValidator("json", ReorderIssuesInput), (c) => {
    const { status, orderedIds } = c.req.valid("json");
    const n = issues.reorderIssues(db, status as any, orderedIds);
    return c.json({ reordered: n });
  });
  app.patch("/api/issues/:id", zValidator("json", UpdateIssueInput), (c) => {
    const patch = c.req.valid("json");
    const id = Number(c.req.param("id"));
    // Deterministic deploy lane (issue #47): only a verified merge may move
    // an issue to deploy, and a merged deploy item stays in the lane until the
    // deploy-runner ships it (deterministic — no agent judgment call). Reject agent/UI edits that would violate this.
    // The web UI is sessionless (the human operator); a Bearer session is an
    // agent. canEditStatus uses this to enforce that only the human operator can
    // move a backlog item to todo (agents never move backlog items).
    if (patch.status !== undefined && !issues.canEditStatus(db, id, patch.status, { actorRole: bearer(c)?.role })) {
      return c.json({ error: "invalid status transition: deploy is a deterministic lane (only a verified merge enters it) and backlog items can only be moved to todo by the human operator" }, 409);
    }
    const out = issues.updateIssue(db, id, patch, actorFrom(bearer(c)));
    return out ? c.json(out) : c.json({ error: "not found" }, 404);
  });
  // Issue #202: delete a board issue from ANY lane (backlog/todo/in_progress/
  // review/deploy/done). Guarded server-side (open PR / active claim / not-done
  // release refuse with a descriptive 409) and authorization-scoped (AC4): the
  // human operator (sessionless) and manager may delete; an execution role
  // (developer/junior) may only delete an issue it is the assignee of;
  // architect/support/release and the public cannot. force=1 (authorized
  // operators) bypasses the guards for exceptional cleanup.
  app.delete("/api/issues/:id", (c) => {
    const s = bearer(c);
    const id = Number(c.req.param("id"));
    const issue = issues.getIssue(db, id);
    // AC4 authorization: operator (sessionless) / manager always; an execution
    // role only when it is this issue's assignee. Everything else is refused.
    const role = s?.role;
    const isManager = role === "manager";
    const isAssigneeExec = (role === "developer" || role === "junior") && issue != null && issue.assignee_id === s?.userId;
    if (s && !isManager && !isAssigneeExec) {
      return c.json({ error: "forbidden: only the issue's assignee or an operator/manager can delete" }, 403);
    }
    const force = c.req.query("force") === "1" || c.req.query("force") === "true";
    // Optional rejection reason (architect feature #227): the deleter can pass a
    // short note explaining why the idea was rejected, which is persisted so the
    // architect does not re-suggest the idea later. Absent => reason null.
    const reason = c.req.query("reason") ? String(c.req.query("reason")).trim() || null : null;
    // Issue #485: force-delete of an IN-PROGRESS + claimed ticket routes through
    // the same kill path as the roster Kill action — terminate the attached
    // agent's session(s) and record a kill tombstone so the worker can no longer
    // call tools and is not respawned mid-task, releasing the claim before the
    // soft delete clears it. The NORMAL (non-force) delete of an in_progress +
    // claimed issue stays GUARDED (#202 "unassign or close it first") — only an
    // explicit force-delete (the UI's guarded "Delete (kills agent session)")
    // bypasses it. The open-PR and not-yet-done-release guards stay for both.
    if (force && issue?.status === "in_progress" && issue.claimed_by) {
      const claimed = issue.claimed_by;
      const now = Date.now();
      for (const [token, sess] of [...SESSIONS]) {
        if (sess.email === claimed || sess.name === claimed) SESSIONS.delete(token);
      }
      endIdentitySessions(db, claimed, now);
      recordKill(db, claimed, now, "force-deleted in-progress ticket #" + id);
      pruneStaleKills(db, now);
      console.log("[kill] ended " + claimed + " session while force-deleting in-progress ticket #" + id);
    }
    const out = issues.deleteIssue(db, id, { force, deletedBy: s?.email ?? "operator" });
    if (!out.ok) {
      if (out.code === "not_found") return c.json({ error: "not found" }, 404);
      if (out.code === "in_progress") return c.json({ error: `issue is in progress and claimed by ${out.claimedBy}; unassign or close it first`, status: "in_progress", claimedBy: out.claimedBy }, 409);
      if (out.code === "open_pr") return c.json({ error: `issue has an open pull request #${out.prNumber}; close it before deleting`, prNumber: out.prNumber }, 409);
      if (out.code === "in_release") return c.json({ error: `issue is in release #${out.releaseId} (${out.releaseStatus}); remove it from the release first`, releaseId: out.releaseId, releaseStatus: out.releaseStatus }, 409);
      return c.json({ error: "cannot delete issue" }, 409);
    }
    // Architect feature #227: deleting an issue records a rejected-idea row so
    // the rejection is not lost when the describing issue is soft-deleted. The
    // architect consults this registry (list_rejected_ideas) before suggesting a
    // new feature. Idempotent — re-deleting the same issue never duplicates.
    if (issue) {
      // Architect feature #310: when the deleted issue is an architect-feature
      // SUGGESTION whose title is still the generic request template ("Suggest a
      // new feature or improvement for X"), the concrete idea actually lives in
      // the description (the architect writes title=..., description=... but may
      // leave the boilerplate title untouched). Persist the ACTUAL suggestion as
      // the rejected idea's title so future architect-feature runs can dedupe it,
      // instead of recording the useless boilerplate request text.
      const isFeatureRequest = (issue.labels ?? []).includes("architect-feature");
      const genericTitle = /^Suggest a new feature or improvement for\s+/i.test(issue.title);
      const desc = (issue.description ?? "").trim();
      const isBoilerplateDesc = /^The architect should propose a new feature or improvement/i.test(desc);
      const concreteIdea = isFeatureRequest && genericTitle && desc !== "" && !isBoilerplateDesc;
      projects.recordRejectedIdea(db, {
        projectId: issue.project_id,
        title: concreteIdea ? desc : issue.title,
        description: concreteIdea ? issue.title : issue.description,
        sourceIssueId: id,
        reason,
        rejectedBy: s?.email ?? "operator",
      });
    }
    // AC5 audit record: retained in the activity feed (soft-delete keeps the
    // row, so the feed resolves the id even though the issue is hidden).
    logActivity(db, {
      actorId: s?.userId ?? 1,
      actorEmail: s?.email ?? "admin@thecollective.com",
      actorRole: s?.role ?? "operator",
      action: "issue_deleted",
      summary: `deleted issue #${out.id} "${out.title}"`,
      projectId: issue?.project_id, issueId: id,
    });
    return c.json({ deleted: true, id: out.id });
  });
  // Issue #202/#338: restore a soft-deleted issue (operator/manager only — an
  // accidental delete is recoverable). Restores to its prior lane by default,
  // or to a chosen lane via ?status= (a Deleted view may offer a re-lane).
  // Release/PR references were cleared on delete and are not restored; the
  // rejected-ideas capture is never resurrected either.
  app.post("/api/issues/:id/restore", (c) => {
    const s = bearer(c);
    if (s && s.role !== "manager") return c.json({ error: "forbidden: only an operator/manager can restore" }, 403);
    const id = Number(c.req.param("id"));
    const statusParam = c.req.query("status");
    const status = statusParam && (["backlog","todo","in_progress","review","deploy","done"] as const).includes(statusParam as any) ? (statusParam as any) : undefined;
    const restored = issues.restoreDeleted(db, id, { status });
    if (!restored) return c.json({ error: "not found" }, 404);
    logActivity(db, {
      actorId: s?.userId ?? 1,
      actorEmail: s?.email ?? "admin@thecollective.com",
      actorRole: s?.role ?? "operator",
      action: "issue_restored",
      summary: `restored issue #${id} "${restored.title}"`,
      projectId: restored.project_id, issueId: id,
    });
    return c.json({ restored: true, id });
  });

  // ---------- Recurring scheduled issues (issue #321) ----------
  // A template can be marked recurring with a cadence (daily/weekly/monthly);
  // the scheduler sweep materializes a new issue from it on each due date.
  // These routes manage the recurrence configs — pausing/deleting never touches
  // already-created issues.
  app.get("/api/recurrences", (c) => c.json(issues.listRecurrences(db)));
  app.post("/api/recurrences", zValidator("json", CreateRecurrenceInput), (c) => {
    const input = c.req.valid("json");
    const rec = issues.createRecurrence(db, {
      projectId: input.projectId,
      templateId: input.templateId,
      cadence: input.cadence,
      nextRunAt: input.nextRunAt,
    }, actorFrom(bearer(c)));
    return c.json(rec, 201);
  });
  app.patch("/api/recurrences/:id", zValidator("json", UpdateRecurrenceInput), (c) => {
    const patch = c.req.valid("json");
    const updated = issues.updateRecurrence(db, Number(c.req.param("id")), patch);
    return updated ? c.json(updated) : c.json({ error: "not found" }, 404);
  });
  // Explicit pause/resume helpers (semantically clearer than a bare PATCH).
  app.post("/api/recurrences/:id/pause", (c) => {
    const r = issues.pauseRecurrence(db, Number(c.req.param("id")));
    return r ? c.json(r) : c.json({ error: "not found" }, 404);
  });
  app.post("/api/recurrences/:id/resume", (c) => {
    const r = issues.resumeRecurrence(db, Number(c.req.param("id")));
    return r ? c.json(r) : c.json({ error: "not found" }, 404);
  });
  app.delete("/api/recurrences/:id", (c) => {
    const res = issues.deleteRecurrence(db, Number(c.req.param("id")));
    if (!res.ok) return c.json({ error: "not found" }, 404);
    return c.json({ deleted: true, id: Number(c.req.param("id")) });
  });

  // ---------- Saved named board views (issue #344) ----------
  // A persisted filter preset. Views are additive metadata only — saving,
  // applying, renaming, or deleting a view never mutates issues, labels,
  // templates, or any other board state; they only encode filter state.
  app.get("/api/views", (c) => {
    const projectId = c.req.query("projectId");
    return c.json(issues.listViews(db, projectId != null ? Number(projectId) : undefined));
  });
  app.post("/api/views", zValidator("json", CreateViewInput), (c) => {
    const input = c.req.valid("json");
    const res = issues.createView(db, {
      projectId: input.projectId,
      name: input.name,
      viewSpec: input.viewSpec,
    });
    if (!res.ok) return c.json({ error: res.error, code: res.code }, res.code === "duplicate_name" ? 409 : 400);
    return c.json(res.view, 201);
  });
  app.patch("/api/views/:id", zValidator("json", UpdateViewInput), (c) => {
    const patch = c.req.valid("json");
    if (patch.name == null) return c.json({ error: "name is required" }, 400);
    const res = issues.renameView(db, Number(c.req.param("id")), patch.name);
    if (!res.ok) return c.json({ error: res.error, code: res.code }, res.code === "duplicate_name" ? 409 : 400);
    return c.json(res.view);
  });
  app.delete("/api/views/:id", (c) => {
    const res = issues.deleteView(db, Number(c.req.param("id")));
    if (!res.ok) return c.json({ error: "not found" }, 404);
    return c.json({ deleted: true, id: Number(c.req.param("id")) });
  });

  // ---------- Architect-feature suggestions (issue #171) ----------
  // The human operator clicks the "Architect features" button in the top bar;
  // this iterates over EVERY project and enqueues a feature-suggestion request
  // for the architect to fill in. Each request is created directly in the
  // backlog lane (tagged architect-feature), which the architect then completes
  // after checking the three sources of truth for duplicates: the merged
  // feat-commit feed (list_merged_feats), the rejected-ideas registry
  // (list_rejected_ideas), and the project's open backlog. Backlog items can
  // only be moved to todo by the human operator (canEditStatus), so the
  // architect's suggestions stay parked until the human decides to set one in
  // motion. Repeated clicks never duplicate a request that is already open (not
  // done) for the same project.
  const ARCHITECT_FEATURE_LABEL = "architect-feature";
  app.post("/api/architect-features", (c) => {
    const projectsList = projects.listProjects(db);
    const created: { projectId: number; projectName: string; issueId: number; title: string }[] = [];
    const skipped: { projectId: number; projectName: string; reason: string }[] = [];
    const errors: { projectId: number; projectName: string; error: string }[] = [];
    for (const p of projectsList) {
      // Per-project error isolation (spec: one project's failure must not abort
      // the whole run) — a failure for a single project is reported and we keep
      // going, so the operator still gets suggestions for the healthy projects.
      try {
        const existing = issues.listIssues(db, { projectId: p.id, label: ARCHITECT_FEATURE_LABEL })
          .find((i) => i.status !== "done");
        if (existing) {
          skipped.push({ projectId: p.id, projectName: p.name, reason: "an architect-feature request is already open (issue #" + existing.id + ")" });
          continue;
        }
        const title = "Suggest a new feature or improvement for " + p.name;
        const description =
          "The architect should propose a new feature or improvement for the project \"" + p.name + "\".\n" +
          "Before suggesting anything, the architect MUST consult three sources of truth and check for " +
          "duplicates, in this order: (1) the merged feat-commit feed (list_merged_feats, projectId=" + p.id + ") " +
          "to see which features have already been implemented/shipped on the project's main branch; " +
          "(2) the rejected-ideas registry (list_rejected_ideas, projectId=" + p.id + ") to see ideas that were " +
          "rejected before (even when their describing issue was deleted); (3) the project's open backlog, so no " +
          "duplicate features or bugfixes are suggested. Never suggest a feature that already exists in the git log " +
          "(list_merged_feats), was previously rejected (list_rejected_ideas), or is already tracked in the backlog; " +
          "if a related idea was rejected before, note that prior rejection. Then write the suggestion into this " +
          "issue (title + description) via update_issue. " +
          "Leave it in the backlog — the human operator decides whether to move it to the todo column.";
        const issue = issues.createIssue(db, {
          projectId: p.id, title, description, status: "backlog", labels: [ARCHITECT_FEATURE_LABEL], priority: "low",
        });
        created.push({ projectId: p.id, projectName: p.name, issueId: issue.id, title: issue.title });
      } catch (e) {
        errors.push({ projectId: p.id, projectName: p.name, error: e instanceof Error ? e.message : String(e) });
      }
    }
    emitBoard({ type: "board.changed", reason: "issue.created", issueId: undefined, projectId: undefined, timestamp: Date.now() });
    return c.json({ created, skipped, errors }, 201);
  });

  // ---------- Feature requests (issue #63) ----------
  // Public intake (no auth): a visitor picks a project + types a feature
  // description; we create a real board issue in todo on that project,
  // unassigned, so the architect's deterministic peek treats it as pending
  // work and specs it (no new tooling — pure intake).
  const FeatureRequestInput = z.object({
    projectId: z.number(),
    description: z.string().min(1),
    requesterName: z.string().optional(),
    requesterEmail: z.string().optional(),
    company: z.string().optional(), // honeypot: hidden field bots fill, humans never see
  });
  // Simple in-memory per-IP throttle (spec: N submissions / minute) so the
  // public endpoint can't be spammed into flooding the board. Per-instance so
  // tests stay isolated.
  const FEATURE_REQUEST_MAX = 5;
  const FEATURE_REQUEST_WINDOW_MS = 60_000;
  const featureRequestHits = new Map<string, number[]>();
  const featureRequestKey = (c: Context): string =>
    c.req.header("x-forwarded-for")?.split(",")[0]?.trim() || c.req.header("x-real-ip") || "local";
  const featureRequestThrottled = (c: Context): boolean => {
    const key = featureRequestKey(c);
    const now = Date.now();
    const hits = (featureRequestHits.get(key) ?? []).filter((t) => now - t < FEATURE_REQUEST_WINDOW_MS);
    if (hits.length >= FEATURE_REQUEST_MAX) {
      featureRequestHits.set(key, hits);
      return true;
    }
    hits.push(now);
    featureRequestHits.set(key, hits);
    return false;
  };

  app.post("/api/feature-requests", zValidator("json", FeatureRequestInput), (c) => {
    const input = c.req.valid("json");
    // Honeypot: a real human never sees this field, so a filled value = bot.
    if (input.company) {
      return c.json({ error: "invalid submission" }, 422);
    }
    if (featureRequestThrottled(c)) {
      return c.json({ error: "too many requests — please wait a minute and try again", retryInMs: FEATURE_REQUEST_WINDOW_MS }, 429);
    }
    const project = projects.getProject(db, input.projectId);
    if (!project) return c.json({ error: "unknown project", projectId: input.projectId }, 422);
    const description = input.description.trim();
    if (description.length < 20) {
      return c.json({ error: "feature description too short — please add at least 20 characters" }, 422);
    }
    const attribution = input.requesterEmail
      ? (input.requesterName ? input.requesterName + " <" + input.requesterEmail + ">" : input.requesterEmail)
      : (input.requesterName ?? "");
    const prefix =
      "## Feature request\n" +
      (attribution ? "**Requested by:** " + attribution + "\n" : "") +
      "**Submitted via:** public feature-request form\n\n";
    const issue = issues.createIssue(db, {
      projectId: project.id,
      title: "Feature request: " + description.split(/\n/)[0].slice(0, 80),
      description: prefix + description,
      priority: "medium",
      // assigneeId: undefined -> unassigned, so the architect specs it
    });
    logActivity(db, {
      actorId: 1, actorEmail: "admin@thecollective.com", actorRole: "support",
      action: "feature_request", summary: "created feature request issue #" + issue.id + " on " + project.name,
    });
    return c.json({ id: issue.id, projectId: project.id, title: issue.title, url: "/board?projectId=" + project.id }, 201);
  });

  // ---------- Releases (Spec 06) ----------
  // The web UI has no login; if a Bearer session IS presented, the caller's role
  // must hold the releases cap for mutating/deploying actions.
  function requireRelease(c: Context, cap: "releases.create" | "releases.update" | "releases.deploy"): Response | null {
    const s = bearer(c);
    if (s && !can(s.role, cap)) {
      return c.json({ error: "forbidden: role " + s.role + " requires " + cap }, 403);
    }
    return null;
  }

  app.get("/api/releases", (c) => c.json(releases.listReleases(db, {
    projectId: c.req.query("projectId") ? Number(c.req.query("projectId")) : undefined,
    status: (c.req.query("status") ?? undefined) as any,
  })));
  app.get("/api/releases/:id", (c) => {
    const r = releases.getRelease(db, Number(c.req.param("id")));
    if (!r) return c.json({ error: "not found" }, 404);
    return c.json({ release: r, issues: releases.releaseIssues(db, r.id), readiness: releases.releaseReadiness(db, r.id) });
  });
  // Auto-generated release changelog (issue #190): merged PRs for the release's
  // issues compiled into markdown, grouped by conventional-commit type. The
  // .md variant is the downloadable CHANGELOG.md; both derive deterministically
  // from the merged-PR data (no manual entry).
  async function releaseChangelog(releaseId: number) {
    const r = releases.getRelease(db, releaseId);
    if (!r) return null;
    const { entries, fetched, errors } = await releases.releaseChangelogEntries(db, releaseId, gitWorkspace);
    const markdown = releases.buildChangelogMarkdown({
      releaseName: r.name, releaseDescription: r.description, entries,
    });
    return { release: r, entries, markdown, fetched, errors };
  }
  app.get("/api/releases/:id/changelog", async (c) => {
    const out = await releaseChangelog(Number(c.req.param("id")));
    if (!out) return c.json({ error: "not found" }, 404);
    return c.json(out);
  });
  app.get("/api/releases/:id/changelog.md", async (c) => {
    const out = await releaseChangelog(Number(c.req.param("id")));
    if (!out) return c.json({ error: "not found" }, 404);
    c.header("Content-Type", "text/markdown; charset=utf-8");
    c.header("Content-Disposition", `attachment; filename="CHANGELOG.md"`);
    return c.body(out.markdown);
  });
  app.post("/api/releases", zValidator("json", CreateReleaseInput), (c) => {
    const denied = requireRelease(c, "releases.create");
    if (denied) return denied;
    return c.json(releases.createRelease(db, c.req.valid("json")), 201);
  });
  app.patch("/api/releases/:id", zValidator("json", UpdateReleaseInput), (c) => {
    const denied = requireRelease(c, "releases.update");
    if (denied) return denied;
    const out = releases.updateRelease(db, Number(c.req.param("id")), c.req.valid("json"));
    return out ? c.json(out) : c.json({ error: "not found" }, 404);
  });
  app.post("/api/releases/:id/deploy", async (c) => {
    const denied = requireRelease(c, "releases.deploy");
    if (denied) return denied;
    const id = Number(c.req.param("id"));
    if (!releases.getRelease(db, id)) return c.json({ error: "not found" }, 404);
    // CI gate: when a git host + the release's projects have repos, check the
    // default branch is green (latest merged PR / main commit status). Without
    // a host we assume CI is green and gate purely on issue statuses.
    let ciGreen = true;
    const host = gitHostFromEnv();
    const releaseIssueIds = releases.releaseIssues(db, id).map((i) => i.id);
    const repos = [...new Set(
      releaseIssueIds
        .map((iid) => db.get<{ git_repo: string | null }>("SELECT p.git_repo FROM projects p JOIN issues i2 ON i2.project_id = p.id WHERE i2.id = ?", iid)?.git_repo)
        .filter((r): r is string => !!r),
    )];
    if (host && gitWorkspace && repos.length > 0) {
      try {
        for (const repo of repos) {
          const [owner, name] = repo.split("/", 2);
          if (!owner || !name) continue;
          const prs = await gitWorkspace.listPrs({ owner, repo: name, state: "all" });
          const merged = prs.filter((p) => p.state === "merged").sort((a, b) => b.number - a.number)[0];
          if (merged) {
            const st = await gitWorkspace.getPrStatus({ owner, repo: name, prNumber: merged.number });
            if (st.state !== "success") ciGreen = false;
          }
        }
      } catch {
        // CI check is best-effort; readiness still gates on issue statuses.
      }
    }
    try {
      return c.json(releases.triggerDeploy(db, id, { ciGreen }), 200);
    } catch (e) {
      return c.json({ error: e instanceof Error ? e.message : String(e) }, 409);
    }
  });

  // ---------- Chat ----------
  app.get("/api/channels", (c) => c.json(chat.listChannels(db)));
  app.post("/api/channels", zValidator("json", CreateChannelInput), (c) => {
    const { name, kind } = c.req.valid("json");
    return c.json(chat.createChannel(db, name, kind), 201);
  });
  app.get("/api/channels/:id/messages", (c) => c.json(chat.listMessagesWithAuthors(db, Number(c.req.param("id")))));
  app.post("/api/messages", zValidator("json", CreateMessageInput), (c) => {
    const { channelId, body, threadRootId } = c.req.valid("json");
    const msg = chat.postMessage(db, { channelId, body, authorId: 1, threadRootId });
    const author = db.get<{ name: string }>("SELECT name FROM users WHERE id = 1")?.name ?? "unknown";
    return c.json({ ...msg, author }, 201);
  });

  // ---------- Agent interface: identity sessions + tools ----------
  app.post("/api/agent/session", zValidator("json", z.object({ identity: z.string().min(1) })), (c) => {
    const { identity } = c.req.valid("json");
    const user = db.get<{ id: number; name: string; email: string | null; role: string; kind: string }>(
      "SELECT * FROM users WHERE email = ? OR name = ?", identity, identity,
    );
    if (!user) return c.json({ error: "unknown identity: " + identity }, 404);
    const role = user.role as Role;
    const now = Date.now();
    // housekeeping: drop expired sessions (in-memory + persisted) on every connect
    pruneSessions(now);
    expireStaleSessions(db, sessionTtlMs, now);
    // Concurrency gate: count LIVE sessions (tokens this API process handed out and
    // has not seen ended), not persisted rows — persisted 'active' rows linger for a
    // crashed agent until the TTL and would otherwise block new runs for up to 24h.
    // pruneSessions() above already drops TTL-expired tokens from the map.
    //
    // Two gates, checked in order:
    //   0. Per-IDENTITY gate (always on): one agent = one individual = one active
    //      session. An identity can never run two tasks at once; to scale, provision
    //      MORE distinct agents (new user + persona), not a second session for the
    //      same one.
    //   1. Per-endpoint cap (MAX_ACTIVE_PER_ENDPOINT, default 1): N personas may
    //      share one resolved endpoint (llama-swap multiplexes devon + archi, the
    //      mac-mini hosts both juniors), then the next connect is 409'd. No global
    //      cap — every persona counts, including coordination roles.
    // Per-identity gate — supersede-or-wait (deterministic, persisted):
    //   - If this persona is demonstrably WORKING (a live session with a fresh
    //     last_seen, in memory OR persisted) -> 409: wait. Never let a fresh
    //     connect kill ongoing work.
    //   - If its previous session is stale/dead -> supersede: end it and start
    //     fresh. Latest connect wins per persona; no timer is the source of truth.
    const identityWorking =
      [...SESSIONS.values()].some((s) => (s.email === user.email || s.name === user.name) && now - s.lastSeen < maxAgentIdleMs) ||
      (db.get<{ last_seen_at: number | null }>(
        "SELECT last_seen_at FROM sessions WHERE identity = ? AND status='active' ORDER BY id DESC LIMIT 1", identity,
      )?.last_seen_at ?? 0) >= now - maxAgentIdleMs;
    if (identityWorking) {
      const live = [...SESSIONS.values()].find((s) => s.email === user.email || s.name === user.name);
      return c.json({
        error: "identity busy: " + user.name + " is already working",
        identity, activeSince: live?.startedAt ?? now,
        hint: "the Collective will not double-launch a working persona — wait for " + user.name + " to finish and retry",
      }, 409);
    }
    // stale/dead: supersede any lingering session rows + in-memory entries
    endSessionsForIdentity(db, identity, now);
    for (const [tk, s] of [...SESSIONS]) {
      if (s.email === user.email || s.name === user.name) SESSIONS.delete(tk);
    }
    // Per-endpoint cap: N personas may share an endpoint, then the next is 409'd.
    // No global cap — capacity is per endpoint (Spec 05); scaling means adding
    // personas, not sessions. Coordination roles count too: the architect and
    // manager share llama-swap with devon up to its cap.
    // Store under the canonical host:port key so a session stored as
    // http://host:8080 and one resolved as http://host:8080/v1 count together.
    const endpoint = normalizeEndpointKey(configStore.resolveAgentConfig(db, role).base_url);
    const sameEndpoint = [...SESSIONS.values()].filter((s) => s.endpoint === endpoint).length;
    if (sameEndpoint >= maxActivePerEndpoint) {
      return c.json({
        error: "endpoint busy: another agent is active on this endpoint",
        endpoint, activeOnEndpoint: sameEndpoint, maxPerEndpoint: maxActivePerEndpoint,
        hint: "this endpoint has reached its concurrency cap — wait for a session to end (or end its session) and retry",
      }, 409);
    }
    const token = randomUUID();
    SESSIONS.set(token, { userId: user.id, role, email: user.email, name: user.name, startedAt: now, lastSeen: now, endpoint });
    startSession(db, { identity, role, token });
    logActivity(db, { actorId: user.id, actorEmail: user.email, actorRole: role, action: "session.start", summary: user.name + " connected as " + role });
    return c.json({
      token,
      identity,
      userId: user.id,
      name: user.name,
      role,
      kind: user.kind,
      systemPrompt: roleSystemPrompt(role),
      capabilities: ROLE_CAPABILITIES[role],
      tools: toolsForRole(role).map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })),
    });
  });

  app.get("/api/agent/inbox", (c) => {
    const s = bearer(c);
    if (!s) return c.json({ error: "unauthorized" }, 401);
    // Deterministic inbox — NOT the raw last-20 (that was the manager reading
    // its OWN cycle reports back to itself every run: 20/20 self-messages,
    // pure context pollution). Scope to the signal: top-level messages from
    // humans (operator/user) always, and from agents only when they
    // @-mention this agent by name. Never the agent's own messages; thread
    // replies stay discoverable via list_messages.
    const me = s.email ? db.get<{ id: number; name: string }>("SELECT id, name FROM users WHERE email = ?", s.email) : undefined;
    const params: unknown[] = [];
    let scope = "";
    if (me) {
      params.push(me.id, "@" + me.name, "@" + me.name.toLowerCase());
      scope = " AND m.author_id != ? AND (u.kind = 'human' OR m.body LIKE '%' || ? || '%' OR m.body LIKE '%' || ? || '%')";
    }
    // Time-box: the raw scoping still pulls deep history on a quiet board (all
    // 20 slots filled by weeks-old completed-task chatter -> context clutter on
    // every run). Only messages within the window count as "recent context";
    // bodies are truncated to a digest — the inbox feeds the prompt, not a
    // message archive (list_messages is the full-history path).
    const windowMs = Number(process.env.INBOX_WINDOW_MS || 24 * 60 * 60 * 1000);
    const msgs = db.query<{ id: number; channel_id: number; channel: string; author: string; body: string; created_at: number }>(
      "SELECT m.id, m.channel_id, ch.name AS channel, u.name AS author, substr(m.body, 1, 240) AS body, m.created_at FROM messages m " +
        "JOIN channels ch ON ch.id = m.channel_id JOIN users u ON u.id = m.author_id " +
        "WHERE m.thread_root_id IS NULL AND m.created_at >= ?" + scope + " ORDER BY m.created_at DESC LIMIT 20",
      Date.now() - windowMs, ...params,
    );
    // Topic filter: coordination chatter about COMPLETED tasks is noise even
    // inside the window (cycle reports, 'implemented issue #N' notices — the
    // board says they are done). A message stays if it references no issue
    // (human intent, free-form coordination) or references at least one issue
    // that is NOT done. PR references ('PR #N') deliberately don't count — they
    // name live work and their issue numbers would collide with unrelated
    // done issues.
    const doneIssueIds = new Set(issues.listIssues(db, {}).filter((i) => i.status === "done").map((i) => i.id));
    const scoped = msgs.filter((m) => {
      const refs = [...m.body.matchAll(/issue\s*#(\d+)/gi)].map((x) => Number(x[1]));
      return refs.length === 0 || refs.some((id) => !doneIssueIds.has(id));
    });
    return c.json(scoped);
  });

  app.get("/api/agent/work", async (c) => {
    const s = bearer(c);
    if (!s) return c.json({ error: "unauthorized" }, 401);
    const items = projects.getPendingWork(db, s.role, s.email ?? undefined);
    return c.json(await enrichArchitectFeatureHints(db, gitWorkspace, items));
  });

  // Deterministic work peek: resolves the identity's role and returns the pending
  // queue WITHOUT creating a session. The scheduler calls this first so the
  // run/no-run decision is made from board state alone — no slot held, no LLM
  // touched when there is nothing to do.
  app.post("/api/agent/work/peek", zValidator("json", z.object({ identity: z.string().min(1) })), async (c) => {
    const { identity } = c.req.valid("json");
    const user = db.get<{ role: string }>("SELECT role FROM users WHERE email = ? OR name = ?", identity, identity);
    if (!user) return c.json({ error: "unknown identity: " + identity }, 404);
    const items = await enrichArchitectFeatureHints(db, gitWorkspace, projects.getPendingWork(db, user.role as Role, identity));
    // Endpoint/identity busy: the scheduler skips identities whose endpoint is at
    // its concurrency cap or who are already running — launching would 409 at
    // connect. Same model as the dispatcher's pending rows.
    const resolved = configStore.resolveAgentConfig(db, user.role as Role);
    const endpointBusyKey = normalizeEndpointKey(resolved.base_url);
    const endpointBusy =
      endpointBusyKey && [...SESSIONS.values()].filter((s) => s.endpoint === endpointBusyKey).length >= maxActivePerEndpoint;
    const identityBusy =
      [...SESSIONS.values()].some((s) => (s.email === identity || s.name === identity) && Date.now() - s.lastSeen < maxAgentIdleMs) ||
      (db.get<{ last_seen_at: number | null }>(
        "SELECT last_seen_at FROM sessions WHERE identity = ? AND status='active' ORDER BY id DESC LIMIT 1", identity,
      )?.last_seen_at ?? 0) >= Date.now() - maxAgentIdleMs;
    // Change fingerprint: the scheduler skips the agent when this is unchanged
    // since the last peek — nothing new or changed in its queue -> no session, no LLM.
    return c.json({ items, fp: projects.workFingerprint(db, items), endpointBusy, identityBusy });
  });

  // Per-identity Forgejo tokens (agents act as themselves, not as the operator):
  // individual per-identity k8s Secrets are mounted as a directory
  // (FORGEJO_TOKENS_DIR, e.g. /etc/forgejo/tokens) — one file per identity
  // local-part. No identity->token map is read by app code; each identity's
  // token is its own secret file.
  const forgejoTokensDir = process.env.FORGEJO_TOKENS_DIR;
  // Deterministic per-session default repo ("owner/name") so PR tools never make
  // the model guess: the actor's claimed in_progress issue wins (execution
  // workers), else the first review-lane item for their role (coordination — the
  // API container has no git remote, so this is what lets list_prs etc. resolve
  // the repo without explicit args).
  function sessionDefaultRepo(s: Session): string | undefined {
    if (s.email || s.name) {
      const claimed = db.get<{ git_repo: string | null }>(
        "SELECT p.git_repo FROM issues i JOIN projects p ON p.id = i.project_id " +
          "WHERE i.status='in_progress' AND i.claimed_by IS NOT NULL AND (i.claimed_by = ? OR i.claimed_by = ?) " +
          "AND p.git_repo IS NOT NULL ORDER BY i.id DESC LIMIT 1",
        s.email ?? "", s.name ?? "",
      );
      if (claimed?.git_repo) return claimed.git_repo;
    }
    try {
      const work = projects.getPendingWork(db, s.role);
      const review = work.find((w) => w.kind === "review") as { repo?: string } | undefined;
      if (review?.repo) return review.repo;
    } catch { /* pending work must never break tool calls */ }
    return undefined;
  }
  function actorGit(s: Session): GitWorkspace | null {
    if (!forgejoTokensDir || !s.email) return gitWorkspace;
    try {
      const user = s.email.split("@")[0];
      const token = readFileSync(join(forgejoTokensDir, user), "utf8").trim();
      if (!token) return gitWorkspace;
      return gitOpsFromEnv(process.env, { token, defaultRepo: sessionDefaultRepo(s) });
    } catch {
      return gitWorkspace;
    }
  }

  /**
   * Architect-feature duplicate guard (issue #260): embed the project's ALREADY
   * SHIPPED feature titles (from the git host's main-branch log) directly into
   * the architect-feature work item's hint. The architect then has the merged
   * feat-commit list inline in its prompt (only the titles — the user asked for
   * titles, not bodies), so it cannot re-propose a feature the project already
   * has (e.g. adding minesweeper to Aircade when Aircade already ships it). The
   * rejected-ideas half is embedded deterministically in getPendingWork (DB);
   * this half needs git host access, so it is applied here in the API layer
   * where gitWorkspace is available. Any git failure is swallowed — the hint
   * still carries the tool-call instruction as a fallback.
   */
  async function enrichArchitectFeatureHints(
    _db: Db, git: GitWorkspace | null, items: projects.WorkItem[],
  ): Promise<projects.WorkItem[]> {
    if (!git || items.length === 0) return items;
    const out: projects.WorkItem[] = [];
    for (const item of items) {
      if (item.kind !== "issue") { out.push(item); continue; }
      const row = _db.get<{ project_id: number | null; labels: string | null }>(
        "SELECT project_id, labels FROM issues WHERE id = ?", item.id,
      );
      if (!row || row.project_id == null || !row.labels?.includes("architect-feature")) {
        out.push(item); continue;
      }
      const p = _db.get<{ git_repo: string | null }>("SELECT git_repo FROM projects WHERE id = ?", row.project_id);
      if (!p?.git_repo) { out.push(item); continue; }
      try {
        const [owner, repo] = p.git_repo.split("/", 2);
        const commits = await git.listGitLog({ owner, repo });
        // Only feat-scoped commits, and only their one-line subject (titles).
        const feats = commits
          .filter((c) => /^feat/i.test(c.message.trim()))
          .map((c) => featSubject(c.message))
          .filter((t) => t.length > 0);
        if (feats.length === 0) { out.push(item); continue; }
        out.push({
          ...item,
          hint: (item.hint ?? "") +
            "\n\nFEATURES ALREADY SHIPPED ON THIS PROJECT'S MAIN BRANCH (do NOT re-suggest any of these):\n" +
            feats.map((t) => "- " + t).join("\n"),
        });
      } catch {
        out.push(item); // git unavailable — hint's tool-call fallback still applies
      }
    }
    return out;
  }

  app.post("/api/agent/tool", zValidator("json", z.object({ name: z.string().min(1), args: z.record(z.any()).optional() })), async (c) => {
    const s = bearer(c);
    if (!s) {
      console.log("[session] tool call rejected: no live session (live=" + SESSIONS.size + ")");
      return c.json({ error: "unauthorized" }, 401);
    }
    const { name, args } = c.req.valid("json");
    // Per-role tool guard (structural): a role whose surface excludes a tool
    // cannot invoke it even by name — hiding it from the manifest alone would
    // leave a direct-call bypass for a confused agent.
    if (ROLE_TOOL_BLOCKLIST[s.role]?.has(name)) {
      return c.json({ error: `tool "${name}" is not available to role ${s.role}` }, 403);
    }
    const result = await callTool(name, args ?? {}, {
      db, actorId: s.userId, actorRole: s.role, git: actorGit(s),
      actorName: s.name, actorEmail: s.email ?? undefined,
    } satisfies ToolCtx);
    logActivity(db, { actorId: s.userId, actorEmail: s.email, actorRole: s.role, action: name, summary: summarizeTool(name, args) });
    return c.json({ name, result });
  });

  // Operator utility: clear ALL live sessions (stuck phantoms) without a restart.
  app.post("/api/admin/sessions/clear", (c) => {
    const n = SESSIONS.size;
    SESSIONS.clear();
    db.run("UPDATE sessions SET status='ended', ended_at=? WHERE status='active'", Date.now());
    console.log("[admin] cleared " + n + " live sessions");
    return c.json({ cleared: n });
  });

  // Worker heartbeat: the pi bridge pings this while waiting on a long LLM
  // generation, so a healthy-but-slow turn is never mistaken for a dead session
  // (last_seen stays fresh in memory AND persisted).
  app.post("/api/agent/heartbeat", async (c) => {
    const s = bearer(c);
    if (!s) return c.json({ error: "unauthorized" }, 401);
    s.lastSeen = Date.now();
    // Persist too: the boot sweep + connect gate read last_seen_at from the
    // row, so an in-memory-only heartbeat would let a healthy-but-slow run be
    // mistaken for dead across an API restart (self-deploy mid-turn).
    const token = c.req.header("Authorization")?.replace(/^Bearer\s+/i, "");
    if (token) touchSession(db, token);
    // Token-activity stamp (the 30-min no-tokens watchdog): the worker
    // heartbeats its session-file mtime, which pi writes on every LLM turn /
    // tool call — a real "tokens received" signal distinct from liveness.
    try {
      const body = (await c.req.json()) as { lastActivityAt?: number };
      if (token && typeof body?.lastActivityAt === "number" && body.lastActivityAt > 0) {
        setSessionActivity(db, token, body.lastActivityAt);
      }
    } catch {
      // empty/non-JSON heartbeat (older workers) — nothing to stamp
    }
    return c.json({ ok: true });
  });

  // Live session trace: the worker renders its current trace to HTML (once per
  // minute) and pushes it here so a RUNNING session's trace is viewable without
  // waiting for the run to end. Unlike /session/end, this only stores the trace
  // — the session stays active.
  app.post("/api/agent/trace", async (c) => {
    const s = bearer(c);
    if (!s) return c.json({ error: "unauthorized" }, 401);
    const token = c.req.header("Authorization")?.replace(/^Bearer\s+/i, "");
    try {
      const body = (await c.req.json()) as { trace?: string | null };
      if (token && body && typeof body.trace === "string" && body.trace.length > 0) {
        await persistSessionTrace(db, traceDir, token, body.trace);
      }
    } catch {
      return c.json({ error: "bad body" }, 400);
    }
    return c.json({ ok: true });
  });

  // Issue details for a scoped worker (the orchestrator claimed a specific item).
  app.get("/api/agent/issue/:id", async (c) => {
    const s = bearer(c);
    if (!s) return c.json({ error: "unauthorized" }, 401);
    const row = db.get<{ id: number; title: string; description: string; status: string; priority: string; project: string | null; project_id: number | null; git_repo: string | null; project_status: string | null; project_deployable: number | null; pr_number: number | null; pr_repo: string | null; ci_error: string | null; spec_branch: string | null; spec_file: string | null }>(
      "SELECT i.id, i.title, i.description, i.status, i.priority, p.name AS project, p.id AS project_id, p.git_repo, p.status AS project_status, p.deployable AS project_deployable, i.pr_number, i.pr_repo, i.ci_error, i.spec_branch, i.spec_file FROM issues i LEFT JOIN projects p ON p.id = i.project_id WHERE i.id = ?",
      Number(c.req.param("id")),
    );
    if (!row) return c.json({ error: "not found" }, 404);
    // Compact open-issue picture (id/title/status/priority only — never full
    // descriptions): the prompt carries the project context needed to spec or
    // review coherently WITHOUT dumping the whole board into the context
    // (observed: archi fell back to list_issues for exactly this info and
    // pulled a 112KB all-issues dump into its run). Backlog items are excluded
    // too: a scoped worker executing one claimed issue never needs the human
    // operator's staging lane, and on backlog-heavy projects it dwarfs the
    // signal (Aircade's archived 100-game list).
    const openIssues = row.project_id != null
      ? issues.listIssues(db, { projectId: row.project_id, excludeDone: true })
        .filter((i) => i.status !== "backlog")
        .map((i) => ({ id: i.id, title: i.title, status: i.status, priority: i.priority }))
      : [];
    // Rework feedback: when the claimed issue carries an open PR back-link,
    // surface the PR's latest formal review (verdict + written feedback) so the
    // rework worker sees EXACTLY why changes were requested. The rework prompt
    // used to point at a "Review feedback" section in the issue description that
    // is only appended when a review lands while the issue is in the review lane
    // — a rework whose verdict never appended (or whose description was later
    // rewritten) left the worker blind, and it looped hunting channels for the
    // feedback (observed on Aircade #394 / PR #91). Fetching from the git host
    // is authoritative regardless of description state. Best-effort: no git or
    // unreachable host degrades to null (the worker falls back to the PR/desc).
    let latestReview: { state: string; body: string; user: string; submittedAt: string } | null = null;
    if (row.pr_number != null && row.pr_repo && gitWorkspace) {
      try {
        const [o3, r3] = row.pr_repo.split("/", 2);
        const reviews = o3 && r3
          ? await gitWorkspace.getPrReviews({ owner: o3, repo: r3, prNumber: row.pr_number })
          : [];
        const latest = reviews[0]; // provider returns newest first
        if (latest) {
          latestReview = { state: latest.state, body: latest.body ?? "", user: latest.user ?? "", submittedAt: latest.submittedAt ?? "" };
        }
      } catch { /* git host unreachable — the worker falls back to the description/PR */ }
    }
    return c.json({
      id: row.id, title: row.title, description: row.description, status: row.status, priority: row.priority,
      project: row.project,
      projectRepo: row.git_repo,
      projectStatus: row.project_status,
      projectDeployable: row.project_deployable === 1,
      prNumber: row.pr_number, ciError: row.ci_error,
      // Issue #517: architect-authored spec-file handoff. When set, the developer
      // is dispatched onto this existing branch and skips writing the specs/ file.
      specBranch: row.spec_branch,
      specFile: row.spec_file,
      openIssues,
      latestReview,
    });
  });

  app.post("/api/agent/session/end", async (c) => {
    const auth = c.req.header("Authorization");
    const token = auth?.replace(/^Bearer\s+/i, "");
    if (token) {
      // The pi bridge attaches the rendered trace HTML for the run on shutdown
      // so a completed session's trace is queryable server-side.
      try {
        const body = (await c.req.json()) as { trace?: string | null };
        if (body && typeof body.trace === "string" && body.trace.length > 0) {
          await persistSessionTrace(db, traceDir, token, body.trace);
        }
      } catch {
        // non-JSON or empty body (e.g. curl) — nothing to store
      }
      const sess = SESSIONS.get(token) ?? sessionFromDb(token);
      SESSIONS.delete(token);
      endSessionByToken(db, token);
      if (sess) {
        logActivity(db, { actorId: sess.userId, actorEmail: sess.email, actorRole: sess.role, action: "session.end", summary: "disconnected" });
        // A session ending is NOT a state transition: in_progress stays
        // in_progress with its claim intact. If the run died before opening a
        // PR, recoverStuckClaims releases the claim and the dispatcher
        // re-dispatches the same dev to continue — review is entered ONLY by
        // open_pr (deterministic). (An earlier "session-end advance to review"
        // created PR-less ghosts in review that froze the dispatcher's
        // review-hold-off — removed.)
      }
    }
    return c.json({ ok: true });
  });

  // ---------- Dispatch (execution-role auto-launch) ----------
  // The dispatcher service polls this to decide which worker container to launch.
  // Coordination roles (manager/release) are scheduler-driven and excluded; the
  // architect stays dispatchable (review workers) alongside the execution roles.
  // result is "dispatchable work" per identity: how many open items, and the git
  // repo of the FIRST dispatchable item (from its project) so the dispatcher can
  // launch the worker into the right workspace. Falls back to a static per-identity
  // repo map in the dispatcher when no item has a project repo.
  // Reviewer reservation (deterministic, no LLM): after a REQUEST_CHANGES
  // verdict the issue returns to in_progress with reviewed_sha = the PR head
  // as-of-verdict; when the dev pushes fixes, the re-entry sweep moves it back
  // to review KEEPING reviewed_sha. Forgejo's merge gate is sticky per
  // changes-requester: only an APPROVED from the SAME reviewer who requested
  // the changes clears the block — a different architect's approval does not
  // (observed on #485 / PR #288: vitruvius approved the reworked head, but
  // Forgejo kept refusing with "There are requested changes" from archi, so
  // the merge sweep 405-looped and the ticket froze in review). The re-review
  // must therefore go back to that exact reviewer. Derive them from the git
  // host: the REQUEST_CHANGES review whose commit_id == reviewed_sha. Returns
  // null when any architect may review (fresh review, CI-red/conflict rework
  // with no REQUEST_CHANGES on the baseline, or the git host is unreachable —
  // fail open; Forgejo's own gate remains the backstop).
  async function requiredReviewerFor(issue: { pr_number: number | null; pr_repo: string | null; reviewed_sha: string | null }): Promise<string | null> {
    if (!gitWorkspace || !issue.pr_number || !issue.pr_repo || !issue.reviewed_sha) return null;
    try {
      const [o, r] = issue.pr_repo.split("/", 2);
      if (!o || !r) return null;
      const reviews = await gitWorkspace.getPrReviews({ owner: o, repo: r, prNumber: issue.pr_number });
      const baseline = reviews.find((rv) => rv.state === "REQUEST_CHANGES" && rv.commitId && rv.commitId === issue.reviewed_sha);
      const rc = baseline ?? reviews.find((rv) => rv.state === "REQUEST_CHANGES"); // fallback: newest REQUEST_CHANGES overall
      if (!rc || !rc.user) return null;
      const login = rc.user.toLowerCase();
      const match = AGENT_USERS.find((a) => a.role === "architect" &&
        (a.email.toLowerCase().startsWith(login + "@") || a.name.toLowerCase() === login));
      return match?.email ?? null;
    } catch {
      return null; // git unreachable — fail open
    }
  }

  async function dispatchableWork(identityEmail: string, role: string): Promise<{ work: number; repo: string | null; issueId: number | null; reviewPr: number | null; reworkPr: number | null; reworkPrBranch: string | null }> {
    const user = db.get<{ id: number }>("SELECT id FROM users WHERE email = ?", identityEmail);
    if (!user) return { work: 0, repo: null, issueId: null, reviewPr: null, reworkPr: null, reworkPrBranch: null };
    const candidate = (sql: string, ...params: (string | number)[]): { id: number; git_repo: string | null; pr_number?: number | null; pr_repo?: string | null } | null =>
      db.get<{ id: number; git_repo: string | null; pr_number?: number | null; pr_repo?: string | null }>(sql, ...params) ?? null;
    switch (role) {
      // Architect is BOTH a scheduler-driven spec/idea role AND the reviewer of
      // the review lane. Reviews are dispatched like implementation work: the
      // review worker gets the repo checked out (same workspace contract as a
      // dev agent) + the PR number to inspect; the only outcome is a formal
      // review comment (APPROVED / REQUEST_CHANGES). Only items with a PR
      // back-link are dispatchable — a PR-less ghost can never be reviewed and
      // is swept back to todo by the PR-less sweep. An item whose PR is ALREADY
      // formally approved is NOT review work: the merge sweep owns it (an
      // approved PR must never be re-reviewed — a fresh review could flip it to
      // REQUEST_CHANGES for no reason).
      case "architect": {
        const reviewRows = db.query<{ id: number; git_repo: string | null; pr_number: number | null; pr_repo: string | null; reviewed_sha: string | null }>(
          "SELECT i.id, COALESCE(p.git_repo, i.pr_repo) AS git_repo, i.pr_number, i.pr_repo, i.reviewed_sha FROM issues i JOIN projects p ON p.id = i.project_id " +
            "WHERE i.status='review' AND i.pr_number IS NOT NULL AND i.pr_repo IS NOT NULL AND i.claimed_by IS NULL ORDER BY i.created_at ASC",
        );
        // Skip an already-approved PR (the merge sweep owns it) and look for
        // the next review candidate — a review must only be dispatched for a PR
        // that has not yet received a formal approval. A rework-re-entered item
        // (reviewed_sha baseline set) is reserved for the architect who
        // requested the changes (see requiredReviewerFor): other architects
        // skip it and take the next fresh item, so the changes-requester's
        // APPROVED — the only one Forgejo's merge gate accepts — always lands.
        let dispatchable: { id: number; git_repo: string | null; pr_number: number | null } | null = null;
        for (const review of reviewRows) {
          const [o2, r2] = (review.pr_repo ?? "").split("/", 2);
          try {
            const st = o2 && r2 ? await gitWorkspace?.getPrStatus({ owner: o2, repo: r2, prNumber: review.pr_number! }) : undefined;
            if (st && st.reviewState === "approved") continue; // merge sweep handles it
          } catch { /* can't verify — treat as reviewable, let the review worker look */ }
          if (review.reviewed_sha) {
            const required = await requiredReviewerFor(review);
            if (required && required !== identityEmail) continue; // reserved for another architect
          }
          dispatchable = review;
          break;
        }
        return {
          work: dispatchable ? 1 : 0,
          repo: dispatchable?.git_repo ?? null,
          issueId: dispatchable?.id ?? null,
          reviewPr: dispatchable?.pr_number ?? null,
          reworkPr: null,
          reworkPrBranch: null,
        };
      }
      case "developer":
      case "marketing":
      case "documentation":
      case "junior": {
        // The deterministic pick: continue an in_progress item first (assignment
        // = ownership, so it can only be this persona's), else the highest-
        // priority todo. Pure SQL — no LLM judgment.
        const c = candidate(
          "SELECT i.id, p.git_repo, i.pr_number, i.pr_repo FROM issues i JOIN projects p ON p.id = i.project_id WHERE i.assignee_id = ? AND i.status IN ('todo','in_progress') AND p.git_repo IS NOT NULL " +
            "AND (i.spec IS NOT NULL AND i.spec != '') " +
            "ORDER BY CASE i.status WHEN 'in_progress' THEN 0 ELSE 1 END, CASE i.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END, i.created_at ASC LIMIT 1",
          user.id,
        );
        // REWORK: when the continuation item has a PR back-link, resolve the
        // PR's REAL head branch so the worker pushes fixes there (the prompt
        // uses it verbatim — no pull-ref ambiguity that previously sent pushes
        // to refs/pull/<n>/head and auto-created phantom PRs). The workspace
        // entrypoint checks the branch out; this makes the guidance concrete.
        let reworkPrBranch: string | null = null;
        if (c?.pr_number && c.pr_repo) {
          try {
            const [o2, r2] = c.pr_repo.split("/", 2);
            const pr = o2 && r2 ? await gitWorkspace?.getPr({ owner: o2, repo: r2, prNumber: c.pr_number }) : undefined;
            reworkPrBranch = pr?.head && !pr.head.startsWith("refs/pull/") ? pr.head : null;
          } catch {
            reworkPrBranch = null; // host unreachable — fall back to the prompt's git guidance
          }
        }
        return {
          // only spec'd items are dispatchable — a spec-less todo is the architect's spec work
          work: db.get<{ n: number }>("SELECT COUNT(*) AS n FROM issues WHERE assignee_id = ? AND status IN ('todo','in_progress') AND (spec IS NOT NULL AND spec != '')", user.id)?.n ?? 0,
          repo: c?.git_repo ?? null,
          issueId: c?.id ?? null,
          reviewPr: null,
          // in_progress continuation with a PR back-link = REWORK: the worker must
          // check out the PR's existing feature branch and push fixes there, never
          // open a new PR (open_pr refuses while the back-linked PR is open).
          reworkPr: c?.pr_number ?? null,
          reworkPrBranch,
        };
      }
      case "support":
        // Only unhandled reports count as dispatchable work: exclude the support
        // agent's own reports and threads that already have a reply.
        return {
          work: db.get<{ n: number }>(
            "SELECT COUNT(*) AS n FROM messages m JOIN channels c ON c.id = m.channel_id JOIN users u ON u.id = m.author_id WHERE c.name = 'support' AND m.thread_root_id IS NULL AND u.role != 'support' AND NOT EXISTS (SELECT 1 FROM messages r WHERE r.thread_root_id = m.id)",
          )?.n ?? 0,
          repo: null,
          issueId: null,
          reviewPr: null,
          reworkPr: null,
          reworkPrBranch: null,
        };
      default:
        return { work: 0, repo: null, issueId: null, reviewPr: null, reworkPr: null, reworkPrBranch: null };
    }
  }

  // Deterministic merge sweep (no LLM — the manager no longer merges): a
  // review-lane issue whose PR is OPEN and formally APPROVED (required_approvals
  // gate) can be merged — that is a completely deterministic process, decided by
  // board + git-host state, not by an agent. The policy lives in
  // maybeMergeApprovedReview (shared with review_pr, which merges immediately on
  // an APPROVED verdict); this sweep is the retry/backstop on the 60s cadence +
  // every dispatch poll. Items under an active review claim are skipped (a
  // reviewer must never race a merge); recoverStuckClaims runs first and
  // releases claims of finished workers, so an APPROVED review merges on the
  // next tick. Failed merges are logged and retried — never escalated to an LLM.
  // Deterministic rework re-entry (no LLM): a rework (REQUEST_CHANGES returned
  // the issue to in_progress with the PR back-link kept) is COMPLETE the moment
  // its PR head changes from the SHA reviewed at the verdict — the dev pushed
  // fixes to the same PR. The sweep re-enters review (same PR, claim cleared)
  // so archi re-reviews. An unchanged head stays in_progress (the rework is
  // genuinely not done — truthful board). No reviewed_sha baseline = skipped
  // (only the explicit open_pr path covers those).
  async function sweepReworkReentry(): Promise<void> {
    if (!gitWorkspace) return;
    const items = db.query<{ id: number; pr_number: number; pr_repo: string; reviewed_sha: string }>(
      "SELECT id, pr_number, pr_repo, reviewed_sha FROM issues WHERE status='in_progress' AND pr_number IS NOT NULL AND pr_repo IS NOT NULL AND reviewed_sha IS NOT NULL",
    );
    for (const it of items) {
      try {
        const [o, repo] = it.pr_repo.split("/", 2);
        const pr = await gitWorkspace.getPr({ owner: o, repo, prNumber: it.pr_number });
        if (!pr || pr.merged === true || pr.state !== "open" || !pr.headSha) continue;
        if (pr.headSha === it.reviewed_sha) continue; // nothing pushed since the verdict — rework not done
        db.run("UPDATE issues SET status='review', claimed_by=NULL, claimed_at=NULL, updated_at=? WHERE id=? AND status='in_progress'", Date.now(), it.id);
        console.log("[rework] issue " + it.id + " PR #" + it.pr_number + " head changed (" + it.reviewed_sha.slice(0, 7) + " -> " + pr.headSha.slice(0, 7) + ") — rework complete, re-entered review");
        // activity note (board truth): record WHY the lane moved (issue ref in the summary)
        const ai = db.get<{ id: number; email: string }>("SELECT id, email FROM users WHERE email='admin@thecollective.com'");
        logActivity(db, {
          actorId: ai?.id ?? 1, actorEmail: ai?.email ?? "admin@thecollective.com", action: "update_issue",
          summary: "Issue #" + it.id + " rework complete (PR #" + it.pr_number + " head updated after review) — re-entered review",
          issueId: it.id,
        });
      } catch (e) {
        console.log("[rework] re-entry check failed for issue " + it.id + " (PR #" + it.pr_number + "): " + ((e as Error).message || e));
      }
    }
  }

  // Deterministic unreviewed-PR sweep (no LLM): an in_progress issue with an
  // OPEN PR back-link but NO verdict baseline (reviewed_sha IS NULL) is NOT
  // rework — rework is only legitimate after a review demanded changes
  // (review_pr REQUEST_CHANGES and the CI-red/conflicts deterministic rejection
  // both record reviewed_sha). A NULL-baseline in_progress+PR state is a
  // phantom rework (an agent dragged the issue back to in_progress after
  // open_pr, or the verdict-baseline capture was lost): the truthful lane for
  // an UNREVIEWED PR is REVIEW, so the item re-enters review and archi
  // arbitrates. Without this, the dispatcher's rework classifier (in_progress
  // + pr back-link = REWORK) starts "rework" agents for PRs no reviewer ever
  // saw and loops them forever — observed: rex "reworked" Aircade #394 / PR
  // #91 for ~2h across 8 sessions while the PR carried zero formal reviews and
  // reviewed_sha was NULL. Guarded: claimed_by IS NULL (a live worker keeps
  // its in_progress continuation); drafts and merged/closed PRs are skipped.
  async function sweepUnreviewedRework(): Promise<void> {
    if (!gitWorkspace) return;
    const items = db.query<{ id: number; pr_number: number; pr_repo: string; reviewed_sha: string | null }>(
      "SELECT id, pr_number, pr_repo, reviewed_sha FROM issues WHERE status='in_progress' AND pr_number IS NOT NULL AND pr_repo IS NOT NULL AND reviewed_sha IS NULL AND claimed_by IS NULL",
    );
    for (const it of items) {
      try {
        const [o, repo] = it.pr_repo.split("/", 2);
        if (!o || !repo) continue;
        const pr = await gitWorkspace.getPr({ owner: o, repo, prNumber: it.pr_number });
        if (!pr || pr.state !== "open" || pr.merged === true || pr.draft === true) continue;
        db.run("UPDATE issues SET status='review', claimed_by=NULL, claimed_at=NULL, updated_at=? WHERE id=? AND status='in_progress' AND reviewed_sha IS NULL AND claimed_by IS NULL", Date.now(), it.id);
        console.log("[rework] issue " + it.id + " has an OPEN unreviewed PR #" + it.pr_number + " and no verdict baseline — returned to review (rework requires a review verdict)");
        const ai = db.get<{ id: number; email: string }>("SELECT id, email FROM users WHERE email='admin@thecollective.com'");
        logActivity(db, {
          actorId: ai?.id ?? 1, actorEmail: ai?.email ?? "admin@thecollective.com", action: "update_issue",
          summary: "Issue #" + it.id + " had an open PR #" + it.pr_number + " with no review on record — returned to review (rework cannot start without a review verdict)",
          issueId: it.id,
        });
      } catch (e) {
        console.log("[rework] unreviewed-PR check failed for issue " + it.id + " (PR #" + it.pr_number + "): " + ((e as Error).message || e));
      }
    }
  }

  async function sweepMergeableReviewItems(): Promise<void> {
    if (!gitWorkspace) return;
    const items = db.query<{ id: number; pr_number: number; pr_repo: string | null }>(
      "SELECT id, pr_number, pr_repo FROM issues WHERE status='review' AND pr_number IS NOT NULL AND pr_repo IS NOT NULL AND claimed_by IS NULL",
    );
    for (const it of items) {
      try {
        const out = await maybeMergeApprovedReview(db, gitWorkspace, { issueId: it.id });
        if (out.merged) {
          console.log("[merge] issue " + it.id + " (approved PR #" + it.pr_number + ") merged — routed to " + (out.routed?.status ?? "done"));
        } else if (out.reason === "ci-failing" || out.reason === "conflicts") {
          // Deterministic rejection (no LLM): an APPROVED PR with a RED build or
          // a head that CONFLICTS with the target branch (mergeable=false)
          // cannot merge — return the item to the implementer as REWORK, keeping
          // the PR back-link (the REWORK_PR flow checks out the PR's feature
          // branch) and recording the reason for the rework prompt. The
          // reviewed_sha baseline is the CURRENT head, so the rework re-entry
          // sweep only returns it to review once the implementer pushes a fix
          // (head change) — an unchanged head stays in_progress (truthful).
          // The ticket instruction (ci_error) carries case-specific guidance: a
          // conflicted PR names the merge+resolve step directly; a red build on
          // a possibly-stale branch tells the implementer to sync with the
          // target branch FIRST (a stale branch fails CI for reasons already
          // fixed on the target branch — observed on #178/#179, whose typecheck
          // break was repaired on main but blocked from landing by the conflict).
          const reworkNote = out.reason === "conflicts"
            ? (out.ciError ?? "")
            : (out.ciError ?? "") + "\n\nREWORK GUIDANCE: BEFORE fixing anything, sync your PR branch with the latest target branch (git fetch origin && git merge origin/main), resolve any conflicts, and rework against the updated code — a stale branch fails CI for reasons already fixed on the target branch. Work only against the latest code.";
          db.run(
            "UPDATE issues SET status='in_progress', claimed_by=NULL, claimed_at=NULL, reviewed_sha=?, ci_error=?, updated_at=? WHERE id=? AND status='review'",
            out.headSha, reworkNote, Date.now(), it.id,
          );
          console.log("[merge] issue " + it.id + " (PR #" + it.pr_number + ") " + (out.reason === "conflicts" ? "conflicts with the target branch" : "approved but CI failing") + " — returned for rework (deterministic)");
          const ai = db.get<{ id: number; email: string }>("SELECT id, email FROM users WHERE email='admin@thecollective.com'");
          logActivity(db, {
            actorId: ai?.id ?? 1, actorEmail: ai?.email ?? "admin@thecollective.com", action: "update_issue",
            summary: "Issue #" + it.id + " (PR #" + it.pr_number + ") " + (out.reason === "conflicts" ? "conflicts with the target branch" : "approved but CI build failing") + " — returned for rework (deterministic; reason attached to the rework prompt)",
            issueId: it.id,
          });
        } else if (out.reason && out.reason !== "not-approved") {
          console.log("[merge] issue " + it.id + " (PR #" + it.pr_number + ") not merged: " + out.reason);
        }
      } catch (e) {
        console.log("[merge] merge attempt failed for issue " + it.id + " (PR #" + it.pr_number + "): " + ((e as Error).message || e));
      }
    }
  }

  // Deterministic post-merge reconciliation (no LLM): a review-lane issue whose
  // PR is already merged but whose deploy-routing missed its window (manager
  // forgot issueId AND the fallback failed, or the merge happened before the
  // routing fix shipped) must still land in the deploy lane — the merge is the
  // only event that enters deploy, and it happened. Re-check the git host on
  // every dispatch poll; verified merges are routed deploy|done deterministically.
  async function reconcileMergedReviewItems(): Promise<void> {
    if (!gitWorkspace) return;
    const items = db.query<{ id: number; pr_number: number; pr_repo: string | null }>(
      "SELECT id, pr_number, pr_repo FROM issues WHERE status='review' AND pr_number IS NOT NULL AND pr_repo IS NOT NULL",
    );
    for (const it of items) {
      const [owner, repo] = (it.pr_repo ?? "").split("/", 2);
      if (!owner || !repo) continue;
      try {
        const pr = await gitWorkspace.getPr({ owner, repo, prNumber: it.pr_number });
        if (pr.merged !== true) continue;
        const proj = db.get<{ deployable: number }>(
          "SELECT p.deployable FROM projects p JOIN issues i ON i.project_id = p.id WHERE i.id = ?", it.id,
        );
        const out = issues.routeMergedIssue(db, it.id, {
          deployable: proj?.deployable === 1,
        });
        if (out) console.log("[reconcile] issue " + it.id + " (merged PR #" + it.pr_number + ") routed to " + out.status);
      } catch (e) {
        console.log("[reconcile] git lookup failed for issue " + it.id + ": " + ((e as Error).message || e));
      }
    }
  }

  // Deterministic crash recovery (no LLM): an issue left in_progress by a persona
  // that is no longer working (stale claim — session dead, no heartbeat) is moved
  // back to todo so it can be re-claimed. Runs on every dispatch poll.
  function recoverStuckClaims(now = Date.now()): void {
    const claims = db.query<{ id: number; claimed_by: string; status: string; pr_number: number | null }>(
      "SELECT id, claimed_by, status, pr_number FROM issues WHERE claimed_by IS NOT NULL AND status IN ('in_progress','review')",
    );
    for (const cl of claims) {
      const persistedAlive = (db.get<{ last_seen_at: number | null }>(
        "SELECT last_seen_at FROM sessions WHERE identity = ? AND status='active' ORDER BY id DESC LIMIT 1", cl.claimed_by,
      )?.last_seen_at ?? 0) >= now - maxAgentIdleMs;
      const memAlive = [...SESSIONS.values()].some((s) => (s.email === cl.claimed_by || s.name === cl.claimed_by) && now - s.lastSeen < maxAgentIdleMs);
      if (persistedAlive || memAlive) continue;
      // in_progress: back to todo for re-claim. review: release the claim but
      // STAY in the review lane (a dead review worker must not strand the PR;
      // the lane re-dispatches the review).
      if (cl.status === "review") {
        db.run("UPDATE issues SET claimed_by=NULL, claimed_at=NULL, updated_at=? WHERE id=? AND claimed_by=?", now, cl.id, cl.claimed_by);
        console.log("[recover] issue " + cl.id + " review claim by " + cl.claimed_by + " released (worker not alive) — re-dispatches");
      } else if (cl.pr_number != null) {
        // Rework (REQUEST_CHANGES returned the issue to in_progress with the PR
        // back-link kept): keep the lane AND the (possibly escalated) assignee —
        // just release the claim so the rework re-dispatches to the SAME PR.
        // Returning it to todo would let the rank sweep undo a junior->senior
        // escalation and the rework would start a fresh branch.
        db.run("UPDATE issues SET claimed_by=NULL, claimed_at=NULL, updated_at=? WHERE id=? AND claimed_by=?", now, cl.id, cl.claimed_by);
        console.log("[recover] issue " + cl.id + " rework claim by " + cl.claimed_by + " released (worker not alive) — stays in_progress, re-dispatches to the same PR");
      } else {
        db.run("UPDATE issues SET status='todo', claimed_by=NULL, claimed_at=NULL, updated_at=? WHERE id=?", now, cl.id);
        console.log("[recover] issue " + cl.id + " claimed by " + cl.claimed_by + " returned to todo (claim stale, persona not working)");
      }
    }
  }
  // Deterministic PR-less review sweep (no LLM): the system advances claimed
  // in_progress items to review when a session ends without a PR (archi then
  // arbitrates), and open_pr sets the pr back-link. An item sitting in review
  // WITHOUT a pr back-link is a PR-less ghost (manual lane move, or a
  // session-end advance that never produced a PR) — it can never merge, so it
  // would freeze the whole review hold-off forever (observed: #74 sat in review
  // for hours while the dispatcher held off ALL execution work). Bounce it back
  // to todo after a grace period a fresh open_pr write could still be racing;
  // the assignee is kept so the dispatcher re-claims and re-attempts.
  function sweepPrlessReview(now = Date.now()): void {
    const GHOST_GRACE_MS = 10 * 60_000;
    const ghosts = db.query<{ id: number }>(
      "SELECT id FROM issues WHERE status='review' AND (pr_number IS NULL OR pr_repo IS NULL) AND updated_at < ?",
      now - GHOST_GRACE_MS,
    );
    for (const g of ghosts) {
      db.run("UPDATE issues SET status='todo', claimed_by=NULL, claimed_at=NULL, updated_at=? WHERE id=?", now, g.id);
      console.log("[reconcile] issue " + g.id + " in review with no PR — returned to todo (PR-less ghost)");
    }
  }
  // Deterministic rank→assignee self-heal (the manager never assigns): any TODO
  // issue whose spec rank maps to a different developer is reassigned — junior →
  // junior agent, senior → senior developer. Spec writes already assign (in
  // updateIssue); this sweep corrects pre-existing mismatches (e.g. an issue
  // assigned before its spec existed, or a stale manual assignment that
  // contradicts the rank). in_progress/review are untouched (rework and
  // junior→senior escalations keep their assignee by design).
  function enforceRankAssignments(now = Date.now()): void {
    for (const r of db.query<{ id: number; spec_rank: string }>(
      "SELECT id, spec_rank FROM issues WHERE status='todo' AND spec_rank IN ('junior','senior') AND pr_number IS NULL",
    )) {
      // Senior fallback protection: a junior item held by an idle senior is a
      // legitimate fallback pick (see enforceSeniorFallback) — skip it so the
      // fallback isn't stolen back on the next poll. The pure enforcement
      // function itself still routes by rank wherever it is called directly
      // (e.g. the architect's spec write re-classifies immediately).
      if (r.spec_rank === "junior" && issues.isSeniorFallbackHold(db, r.id)) continue;
      const before = db.get<{ assignee_id: number | null }>("SELECT assignee_id FROM issues WHERE id = ?", r.id)?.assignee_id ?? null;
      const after = issues.enforceRankAssignment(db, r.id);
      if (before !== after) console.log("[rank] issue " + r.id + " (specRank " + r.spec_rank + ") reassigned " + before + " -> " + after);
    }
    // Senior fallback: idle seniors (no open work, no live session) may take
    // junior-ranked work so the queue never stalls while seniors sit idle —
    // one item at a time, released when the senior gains its own work.
    const busyEmails = new Set<string>();
    for (const u of AGENT_USERS) {
      const busy =
        [...SESSIONS.values()].some((s) => (s.email === u.email || s.name === u.name) && Date.now() - s.lastSeen < maxAgentIdleMs) ||
        (db.get<{ last_seen_at: number | null }>(
          "SELECT last_seen_at FROM sessions WHERE identity = ? AND status='active' ORDER BY id DESC LIMIT 1", u.email,
        )?.last_seen_at ?? 0) >= Date.now() - maxAgentIdleMs;
      if (busy) busyEmails.add(u.email);
    }
    const n = issues.enforceSeniorFallback(db, busyEmails);
    if (n > 0) console.log("[rank] senior fallback: " + n + " junior item(s) picked up by idle seniors");
  }
  app.get("/api/dispatch/pending", async (c) => {
    recoverStuckClaims(Date.now());
    enforceRankAssignments(Date.now());
    await sweepMergeableReviewItems();
    await sweepReworkReentry();
    await sweepUnreviewedRework();
    await reconcileMergedReviewItems();
    sweepPrlessReview(Date.now());
    const out = await Promise.all(AGENT_USERS
      .filter((u) => !COORDINATION_ROLES.has(u.role) || u.role === "architect")
      .map(async (u) => {
        const resolved = configStore.resolveAgentConfig(db, u.role);
        // Endpoint busy: another live session is on this identity's resolved
        // endpoint at the per-endpoint cap — the dispatcher should skip it
        // rather than launch a worker that will 409 immediately.
        const busyKey = normalizeEndpointKey(resolved.base_url);
        const busy = busyKey && [...SESSIONS.values()].filter((s) => s.endpoint === busyKey).length >= maxActivePerEndpoint;
        // Identity busy: THE SAME persona already has a live session — one
        // individual runs one task at a time. Consulted from persisted state too,
        // so the answer survives an API restart (a live worker under a restarted
        // API must not be double-launched).
        const persisted = db.get<{ last_seen_at: number | null; last_activity_at: number | null }>(
          "SELECT last_seen_at, last_activity_at FROM sessions WHERE identity = ? AND status='active' ORDER BY id DESC LIMIT 1", u.email,
        );
        const identityBusy =
          [...SESSIONS.values()].some((s) => (s.email === u.email || s.name === u.name) && Date.now() - s.lastSeen < maxAgentIdleMs) ||
          (persisted?.last_seen_at ?? 0) >= Date.now() - maxAgentIdleMs;
        // Stalled (30-min no-tokens watchdog): this identity has a LIVE session
        // whose last_activity_at (the worker's session-file mtime — real token
        // flow) went quiet beyond workerStallMs. The dispatcher kills the worker
        // container; its session then dies, the claim recovers, and the rotation
        // relaunches. last_seen is deliberately NOT used — heartbeats stay fresh
        // while the LLM is stuck, so liveness is a poor token signal.
        const stalled = identityBusy && persisted?.last_activity_at != null && Date.now() - persisted.last_activity_at > workerStallMs;
        // Issue #485: freshly-killed identity (operator kill / deleted ticket) —
        // held off from relaunching for the kill cooldown so the operator's
        // action sticks instead of being undone by an immediate respawn.
        const killed = recentlyKilled(db, u.email, Date.now(), killCooldownMs);
        return { identity: u.email, role: u.role, endpoint: resolved.base_url, endpointBusy: busy, identityBusy, stalled, killed, ...(await dispatchableWork(u.email, u.role)) };
      }));
    // Review backlog: while a PR-backed review item sits in the review column the
    // dispatcher must hold off launching new execution work, so the manager +
    // architect get the single agent slot to finish the review pipeline (dispatch
    // -> review -> merge) instead of being starved by back-to-back devon runs.
    // PR-less ghosts (a review item with no PR back-link) are NOT review work —
    // they can never merge, so they must not freeze the pipeline.
    const reviewBacklog = db.get<{ n: number }>(
      "SELECT COUNT(*) AS n FROM issues WHERE status = 'review' AND pr_number IS NOT NULL AND pr_repo IS NOT NULL",
    )?.n ?? 0;
    return c.json({ reviewBacklog, maxPerEndpoint: maxActivePerEndpoint, pending: out });
  });

  // Deterministic claim: the dispatcher calls this immediately BEFORE launching a
  // worker. Atomically moves the candidate todo -> in_progress and records who
  // claimed it (or refreshes the claim on a continued in_progress item). Returns
  // 409 if the issue is no longer claimable.
  app.post("/api/dispatch/claim", zValidator("json", z.object({ identity: z.string().min(1), issueId: z.number() })), async (c) => {
    const { identity, issueId } = c.req.valid("json");
    const user = db.get<{ id: number; email: string | null; role: string }>("SELECT id, email, role FROM users WHERE email = ? OR name = ?", identity, identity);
    if (!user) return c.json({ error: "unknown identity: " + identity }, 404);
    const issue = db.get<{ id: number; assignee_id: number | null; status: string; claimed_by: string | null; spec: string | null; spec_rank: string | null; pr_number: number | null; pr_repo: string | null; reviewed_sha: string | null }>(
      "SELECT id, assignee_id, status, claimed_by, spec, spec_rank, pr_number, pr_repo, reviewed_sha FROM issues WHERE id = ?", issueId,
    );
    if (!issue) return c.json({ error: "issue not found" }, 404);
    // Review lane: the architect's by ROLE, not by assignment — the issue stays
    // assigned to the implementing dev (ownership for rework dispatch) when it
    // moves to review, so an assignee-match check would deadlock the review
    // worker. Only one review run per item (claimed_by IS NULL), released by
    // recoverStuckClaims if the review worker dies.
    if (issue.status === "review") {
      if (user.role !== "architect") return c.json({ error: "only the architect claims review items" }, 403);
      if (issue.claimed_by != null) return c.json({ error: "review item already claimed" }, 409);
      // Re-review reservation (issue #485 class): a rework-re-entered item
      // (reviewed_sha baseline) may only be claimed by the architect who
      // requested the changes — Forgejo's merge gate stays blocked on their
      // REQUEST_CHANGES until THEY approve, so a different architect's APPROVED
      // would strand the PR in review (the merge sweep 405-loops). Fail-open on
      // git errors (null = any architect).
      if (issue.reviewed_sha) {
        const required = await requiredReviewerFor(issue);
        if (required && user.email !== required) {
          return c.json({ error: "review item reserved for " + required + " (the architect who requested the changes must approve the reworked PR)" }, 403);
        }
      }
      const now = Date.now();
      db.run("UPDATE issues SET claimed_by=?, claimed_at=?, updated_at=? WHERE id=? AND claimed_by IS NULL", identity, now, now, issueId);
      console.log("[dispatch] review claimed issue " + issueId + " for " + identity);
      return c.json({ ok: true, issueId, status: "review" });
    }
    if (issue.assignee_id !== user.id) return c.json({ error: "not assigned to this identity" }, 409);
    // Spec gate (deterministic): an issue WITHOUT a spec cannot move to
    // in_progress — the architect must write one first (its one-item spec
    // cycles). The dispatcher's candidate query already filters spec-less
    // items; this is the hard backstop so nothing enters in_progress without a
    // spec, no matter how it got picked. A spec rank is required too: the
    // junior/senior classification is what deterministically routes the issue
    // to its developer (junior → junior agent, senior → devon).
    if (issue.status === "todo" && (issue.spec == null || issue.spec.trim() === "" || (issue.spec_rank !== "junior" && issue.spec_rank !== "senior"))) {
      return c.json({ error: "issue " + issueId + " has no spec (or no specRank) — the architect must write both (update_issue spec=..., specRank=junior|senior) before it can move to in_progress" }, 409);
    }
    const now = Date.now();
    if (issue.status === "todo") {
      const nextPos = db.get<{ m: number | null }>("SELECT MAX(position) AS m FROM issues WHERE status='in_progress'")?.m ?? 0;
      db.run("UPDATE issues SET status='in_progress', position=?, claimed_by=?, claimed_at=?, updated_at=? WHERE id=?", nextPos + 1, identity, now, now, issueId);
      console.log("[dispatch] claimed issue " + issueId + " for " + identity);
    } else if (issue.status === "in_progress") {
      if (issue.claimed_by === identity) {
        // Continued work: refresh the claim.
        db.run("UPDATE issues SET claimed_at=?, updated_at=? WHERE id=?", now, now, issueId);
      } else if (issue.claimed_by == null) {
        // Rework (REQUEST_CHANGES) or a recovered claim: the assignee fresh-claims
        // the unclaimed in_progress item so rework dispatches to the SAME PR.
        // advanceIssueAfterReview clears the claim exactly for this path — without
        // it, a rejected rework can never be re-dispatched (409 forever).
        db.run("UPDATE issues SET claimed_by=?, claimed_at=?, updated_at=? WHERE id=? AND claimed_by IS NULL", identity, now, now, issueId);
        console.log("[dispatch] claimed rework issue " + issueId + " for " + identity);
      } else {
        return c.json({ error: "issue claimed by another identity" }, 409);
      }
    } else {
      return c.json({ error: "issue not claimable in state " + issue.status }, 409);
    }
    return c.json({ ok: true, issueId, status: "in_progress" });
  });

  // ---------- Dashboard / observability ----------
  app.get("/api/agents", (c) => c.json(listUsers(db)));
  // Live agent-roster health (issue #215): for each roster agent, the current
  // status (busy / idle / offline / cooldown) derived from the live session
  // heartbeat age + recent tool activity, plus the by-status summary and
  // per-endpoint concurrency cap utilization. Read-only — the web "Agents"
  // view polls this on the board live-refresh cadence (#242) to stay current.
  app.get("/api/agents/health", (c) => {
    const now = Date.now();
    // Heartbeat liveness: a live bridge heartbeats every ~45s, so anything
    // idle past sessionLivenessMs is dead by definition (mirrors the reap sweep).
    const offlineAfterMs = sessionLivenessMs;
    // No tool activity within this window => idle, not busy (matches the
    // dashboard's ACTIVE_WORK_IDLE_MS live-work signal).
    const idleAfterMs = Number(process.env.ACTIVE_WORK_IDLE_MS || 5 * 60 * 1000);
    // A session ended within this window => the agent is resting (cooldown).
    const cooldownMs = Number(process.env.AGENT_COOLDOWN_MS || 5 * 60 * 1000);
    // Busy detection uses the tool-action signal (the activity feed), matching the
    // dashboard's live-work "what is being worked on now" signal: a tool call
    // logs an activity entry, and that is what separates a working agent from an
    // idle one. last_activity_at (persisted) is only stamped on heartbeat, so the
    // activity feed is the authoritative recent-activity timestamp here.
    const lastActionAt = new Map<string, number>();
    for (const a of db.query<{ actor_email: string | null; created_at: number }>(
      "SELECT actor_email, created_at FROM activity ORDER BY id DESC LIMIT 500",
    )) {
      const key = a.actor_email ?? "";
      if (key && !lastActionAt.has(key)) lastActionAt.set(key, a.created_at);
    }
    const roster: AgentHealthInput[] = AGENT_USERS
      .map((u): AgentHealthInput | null => {
        const user = db.get<{ id: number; name: string; email: string | null; role: string }>(
          "SELECT id, name, email, role FROM users WHERE email = ?", u.email,
        );
        if (!user) return null;
        const role = user.role as Role;
        let endpoint: string | null = null;
        try { endpoint = normalizeEndpointKey(configStore.resolveAgentConfig(db, role).base_url); } catch { /* unresolved config */ }
        // Live session (in-memory): the source of truth for the connect gate.
        const live = [...SESSIONS.values()].find((s) => s.email === u.email || s.name === u.name);
        // Persisted signals: token activity (survives an API restart) + the most
        // recent ended session (cooldown) + a fallback last_seen for the heartbeat.
        const persisted = db.get<{ last_seen_at: number | null; last_activity_at: number | null }>(
          "SELECT last_seen_at, last_activity_at FROM sessions WHERE identity = ? AND status='active' ORDER BY id DESC LIMIT 1", u.email,
        );
        const ended = db.get<{ ended_at: number | null }>(
          "SELECT ended_at FROM sessions WHERE identity = ? AND status='ended' AND ended_at IS NOT NULL ORDER BY ended_at DESC LIMIT 1", u.email,
        );
        const task = db.get<{ id: number }>(
          "SELECT id FROM issues WHERE status='in_progress' AND claimed_by = ? ORDER BY id DESC LIMIT 1", u.email,
        );
        // Issue #485: a freshly-killed agent shows a distinct terminal indicator.
        const terminated = recentlyKilled(db, u.email, now, killCooldownMs);
        return {
          id: user.id, name: user.name, email: user.email, role,
          endpoint,
          activeLastSeen: live?.lastSeen ?? persisted?.last_seen_at ?? null,
          activeEndpoint: live?.endpoint ?? null,
          lastActivityAt: lastActionAt.get(u.email) ?? persisted?.last_activity_at ?? null,
          lastEndedAt: ended?.ended_at ?? null,
          taskIssueId: task?.id ?? null,
          terminated,
        };
      })
      .filter((x): x is AgentHealthInput => x !== null);
    return c.json(buildAgentHealth(roster, { now, offlineAfterMs, idleAfterMs, cooldownMs, maxPerEndpoint: maxActivePerEndpoint }));
  });
  // Issue #485: kill a running agent from the UI (live roster / agent
  // dashboard). Ends the identity's live session(s) — dropping the in-memory
  // session so a worker's NEXT tool call is rejected with 401 and it can no
  // longer work — AND records a kill tombstone so the dispatcher does not
  // immediately respawn the identity mid-task. Authorization mirrors the delete
  // route: the human operator (sessionless) or a manager may kill; an execution
  // role may only kill its own session (it is ending itself).
  // Issue #485: kill a running agent from the UI (live roster / agent
  // dashboard). Ends the identity's live session(s) — dropping the in-memory
  // session so a worker's NEXT tool call is rejected with 401 and it can no
  // longer work — AND records a kill tombstone so the dispatcher does not
  // immediately respawn the identity mid-task. Authorization mirrors the delete
  // route: the human operator (sessionless) or a manager may kill; an execution
  // role may only kill its own session (it is ending itself). Idempotent: killing
  // an already-terminated agent returns the current state (200), not an error.
  app.post("/api/agents/:id/kill", zValidator("json", z.object({ reason: z.string().optional() })), (c) => {
    const s = bearer(c);
    const id = Number(c.req.param("id"));
    const { reason } = c.req.valid("json");
    const user = db.get<{ id: number; name: string; email: string | null; role: string }>(
      "SELECT id, name, email, role FROM users WHERE id = ?", id,
    );
    if (!user) return c.json({ error: "unknown agent id: " + id }, 404);
    const identity = user.email ?? user.name;
    // Authorization: operator (sessionless) / manager always. An execution role
    // (developer/junior) may only kill its OWN session (the worker ending itself
    // — not a cross-identity kill). Everything else is refused.
    const isManager = s?.role === "manager";
    const isSelf = s != null && (s.email === identity || s.name === identity);
    if (s && !isManager && !isSelf) {
      return c.json({ error: "forbidden: only an operator/manager can kill an agent" }, 403);
    }
    const now = Date.now();
    // 1. Drop the in-memory live session(s) so the worker's next tool call 401s.
    let liveEnded = 0;
    for (const [token, sess] of [...SESSIONS]) {
      if (sess.email === identity || sess.name === identity) {
        SESSIONS.delete(token);
        liveEnded++;
      }
    }
    // 2. End the persisted active session rows (survives an API restart).
    const persisted = endIdentitySessions(db, identity, now);
    // 3. Record the kill tombstone so the dispatcher holds off respawning.
    recordKill(db, identity, now, reason ?? "operator_kill");
    pruneStaleKills(db, now);
    console.log("[kill] " + identity + " (" + (liveEnded + persisted.ended) + " session(s) ended)" + (reason ? " — " + reason : ""));
    return c.json({ killed: true, id, identity, liveSessionsEnded: liveEnded, persistedSessionsEnded: persisted.ended });
  });
  // Team analytics (issue #223): historical metrics — cycle time, throughput,
  // and agent workload — computed from the issue/activity store. Read-only and
  // complementary to the live roster health snapshot (#215). `days` selects the
  // rolling window (default 30); the throughput trend is bucketed daily.
  app.get("/api/analytics", (c) => {
    const days = Math.max(1, Number(c.req.query("days") ?? 30) || 30);
    const now = Date.now();
    const windowStartMs = now - days * 24 * 3600 * 1000;
    const window: AnalyticsWindow = { now, windowStartMs, bucketMs: 24 * 3600 * 1000 };
    const issueRows = db.query<{
      id: number; title: string; project_id: number | null; status: string;
      assignee_id: number | null; claimed_by: string | null; claimed_at: number | null;
      created_at: number; updated_at: number;
    }>(
      "SELECT id, title, project_id, status, assignee_id, claimed_by, claimed_at, created_at, updated_at FROM issues WHERE deleted_at IS NULL",
    );
    const issues: IssueMetric[] = issueRows.map((r) => ({
      id: r.id, title: r.title, projectId: r.project_id, status: r.status,
      assigneeId: r.assignee_id, claimedBy: r.claimed_by, claimedAt: r.claimed_at,
      createdAt: r.created_at, updatedAt: r.updated_at,
    }));
    const activityRows = db.query<{ issue_id: number | null; action: string; summary: string; created_at: number; actor_email: string | null }>(
      "SELECT issue_id, action, summary, created_at, actor_email FROM activity",
    );
    const activity: ActivityMetric[] = activityRows.map((a) => ({
      issueId: a.issue_id, action: a.action, summary: a.summary, createdAt: a.created_at, actorEmail: a.actor_email,
    }));
    const agents: AgentMetric[] = AGENT_USERS
      .map((u) => {
        const user = db.get<{ id: number; name: string; email: string | null }>(
          "SELECT id, name, email FROM users WHERE email = ?", u.email,
        );
        return user ? { id: user.id, name: user.name, email: user.email } : null;
      })
      .filter((x): x is AgentMetric => x !== null);
    return c.json(buildAnalytics({ issues, activity, agents, window }));
  });
  // Issue #389: issue watchers / subscription. A user (or agent) can follow a
  // specific issue; these endpoints add/remove/list watchers and serve the
  // personal "Following" view. Pure additive metadata — never mutates the
  // issue, the board, or the existing activity feed.
  app.get("/api/following", (c) => {
    const userId = Number(c.req.query("userId"));
    if (!Number.isFinite(userId) || userId < 1) return c.json({ error: "userId required" }, 400);
    const watched = issues.listWatchedIssueIds(db, userId);
    const activity = db.query<{ id: number; issue_id: number | null; action: string; summary: string; actor_role: string | null; actor_email: string | null; created_at: number }>(
      "SELECT id, issue_id, action, summary, actor_role, actor_email, created_at FROM activity ORDER BY id DESC",
    );
    return c.json({ userId, entries: issues.aggregateFollowing(db, userId, watched, activity) });
  });
  app.get("/api/issues/:id/watchers", (c) => c.json(issues.listWatcherUserIds(db, Number(c.req.param("id")))));
  app.get("/api/issues/:id/watching", (c) => {
    const userId = Number(c.req.query("userId"));
    const id = Number(c.req.param("id"));
    return c.json({ watching: Number.isFinite(userId) && userId > 0 && issues.isWatching(db, id, userId) });
  });
  app.post("/api/issues/:id/watch", zValidator("json", WatchInput), (c) => {
    const { userId } = c.req.valid("json");
    const id = Number(c.req.param("id"));
    if (!issues.getIssue(db, id)) return c.json({ error: "not found" }, 404);
    // addWatcher is a no-op on a duplicate, but the caller is still watching —
    // report the resolved watching state, not whether a row was newly created.
    issues.addWatcher(db, id, userId, actorFrom(bearer(c)));
    return c.json({ watching: issues.isWatching(db, id, userId) });
  });
  app.post("/api/issues/:id/unwatch", zValidator("json", WatchInput), (c) => {
    const { userId } = c.req.valid("json");
    const id = Number(c.req.param("id"));
    return c.json({ watching: !issues.removeWatcher(db, id, userId, actorFrom(bearer(c))) });
  });

  app.get("/api/activity", (c) => c.json(listActivity(db, { limit: Number(c.req.query("limit") ?? 50) })));
  // Per-project changelog (issue #197): the same append-only activity feed filtered
  // to one project, so anyone can answer "what shipped / what changed here and who
  // did it". Read-only — no write surface.
  app.get("/api/projects/:id/activity", (c) => {
    const pid = Number(c.req.param("id"));
    const p = projects.getProject(db, pid);
    if (!p) return c.json({ error: "not found" }, 404);
    const entries = listActivity(db, { projectId: pid, limit: Number(c.req.query("limit") ?? 200) });
    return c.json({ projectId: pid, project: p.name, entries });
  });
  app.get("/api/sessions", (c) => c.json(listSessions(db, Number(c.req.query("limit") ?? 30), c.req.query("active") === "1")));
  // Read a completed session's recorded pi trace for rendering in the dashboard's
  // session audit section. Returns the trace HTML (or a clean no-trace state).
  app.get("/api/sessions/:id/trace", async (c) => {
    const id = Number(c.req.param("id"));
    const row = db.get<{ identity: string; role: string; status: string; started_at: number; ended_at: number | null }>(
      "SELECT identity, role, status, started_at, ended_at FROM sessions WHERE id = ?", id,
    );
    if (!row) return c.json({ error: "session not found" }, 404);
    // Disk first; the DB body is only the legacy fallback until migrated.
    let trace: string | null = null;
    try {
      trace = await readTraceFile(traceDir, id);
    } catch (err) {
      console.error("[trace] disk read failed, falling back to DB:", err instanceof Error ? err.message : err);
    }
    if (trace === null) trace = getSessionTrace(db, id);
    return c.json({
      sessionId: id,
      identity: row.identity,
      role: row.role,
      status: row.status,
      startedAt: row.started_at,
      endedAt: row.ended_at,
      hasTrace: trace !== null,
      trace,
    });
  });
  app.get("/api/dashboard", (c) => {
    const counts = getCounts(db);
    const activeSessions = listSessions(db, 30, true);
    const recentActivity = listActivity(db, 30);
    const recentMessages = db.query<{ id: number; channel: string; author: string; body: string; created_at: number }>(
      "SELECT m.id, ch.name AS channel, u.name AS author, m.body, m.created_at FROM messages m JOIN channels ch ON ch.id=m.channel_id JOIN users u ON u.id=m.author_id ORDER BY m.created_at DESC LIMIT 12",
    );
    const pendingWork = (ROLES as Role[]).map((role) => ({ role, count: projects.getPendingWork(db, role).length }));
    // Live work: for each active session, the agent's MOST RECENT tool action and
    // how long ago it happened — the dashboard's "what is being worked on now" signal.
    // A session that has not acted for > ACTIVE_WORK_IDLE_MS is flagged as idle.
    const idleMs = Number(process.env.ACTIVE_WORK_IDLE_MS || 5 * 60 * 1000);
    const now = Date.now();
    const lastActionByActor = new Map<string, { action: string; summary: string; created_at: number }>();
    for (const a of db.query<{ actor_email: string | null; action: string; summary: string; created_at: number }>(
      "SELECT actor_email, action, summary, created_at FROM activity ORDER BY id DESC LIMIT 500",
    )) {
      const key = a.actor_email ?? "";
      if (key && !lastActionByActor.has(key)) lastActionByActor.set(key, a);
    }
    const liveWork = [...new Map(
      // dedupe by identity, keeping the freshest session (restart zombies already
      // swept at boot; this guards against any mid-run duplicate rows)
      activeSessions.map((s) => {
        const last = lastActionByActor.get(s.identity) ?? lastActionByActor.get(s.identity.split("@")[0] + "@thecollective.com");
        const lastAt = last?.created_at ?? s.started_at;
        const idle = now - lastAt >= idleMs;
        return [
          s.identity,
          {
            identity: s.identity,
            role: s.role,
            startedAt: s.started_at,
            lastAction: last?.action ?? null,
            lastSummary: last?.summary ?? null,
            lastActivityAt: last?.created_at ?? null,
            idle,
            secondsSinceActivity: Math.max(0, Math.round((now - lastAt) / 1000)),
          },
        ] as const;
      }),
    ).values()];
    return c.json({ counts, activeSessions, recentActivity, recentMessages, pendingWork, liveWork });
  });

  // ---------- Realtime chat ----------
  app.get("/ws/chat", upgradeWebSocket(() => {
    let unsub: (() => void) | undefined;
    return {
      onOpen(_e, ws) {
        unsub = chat.subscribeChat((ev) => {
          ws.send(JSON.stringify(ev));
        });
        ws.send(JSON.stringify({ type: "hello", service: "thecollective" }));
      },
      onClose() { unsub?.(); },
      onError(_e, ws) { ws.close(); },
    };
  }));

  // ---------- Static web UI (same-origin) ----------
  // When WEB_DIST points at the built web app, serve it with an SPA fallback
  // so the API and UI share one origin (no CORS / separate hosting needed).
  if (webDist) {
    const root = normalize(webDist);
    const MIME: Record<string, string> = {
      ".html": "text/html; charset=utf-8",
      ".js": "text/javascript",
      ".mjs": "text/javascript",
      ".css": "text/css",
      ".json": "application/json",
      ".svg": "image/svg+xml",
      ".png": "image/png",
      ".jpg": "image/jpeg",
      ".ico": "image/x-icon",
      ".woff": "font/woff",
      ".woff2": "font/woff2",
    };
    const MIME_DEFAULT = "application/octet-stream";

    app.get("*", async (c) => {
      const url = new URL(c.req.url).pathname;
      if (url.startsWith("/api/") || url.startsWith("/ws")) {
        return c.json({ error: "not found" }, 404);
      }
      const reqPath = url === "/" ? "index.html" : url.replace(/^\/+/, "");
      const filePath = join(root, reqPath);
      const safe = filePath.startsWith(root) ? filePath : join(root, "index.html");
      try {
        const body = await readFile(safe);
        // SPA cache policy: the entry (index.html) MUST revalidate — its asset
        // links change per build, and a cached index serves the OLD bundle
        // forever (users saw stale UIs after deploys). Hashed /assets/* are
        // content-addressed: immutable + long-lived.
        const isEntry = reqPath === "index.html";
        return c.body(body, 200, {
          "Content-Type": MIME[extname(safe)] ?? MIME_DEFAULT,
          "Cache-Control": isEntry ? "no-cache" : "public, max-age=31536000, immutable",
        });
      } catch {
        // SPA fallback: unknown client route -> index.html
        try {
          const body = await readFile(join(root, "index.html"));
          return c.body(body, 200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" });
        } catch {
          return c.json({ error: "web UI not built", hint: "run bun run --filter @collective/web build or set WEB_DIST" }, 503);
        }
      }
    });
  }

  return { app, websocket };
}
