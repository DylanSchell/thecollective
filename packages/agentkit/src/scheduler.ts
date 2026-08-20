import { ApiClient, type Session, type WorkItem, type InboxItem } from "./api-client.js";
import { runToolLoop } from "./tool-loop.js";
import type { LLMProvider } from "./llm.js";

/**
 * Continuous agent runtime. Runs the standard cycle (connect -> read inbox &
 * pending work -> act via tools -> end session) for a set of agent identities on
 * a fixed tick, skipping any agent that has no pending work or is inside its
 * cooldown. This is how the Collective works the backlog autonomously rather
 * than only on-demand.
 */

export interface SchedulerOptions {
  apiBase: string;
  llm: LLMProvider;
  /** Identities (emails) of the agents to run, in priority order. */
  identities: string[];
  /** Milliseconds between ticks. Default 60_000. */
  tickMs?: number;
  /** Min ms an agent must idle between successful runs. Default 120_000. */
  cooldownMs?: number;
  /**
   * Max ms an agent may skip a NON-EMPTY queue whose fingerprint is unchanged
   * before it re-checks anyway. External state (e.g. new commits on a PR under
   * review) is not visible to the SQL fingerprint, so a slow re-check keeps the
   * loop from going permanently blind on a stale queue. Default 600_000 (10 min).
   */
  forceCheckMs?: number;
  /**
   * Optional external executor. When provided, replaces the built-in tool-loop:
   * the scheduler still decides WHEN (peek fingerprint / cooldown / change gate),
   * but the actual cycle is delegated — e.g. to the standard pi bridge child,
   * which connects its own session, runs the standard agent, exports an HTML
   * trace, and ends the session. No scheduler-side session is opened in this
   * mode, so the executor's session is the one that gets traced.
   */
  executor?: (identity: string) => Promise<void>;
  /** Max tool-call turns per run. Default 8. */
  maxTurns?: number;
  /** Liveness heartbeat interval while a cycle is running. Default 30s — keeps
   *  the session's persisted last_seen fresh so slow-but-healthy turns are never
   *  superseded. */
  heartbeatMs?: number;
  /** Called each tick for observability; errors are non-fatal. */
  onTick?: (report: TickReport) => void;
}

export interface AgentRun {
  identity: string;
  /** True when the agent actually acted (had pending work and ran the loop). */
  acted: boolean;
  /** Reason for skipping when not acted. */
  skipped?: "no-work" | "cooldown" | "no-change" | "endpoint-busy" | "error";
  error?: string;
  output?: string;
}

export interface TickReport {
  tick: number;
  timestamp: number;
  runs: AgentRun[];
}

export class ContinuousAgentScheduler {
  private readonly tickMs: number;
  private readonly cooldownMs: number;
  private readonly forceCheckMs: number;
  private readonly maxTurns: number;
  private lastActedAt = new Map<string, number>();
  /** Last seen queue fingerprint per identity, so unchanged queues skip cleanly. */
  private lastPeekFp = new Map<string, string>();
  private tickCount = 0;
  private stopped = false;

  constructor(private readonly opts: SchedulerOptions) {
    this.tickMs = opts.tickMs ?? 60_000;
    this.cooldownMs = opts.cooldownMs ?? 120_000;
    this.forceCheckMs = opts.forceCheckMs ?? 600_000;
    this.maxTurns = opts.maxTurns ?? 8;
  }

  stop(): void { this.stopped = true; }

  /** Run one agent's standard cycle; returns false when it had nothing to do. */
  private async runAgent(client: ApiClient, identity: string): Promise<AgentRun> {
    // Deterministic gate: decide from board state ALONE whether this agent has
    // anything to do. peekWork is pure SQL — no session is opened, no slot is
    // held, and NO LLM call is made when the queue is empty. This is what lets
    // the scheduler back off cleanly (and not starve dispatcher workers on a
    // shared endpoint) when there is simply nothing for the role to do.
    const { items, fp, endpointBusy, identityBusy } = await client.peekWork(identity);
    if (items.length === 0) {
      return { identity, acted: false, skipped: "no-work" };
    }
    // Endpoint/identity gate (Spec 05): the API reports per-identity endpoint
    // concurrency + persona uniqueness in the peek. A busy endpoint or an
    // already-running persona would 409 at connect — skip instead of spawning a
    // doomed child. The queue fingerprint is NOT recorded, so the run is
    // retried once a slot frees.
    if (endpointBusy || identityBusy) {
      return { identity, acted: false, skipped: "endpoint-busy" };
    }
    // Change gate: if the queue's fingerprint is unchanged since the last peek
    // and the agent acted recently, do NOT open a session — nothing new or
    // changed in its queue, so no LLM call. A slow force re-check (forceCheckMs)
    // still runs so external state (e.g. new commits on a PR under review) that
    // the SQL fingerprint cannot see is eventually re-examined.
    const lastActed = this.lastActedAt.get(identity) ?? 0;
    if (this.lastPeekFp.get(identity) === fp && Date.now() - lastActed < this.forceCheckMs) {
      return { identity, acted: false, skipped: "no-change" };
    }
    this.lastPeekFp.set(identity, fp);
    // External executor mode: the scheduler only decides WHEN. The executor (e.g.
    // the pi bridge) connects its own session — so every LLM session produced by
    // the run is traced — then ends it. No scheduler-side session/slot is held.
    if (this.opts.executor) {
      await this.opts.executor(identity);
      return { identity, acted: true, output: "executor: delegated to standard agent run" };
    }
    const session = await client.connect(identity);
    try {
      const inbox = await client.inbox(session.token);
      const output = await this.act(session, inbox, items, client);
      return { identity, acted: true, output };
    } finally {
      await client.end(session.token).catch(() => undefined);
    }
  }

  /** Build the instruction and run the tool loop (or the deterministic stub path). */
  private async act(session: Session, inbox: InboxItem[], work: WorkItem[], client: ApiClient): Promise<string> {
    const instruction =
      "You are the " + session.role + " of The Collective. " +
      "Run your standard cycle now. Inbox: " + JSON.stringify(inbox) +
      ". Pending work: " + JSON.stringify(work) +
      ". Take the most useful permitted action(s) on this work, then summarize what you did.";

    // Liveness heartbeat during the whole cycle: bump the session's last_seen
    // every heartbeatMs so a long multi-turn reasoning session is never mistaken
    // for a dead one (supersede-or-wait keys off persisted last_seen, not timers).
    const hb = setInterval(() => {
      client.heartbeat(session.token).catch(() => undefined);
    }, this.opts.heartbeatMs ?? 30_000);
    try {
      if (this.opts.llm.stub) {
        // Deterministic demo path: report the pending work to the first channel.
        let firstId = 1;
        try {
          const chans = await client.executeTool(session.token, "list_channels", {});
          const arr = JSON.parse(chans.result);
          if (Array.isArray(arr) && arr.length > 0) firstId = arr[0].id;
        } catch { /* ignore */ }
        const body = session.name + " (" + session.role + ") found " + work.length + " pending item(s): " +
          work.map((w) => w.kind + "#" + w.id + " " + w.title).join("; ") + ". No action taken (stub).";
        await client.executeTool(session.token, "post_message", { channelId: firstId, body });
        return body;
      }

      const execute = async (name: string, args: Record<string, unknown>) => {
        const r = await client.executeTool(session.token, name, args);
        return r.result;
      };
      return await runToolLoop({
        llm: this.opts.llm,
        system: session.systemPrompt,
        instruction,
        tools: session.tools,
        execute,
        maxTurns: this.maxTurns,
      });
    } finally {
      clearInterval(hb);
    }
  }

  /** Run a single tick over all identities; returns the per-agent report. */
  async tick(): Promise<TickReport> {
    this.tickCount += 1;
    const client = new ApiClient(this.opts.apiBase);
    const runs: AgentRun[] = [];
    for (const identity of this.opts.identities) {
      const last = this.lastActedAt.get(identity) ?? 0;
      if (Date.now() - last < this.cooldownMs) {
        runs.push({ identity, acted: false, skipped: "cooldown" });
        continue;
      }
      try {
        const run = await this.runAgent(client, identity);
        if (run.acted) this.lastActedAt.set(identity, Date.now());
        runs.push(run);
      } catch (e) {
        runs.push({ identity, acted: false, skipped: "error", error: e instanceof Error ? e.message : String(e) });
      }
    }
    const report: TickReport = { tick: this.tickCount, timestamp: Date.now(), runs };
    try { this.opts.onTick?.(report); } catch { /* observability must not break the loop */ }
    return report;
  }

  /** Run forever until stop() or a fatal signal handler calls stop(). */
  async runForever(): Promise<void> {
    while (!this.stopped) {
      await this.tick().catch((e) => console.error("[scheduler] tick failed:", e));
      await new Promise((r) => setTimeout(r, this.tickMs));
    }
  }
}
