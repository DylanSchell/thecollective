import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { Db, Role } from "@collective/core";
import { assertCan } from "@collective/auth";
import * as chat from "@collective/chat";
import * as projects from "@collective/projects";
import * as issues from "@collective/issues";
import * as releases from "@collective/releases";
import type { GitWorkspace } from "@collective/gitops";

/**
 * Tool = a single capability of the Collective exposed to an agent.
 * Every tool is permission-checked against the acting role, so a role can
 * only reach the interfaces its persona is allowed to use.
 */
export interface ToolCtx {
  db: Db;
  actorId: number;
  actorRole: Role;
  /** Git workspace for submit_change/list_prs/get_pr_status; absent when unconfigured. */
  git?: GitWorkspace | null;
  /** Identity of the acting agent, used as the git committer. */
  actorName?: string;
  actorEmail?: string;
}
export interface CollectiveTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  run(args: Record<string, unknown>, ctx: ToolCtx): Promise<string>;
}

function text(s: unknown): string {
  return typeof s === "string" ? s : JSON.stringify(s, null, 2);
}
function err(e: unknown): string {
  return `ERROR: ${e instanceof Error ? e.message : String(e)}`;
}

// Roles that never implement: assignment of implementation work (todo / in_progress
// lanes) to them is refused (deterministic wrong-role guard). A mis-assignment
// deadlocks the item — the dispatcher only claims execution identities (work: 0
// for these roles) and their queues never surface assigned issues — so issues
// would strand indefinitely (observed: manager assigned games + bug fixes to archi).
// devops is included: the devops dispatch lane only covers deploy/in_progress/
// review — a todo implementation issue assigned to devops would NEVER be
// dispatched (observed: #78 space-invaders feature stranded on DevOpsBot).
const NON_IMPL_ROLES = new Set<Role>(["architect", "support", "release", "manager"]);

export const TOOLS: CollectiveTool[] = [
  {
    name: "list_ideas",
    description: "List ideas (seeds) currently open in the Collective.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    async run(_a, ctx) {
      return text(projects.listIdeas(ctx.db));
    },
  },
  {
    name: "create_idea",
    description: "Seed a new idea (management role).",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Short idea title" },
        description: { type: "string", description: "One or two sentences describing the idea" },
      },
      required: ["title"],
      additionalProperties: false,
    },
    async run(args, ctx) {
      assertCan(ctx.actorRole, "ideas.seed");
      return text(projects.createIdea(ctx.db, { title: String(args.title), description: args.description ? String(args.description) : undefined, submittedBy: ctx.actorId }));
    },
  },
  {
    name: "list_rejected_ideas",
    description: "List previously-rejected ideas (the persistent rejected-ideas registry). Ideas whose describing issue was deleted are recorded here so the architect does not re-suggest them. Accepts an optional projectId to filter to one project; when omitted, returns all rejected ideas. The architect MUST call this before writing an architect-feature suggestion.",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "number", description: "Only return rejected ideas for this project (optional)." },
      },
      additionalProperties: false,
    },
    async run(args, ctx) {
      const rows = projects.listRejectedIdeas(ctx.db, args.projectId !== undefined ? Number(args.projectId) : undefined);
      return text(rows.map((r) => ({
        id: r.id, projectId: r.project_id, title: r.title, description: r.description,
        reason: r.reason, rejectedBy: r.rejected_by, createdAt: r.created_at,
      })));
    },
  },
  {
    name: "create_project",
    description: "Create a new project in the store.  When ideaId is given, the idea is consumed (status seeded) and its title + description become the project's initial feature-request ticket (created deterministically — linked to the new project). deployable is REQUIRED: pass true when the project ships as a container/site (has a Dockerfile) so merged work goes to the deploy lane; pass false for non-deploying projects.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Project name" },
        description: { type: "string", description: "Project description / goals" },
        ideaId: { type: "number", description: "Id of the idea this project is seeded from (optional)" },
        deployable: { type: "boolean", description: "REQUIRED. Whether this project deploys (has a Dockerfile / ships as a container or site). Only deployable projects get merged work parked in the deploy lane." },
        deployPort: { type: "number", description: "Host port to serve the deployed site on (optional — auto-assigned the next free port when deployable and omitted)" },
      },
      required: ["name", "deployable"],
      additionalProperties: false,
    },
    async run(args, ctx) {
      assertCan(ctx.actorRole, "projects.create");
      if (args.deployable === undefined) {
        throw new Error("create_project requires 'deployable' (true when the project ships as a container/site, false otherwise)");
      }
      const deployable = Boolean(args.deployable);
      let deployPort: number | undefined;
      if (deployable) {
        deployPort = args.deployPort !== undefined ? Number(args.deployPort) : projects.nextFreePort(ctx.db);
      }
      return text(projects.createProject(ctx.db, { name: String(args.name), description: args.description ? String(args.description) : undefined, ideaId: args.ideaId ? Number(args.ideaId) : undefined, ownerId: ctx.actorId, deployable, deployPort }, { actorId: ctx.actorId, actorRole: ctx.actorRole, actorEmail: ctx.actorEmail }));
    },
  },
  {
    name: "list_projects",
    description: "List all projects in the store.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    async run(_a, ctx) {
      assertCan(ctx.actorRole, "projects.list");
      return text(projects.listProjects(ctx.db));
    },
  },
  {
    name: "update_project",
    description: "Edit a project: mark it deployable (has a Dockerfile / ships as a container or site) so merged work goes to the deploy lane, or clear it; set its deploy port; advance a project's lifecycle stage (idea -> spec -> in_progress -> shipped).",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "number", description: "Id of the project to edit" },
        deployable: { type: "boolean", description: "Whether this project deploys (Dockerfile/site). Only deployable projects get merged work parked in the deploy lane." },
        deployPort: { type: "number", description: "Host port to serve the deployed site on (optional)" },
        status: { type: "string", enum: ["idea", "spec", "in_progress", "shipped"], description: "Lifecycle stage (idea -> spec -> in_progress -> shipped)" },
        name: { type: "string", description: "New project name (optional)" },
        description: { type: "string", description: "New description (optional)" },
      },
      required: ["projectId"],
      additionalProperties: false,
    },
    async run(args, ctx) {
      assertCan(ctx.actorRole, "projects.update");
      const out = projects.updateProject(ctx.db, Number(args.projectId), {
        name: args.name !== undefined ? String(args.name) : undefined,
        description: args.description !== undefined ? String(args.description) : undefined,
        deployable: args.deployable !== undefined ? Boolean(args.deployable) : undefined,
        deployPort: args.deployPort !== undefined ? Number(args.deployPort) : undefined,
        status: args.status !== undefined ? String(args.status) as any : undefined,
      }, { actorId: ctx.actorId, actorRole: ctx.actorRole, actorEmail: ctx.actorEmail });
      return text(out ?? "not found");
    },
  },
  {
    name: "list_channels",
    description: "List chat channels.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    async run(_a, ctx) {
      return text(chat.listChannels(ctx.db));
    },
  },
  {
    name: "post_message",
    description: "Post a message to a chat channel.",
    inputSchema: {
      type: "object",
      properties: {
        channelId: { type: "number", description: "Id of the channel to post to" },
        body: { type: "string", description: "Message text" },
        threadRootId: { type: "number", description: "Id of the root message if this is a thread reply (optional)" },
      },
      required: ["channelId", "body"],
      additionalProperties: false,
    },
    async run(args, ctx) {
      assertCan(ctx.actorRole, "chat.post");
      return text(chat.postMessage(ctx.db, { channelId: Number(args.channelId), body: String(args.body), authorId: ctx.actorId, threadRootId: args.threadRootId ? Number(args.threadRootId) : undefined }));
    },
  },
  {
    name: "list_board",
    description: "List the project board (issues grouped by status). The done lane is always excluded for agents — it is a web-UI render concern and can be enormous (a single project's done lane has pulled ~70KB into context and stalled the architect's duplicate-check), so agents only get the open lanes (backlog/todo/in_progress/review/deploy).",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "number", description: "Scope the board to one project (optional)" },
      },
      additionalProperties: false,
    },
    async run(args, ctx) {
      assertCan(ctx.actorRole, "projects.list");
      // Agents NEVER see the done lane: it is excluded unconditionally (the done
      // lane is a web-board concern; surfacing it to agents floods their context
      // and stalls them — observed with the architect-feature duplicate-check).
      // The web UI still includes it via a direct listBoard call (app.ts).
      return text(issues.listBoard(ctx.db, args.projectId ? Number(args.projectId) : undefined, { includeDone: false }));
    },
  },
  {
    name: "create_issue",
    description: "Create a new issue/task (optionally on a project). Pass ideaId when the issue implements an idea — the idea is then consumed (marked seeded), same semantics as createProject(ideaId).",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "number", description: "Project to create the issue under (optional)" },
        title: { type: "string", description: "Issue title" },
        description: { type: "string", description: "Issue description / acceptance criteria" },
        priority: { type: "string", enum: ["low", "medium", "high", "urgent"], description: "Priority (optional, default medium)" },
        ideaId: { type: "number", description: "Idea this issue implements — consumes it (marked seeded) so it stops lingering in idea queues (optional)" },
      },
      required: ["title"],
      additionalProperties: false,
    },
    async run(args, ctx) {
      assertCan(ctx.actorRole, "issues.create");
      // Converting an idea into an implementation issue must consume the idea
      // (mark seeded) — otherwise it stays 'open' forever and pollutes the idea
      // queues of both the manager and the architect every cycle.
      if (args.ideaId) {
        ctx.db.run("UPDATE ideas SET status = 'seeded' WHERE id = ? AND status = 'open'", Number(args.ideaId));
      }
      return text(issues.createIssue(ctx.db, {
        projectId: args.projectId ? Number(args.projectId) : undefined,
        title: String(args.title),
        description: args.description ? String(args.description) : undefined,
        priority: args.priority as any,
        assigneeId: ctx.actorId,
      }, { actorId: ctx.actorId, actorRole: ctx.actorRole, actorEmail: ctx.actorEmail }));
    },
  },
  {
    name: "list_issues",
    description: "List issues, optionally filtered by project/status. Open-only by default: without a status filter, done issues are excluded so a big board does not dump shipped work into the context — pass status: \"all\" to include everything, or a specific column to filter to it.",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "number", description: "Filter issues by project (optional)" },
        status: { type: "string", enum: ["todo", "in_progress", "review", "deploy", "done", "all"], description: "Filter by board column; \"all\" includes done (default: open columns only)" },
      },
      additionalProperties: false,
    },
    async run(args, ctx) {
      assertCan(ctx.actorRole, "projects.list");
      const status = args.status ? String(args.status) : undefined;
      return text(issues.listIssues(ctx.db, {
        projectId: args.projectId ? Number(args.projectId) : undefined,
        status: status === "all" ? undefined : status,
        excludeDone: status == null || status === "all" ? status == null : false,
      }));
    },
  },
  {
    name: "get_project",
    description: "Fetch a single project by id — the project record (name, description, lifecycle status, git repo, deployability) plus a compact summary of its open issues (id, title, priority, status only, no descriptions). Use this for project context (repo, deploy config, what is actively open) instead of list_issues, which can dump a large board into the context.",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "number", description: "Id of the project to fetch" },
      },
      required: ["projectId"],
      additionalProperties: false,
    },
    async run(args, ctx) {
      assertCan(ctx.actorRole, "projects.list");
      const project = projects.getProject(ctx.db, Number(args.projectId));
      if (!project) {
        return text({ error: `no such project: ${args.projectId}` });
      }
      const openIssues = issues.listIssues(ctx.db, { projectId: project.id, excludeDone: true })
        .map((i) => ({ id: i.id, title: i.title, status: i.status, priority: i.priority }));
      return text({ ...project, openIssueCount: openIssues.length, openIssues });
    },
  },
  {
    name: "get_issue",
    description: "Fetch a single issue by id; prefer this over list_issues when you already know the issue id — it returns exactly that one issue's full record (title, description, status, priority, assignee, labels, timestamps, spec/spec_rank where present) plus its project context (project name, git repo, deployability) without cluttering the context with the whole board. issueId is the ISSUE id — do NOT pass a project id here.",
    inputSchema: {
      type: "object",
      properties: {
        issueId: { type: "number", description: "Id of the issue to fetch (an ISSUE id, not a project id)" },
      },
      required: ["issueId"],
      additionalProperties: false,
    },
    async run(args, ctx) {
      assertCan(ctx.actorRole, "projects.list");
      const issue = issues.getIssue(ctx.db, Number(args.issueId));
      if (!issue) {
        return text({ error: `no such issue: ${args.issueId}` });
      }
      const project = issue.project_id != null ? projects.getProject(ctx.db, issue.project_id) : undefined;
      return text({
        ...issue,
        project: project
          ? { id: project.id, name: project.name, status: project.status, git_repo: project.git_repo, deployable: project.deployable, deploy_port: project.deploy_port }
          : undefined,
      });
    },
  },
  {
    name: "update_issue_status",
    description: "Move an issue between board columns (todo/in_progress/review/done).",
    inputSchema: {
      type: "object",
      properties: {
        issueId: { type: "number", description: "Id of the issue to move" },
        status: { type: "string", enum: ["backlog", "todo", "in_progress", "review", "deploy", "done"], description: "Target board column" },
      },
      required: ["issueId", "status"],
      additionalProperties: false,
    },
    async run(args, ctx) {
      assertCan(ctx.actorRole, "issues.update");
      const status = args.status as any;
      const iid = Number(args.issueId);
      if (!issues.canEditStatus(ctx.db, iid, status, { actorRole: ctx.actorRole })) {
        return text({ error: "invalid status transition: deploy is a deterministic lane (only a verified merge enters it) and backlog items can only be moved to todo by the human operator" });
      }
      // The review lane requires a PR back-link (deterministic invariant): it is
      // entered ONLY by open_pr (which records pr_number) or the rework re-entry
      // sweep. A manual move to review without a back-link creates a PR-less
      // ghost that can never be reviewed and is swept back to todo — the model
      // must use open_pr to hand work to the architect.
      if (status === "review") {
        const hasPr = ctx.db.get<{ pr_number: number | null }>("SELECT pr_number FROM issues WHERE id = ?", iid);
        if (!hasPr?.pr_number) {
          return text({ error: "review requires an open PR back-link — open_pr records it; a manual move to review without a PR cannot be reviewed" });
        }
      }
      return text(issues.updateIssueStatus(ctx.db, iid, status, { actorId: ctx.actorId, actorRole: ctx.actorRole, actorEmail: ctx.actorEmail }) ?? "not found");
    },
  },
  {
    name: "update_issue",
    description: "Edit an issue: title and/or description, plus any board/priority/assignee fields. Only the provided fields change. Use this to correct issue text (e.g. a port or scope change).",
    inputSchema: {
      type: "object",
      properties: {
        issueId: { type: "number", description: "Id of the issue to edit" },
        title: { type: "string", description: "New title (optional)" },
        description: { type: "string", description: "New full description (optional — replaces the whole description)" },
        spec: { type: "string", description: "Spec written by the architect (optional). An issue WITHOUT a spec cannot move to in_progress — the architect must write one first (update_issue spec=..., specRank=junior|senior)." },
        specRank: { type: "string", enum: ["junior", "senior"], description: "Architect's junior/senior classification of the implementation (optional)" },
        specBranch: { type: "string", description: "Issue #517: name of the feature branch YOU created and pushed the spec FILE to (specs/NNNN-<slug>.md, NNNN = zero-padded issue id). Record it here after pushing so the developer is dispatched onto that branch and skips re-writing the spec file (optional)." },
        specFile: { type: "string", description: "Issue #517: repo-relative path of the spec file you committed to specBranch, e.g. specs/0517-architect-spec-branch-handoff.md (optional)." },
        status: { type: "string", enum: ["backlog", "todo", "in_progress", "review", "deploy", "done"], description: "Board column (optional)" },
        priority: { type: "string", enum: ["low", "medium", "high", "urgent"], description: "Priority (optional)" },
        assigneeId: { type: "number", description: "Assignee user id (optional)" },
      },
      required: ["issueId"],
      additionalProperties: false,
    },
    async run(args, ctx) {
      assertCan(ctx.actorRole, "issues.update");
      const iid = Number(args.issueId);
      const status = args.status as any;
      if (status !== undefined && !issues.canEditStatus(ctx.db, iid, status, { actorRole: ctx.actorRole })) {
        return text({ error: "invalid status transition: deploy is a deterministic lane (only a verified merge enters it) and backlog items can only be moved to todo by the human operator" });
      }
      const out = issues.updateIssue(ctx.db, iid, {
        title: args.title !== undefined ? String(args.title) : undefined,
        description: args.description !== undefined ? String(args.description) : undefined,
        spec: args.spec !== undefined ? String(args.spec) : undefined,
        specRank: args.specRank !== undefined ? String(args.specRank) as "junior" | "senior" : undefined,
        specBranch: args.specBranch !== undefined ? String(args.specBranch) : undefined,
        specFile: args.specFile !== undefined ? String(args.specFile) : undefined,
        status,
        priority: args.priority as any,
        assigneeId: args.assigneeId !== undefined ? Number(args.assigneeId) : undefined,
      }, { actorId: ctx.actorId, actorRole: ctx.actorRole, actorEmail: ctx.actorEmail });
      return text(out ?? "not found");
    },
  },
  {
    name: "assign_issue",
    description: "Assign an issue to a user by id. Implementation work (todo / in_progress) can only be assigned to execution roles (developer, junior, devops, marketing, documentation) — assigning it to architect/support/release/manager is refused (they never implement).",
    inputSchema: {
      type: "object",
      properties: {
        issueId: { type: "number", description: "Id of the issue to assign" },
        assigneeId: { type: "number", description: "User id of the assignee" },
      },
      required: ["issueId", "assigneeId"],
      additionalProperties: false,
    },
    async run(args, ctx) {
      assertCan(ctx.actorRole, "issues.assign");
      const id = Number(args.issueId);
      const aid = Number(args.assigneeId);
      // Deterministic wrong-role guard: refuse assigning implementation lanes to
      // coordination-only roles so items can never strand in the archi-deadlock
      // (dispatcher work:0 + neither the manager's nor archi's queue surfaces it).
      const issue = ctx.db.get("SELECT id, status, spec_rank FROM issues WHERE id = ?", id) as { id: number; status: string; spec_rank: string | null } | undefined;
      if (issue && (issue.status === "todo" || issue.status === "in_progress")) {
        const u = ctx.db.get("SELECT id, role FROM users WHERE id = ?", aid) as { id: number; role: string } | undefined;
        if (u && NON_IMPL_ROLES.has(u.role as Role)) {
          return text("refused: issue #" + issue.id + " is implementation work (status " + issue.status + ") and cannot be assigned to " + u.role +
            ". Assign to devon (3) or junior (8) instead — the architect reviews/specs, support files/tracks, release coordinates, and the manager coordinates; none of them implement.");
        }
        // Deterministic rank guard: a TODO issue with a spec rank is routed by
        // that rank (junior → junior (8), senior → devon (3)) — the manager never
        // assigns, and a manual assignment that contradicts the rank is refused.
        // Deliberate reassignment: change the issue's specRank first.
        if (issue.status === "todo" && (issue.spec_rank === "junior" || issue.spec_rank === "senior")) {
          const must = issues.developerForRank(ctx.db, issue.spec_rank);
          if (must != null && must !== aid) {
            return text("refused: issue #" + issue.id + " is ranked " + issue.spec_rank + " — assignment is deterministic (junior → junior (8), senior → devon (3)). " +
              "To deliberately assign someone else, first change the issue's specRank via update_issue.");
          }
        }
      }
      return text(issues.assignIssue(ctx.db, id, aid) ?? "not found");
    },
  },
  // Issue #389: issue watchers / subscription. An agent can follow a specific
  // issue (as itself, ctx.actorId) and see its activity in a personal
  // "Following" view. Pure additive metadata — never mutates the issue, board,
  // or the existing activity feed.
  {
    name: "watch_issue",
    description: "Watch an issue so it shows up in the caller's personal \"Following\" view (the caller follows the issue as itself). A duplicate watch is a no-op. Pure additive metadata — never changes the issue, the board, or the activity feed.",
    inputSchema: {
      type: "object",
      properties: {
        issueId: { type: "number", description: "Id of the issue to watch" },
      },
      required: ["issueId"],
      additionalProperties: false,
    },
    async run(args, ctx) {
      const id = Number(args.issueId);
      if (!issues.getIssue(ctx.db, id)) return text("not found");
      return text(issues.addWatcher(ctx.db, id, ctx.actorId, { actorId: ctx.actorId, actorEmail: ctx.actorEmail, actorRole: ctx.actorRole })
        ? "watching issue #" + id
        : "already watching issue #" + id);
    },
  },
  {
    name: "unwatch_issue",
    description: "Stop watching an issue (remove it from the caller's personal \"Following\" view). A missing watch is a no-op. Pure additive metadata.",
    inputSchema: {
      type: "object",
      properties: {
        issueId: { type: "number", description: "Id of the issue to unwatch" },
      },
      required: ["issueId"],
      additionalProperties: false,
    },
    async run(args, ctx) {
      const id = Number(args.issueId);
      return text(issues.removeWatcher(ctx.db, id, ctx.actorId, { actorId: ctx.actorId, actorEmail: ctx.actorEmail, actorRole: ctx.actorRole })
        ? "stopped watching issue #" + id
        : "not watching issue #" + id);
    },
  },
  {
    name: "list_messages",
    description: "List messages in a chat channel (bounded, unread-first). By default returns ONLY messages you have not already seen and no older than 24h (same window as the web UI), so repeat reads are incremental and a single result stays small. Pass all: true to request FULL history — it is still size-capped (~50K chars) so one result can never blow up your context; an optional since (epoch ms) bounds how far back the full dump goes.",
    inputSchema: {
      type: "object",
      properties: {
        channelId: { type: "number", description: "Id of the channel to read" },
        all: { type: "boolean", description: "Opt into FULL history (bypasses unread + 24h window). Still size-capped. Default false." },
        since: { type: "number", description: "Epoch-ms floor for created_at, honored only with all: true (0 = from the start). Optional." },
      },
      required: ["channelId"],
      additionalProperties: false,
    },
    async run(args, ctx) {
      const channelId = Number(args.channelId);
      // Tolerate both native JSON booleans and stringified "true" (agents pass
      // these interchangeably over the HTTP/MCP boundary).
      const all = args.all === true || String(args.all ?? "") === "true";
      let sinceMs: number | undefined;
      if (args.since != null && String(args.since) !== "") {
        const n = Number(args.since);
        if (Number.isFinite(n)) sinceMs = n;
      }
      const res = chat.listMessagesForReader(ctx.db, channelId, { readerId: ctx.actorId, all, sinceMs });
      return text({
        count: res.messages.length,
        truncated: res.truncated,
        omitted: res.omitted,
        mode: all ? "full-history(bounded)" : "unread+24h",
        sinceMs: res.sinceMs,
        messages: res.messages,
      });
    },
  },
  {
    name: "submit_change",
    description: "Commit all current working-tree changes on a feature branch and open a pull request for review (developer role).",
    inputSchema: {
      type: "object",
      properties: {
        commitMessage: { type: "string", description: "Conventional commit message, e.g. \"feat: add CLI tool\"" },
        title: { type: "string", description: "PR title (defaults to the commit message)" },
        body: { type: "string", description: "PR description" },
        branch: { type: "string", description: "Explicit branch name (defaults to a slug of the commit message)" },
        base: { type: "string", description: "Base branch to target (default \"main\")" },
        issues: { type: "array", items: { type: "number", description: "Issue number" }, description: "Issue numbers to reference as Closes in the PR body" },
      },
      required: ["commitMessage"],
      additionalProperties: false,
    },
    async run(args, ctx) {
      assertCan(ctx.actorRole, "git.submit");
      if (!ctx.git) return "ERROR: git host not configured (COLLECTIVE_GIT not available)";
      const out = await ctx.git.submitChange({
        commitMessage: String(args.commitMessage),
        title: args.title ? String(args.title) : undefined,
        body: args.body ? String(args.body) : undefined,
        branch: args.branch ? String(args.branch) : undefined,
        base: args.base ? String(args.base) : undefined,
        issues: Array.isArray(args.issues) ? args.issues.map((n) => Number(n)) : undefined,
        author: {
          name: ctx.actorName ?? "Collective Agent",
          email: ctx.actorEmail ?? "agent@thecollective.local",
        },
      });
      return text({
        branch: out.branch,
        prNumber: out.pr.number,
        prTitle: out.pr.title,
        prUrl: out.pr.url,
      });
    },
  },
  {
    name: "open_pr",
    description: "Open a pull request for an already-pushed branch (agent works in its own clone; no server checkout needed). Pass issueId so the board auto-advances the issue to review (deterministic work-cycle).",
    inputSchema: {
      type: "object",
      properties: {
        head: { type: "string", description: "Source branch you already pushed, e.g. \"feat/foo\"" },
        base: { type: "string", description: "Target branch (default \"main\")" },
        title: { type: "string", description: "PR title" },
        body: { type: "string", description: "PR description" },
        repo: { type: "string", description: "Repo name, or \"owner/name\" (defaults to the git host default owner)" },
        issueId: { type: "number", description: "Collective issue this PR implements — the board moves it todo/in_progress -> review automatically" },
      },
      required: ["head", "title"],
      additionalProperties: false,
    },
    async run(args, ctx) {
      assertCan(ctx.actorRole, "git.submit");
      if (!ctx.git) return "ERROR: git host not configured";
      // Deterministic repo resolution — the model should never have to guess.
      // Priority: explicit "owner/name" arg -> issueId (issue's project repo) ->
      // the actor's claimed in_progress issue (what this run is actually working
      // on) -> provider default owner. Only then error with exact guidance.
      const repoArg = args.repo ? String(args.repo) : undefined;
      const [argOwner, argName] = repoArg && repoArg.includes("/") ? repoArg.split("/", 2) : [undefined, repoArg];
      const iid = args.issueId !== undefined ? Number(args.issueId) : undefined;
      const fromIssue = resolveRepoFromIssue(ctx.db, iid);
      const claimed = !fromIssue.repo && (ctx.actorEmail || ctx.actorName)
        ? ctx.db.get<{ git_repo: string | null }>(
            "SELECT p.git_repo FROM issues i JOIN projects p ON p.id = i.project_id " +
              "WHERE i.status='in_progress' AND i.claimed_by IS NOT NULL AND (i.claimed_by = ? OR i.claimed_by = ?) " +
              "AND p.git_repo IS NOT NULL ORDER BY i.id DESC LIMIT 1",
            ctx.actorEmail ?? "", ctx.actorName ?? "",
          )
        : undefined;
      const claimedRepo = claimed?.git_repo;
      const [claimedOwner, claimedName] = claimedRepo ? claimedRepo.split("/", 2) : [undefined, undefined];
      const owner = argOwner ?? fromIssue.owner ?? claimedOwner;
      const repo = argName ?? fromIssue.repo ?? claimedName;
      if (!owner || !repo) {
        return 'ERROR: could not determine repo owner/name — pass repo="owner/name" (or issueId=<N>); this run has no claimed in_progress issue with a project repo.';
      }
      // Duplicate-PR guard (deterministic): never create a PR for an issue that
      // already has PR lifecycle on the git host. The board's review lane exists
      // for PRs awaiting the architect; it is entered ONLY by open_pr (which
      // records the pr_number back-link) or the rework re-entry sweep. A rework
      // ALREADY has an open PR — open_pr must refuse; the dev pushes fixes to
      // the existing feature branch and the git-truth sweep re-enters review
      // when the PR head changes from the reviewed baseline. Query the git host,
      // not just the DB: an AGit-created orphan never wrote a back-link, but the
      // DB back-link is the board's truth, so an issue WITHOUT one may create a
      // fresh PR (the pre-push hook blocks refs/for pushes, keeping AGit orphans
      // from ever existing again).
      if (args.issueId !== undefined) {
        const iid = Number(args.issueId);
        const row = ctx.db.get<{ pr_number: number | null; pr_repo: string | null }>(
          "SELECT pr_number, pr_repo FROM issues WHERE id = ?", iid,
        );
        if (row?.pr_number && row.pr_repo) {
          const [o, r] = row.pr_repo.split("/", 2);
          try {
            const existing = o && r ? await ctx.git.getPr({ owner: o, repo: r, prNumber: row.pr_number }) : null;
            if (existing && existing.merged !== true && existing.state === "open") {
              return "Cannot open a new PR for issue #" + iid + ": it already has open PR #" + row.pr_number +
                " (" + existing.url + "). This is a REWORK — push your fixes to the existing feature branch" +
                " (the board re-enters review when the PR head changes). Do NOT call open_pr again.";
            }
          } catch { /* git lookup failed — never block a legit first PR on a transient */ }
        }
      }
      const pr = await ctx.git.openPr({
        head: String(args.head),
        base: args.base ? String(args.base) : undefined,
        title: String(args.title),
        body: args.body ? String(args.body) : undefined,
        owner,
        repo,
      });
      // Deterministic advance: a PR opened for a claimed issue is the "done"
      // signal — move it to review (archi arbitrates) and clear the claim.
      let moved = false;
      if (args.issueId !== undefined) {
        const iid = Number(args.issueId);
        const issue = ctx.db.get<{ status: string }>("SELECT status FROM issues WHERE id = ?", iid);
        if (issue && (issue.status === "todo" || issue.status === "in_progress")) {
          issues.updateIssueStatus(ctx.db, iid, "review");
          ctx.db.run("UPDATE issues SET claimed_by=NULL, claimed_at=NULL, updated_at=? WHERE id=?", Date.now(), iid);
          moved = true;
        }
        // Deterministic pr_number back-link (no LLM dependency): the merge sweep
        // (maybeMergeApprovedReview) later resolves this issue from the PR number
        // alone, even when the model forgets to pass issueId. The repo is the
        // issue's project repo.
        const repoRow = ctx.db.get<{ git_repo: string | null }>(
          "SELECT p.git_repo FROM issues i JOIN projects p ON p.id = i.project_id WHERE i.id = ? AND p.git_repo IS NOT NULL",
          iid,
        );
        if (repoRow?.git_repo) {
          ctx.db.run("UPDATE issues SET pr_number=?, pr_repo=?, updated_at=? WHERE id=?", pr.number, repoRow.git_repo, Date.now(), iid);
        }
      }
      return text({ prNumber: pr.number, prTitle: pr.title, prUrl: pr.url, state: pr.state, issueAdvancedToReview: moved });
    },
  },
  {
    name: "list_prs",
    description: "List pull requests (optionally filtered by state).",
    inputSchema: {
      type: "object",
      properties: { state: { type: "string", enum: ["open", "closed", "all"], description: "Filter by PR state (default open)" } },
      additionalProperties: false,
    },
    async run(args, ctx) {
      assertCan(ctx.actorRole, "git.read");
      if (!ctx.git) return "ERROR: git host not configured";
      const prs = await ctx.git.listPrs({ state: args.state as any });
      return text(prs.map((p) => ({ number: p.number, title: p.title, state: p.state, url: p.url, head: p.head })));
    },
  },
  {
    name: "create_repo",
    description: "Provision a git repository on the configured host for a project (manager: complete project setup). The new repo is deterministically seeded with an initial README.md (project name + description) committed on main, so agents always have a base branch to work against.",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "number", description: "Id of the project to attach a repo to" },
      },
      required: ["projectId"],
      additionalProperties: false,
    },
    async run(args, ctx) {
      assertCan(ctx.actorRole, "projects.create");
      if (!ctx.git) return "ERROR: git host not configured";
      const project = ctx.db.get<{ id: number; name: string; description: string }>("SELECT id, name, description FROM projects WHERE id = ?", Number(args.projectId));
      if (!project) return "ERROR: project not found";
      const repo = await ctx.git.createRepo({
        name: project.name.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "project-" + project.id,
        description: project.description || undefined,
        // README title/description come from the project's DISPLAY data (the
        // repo name is a slug — "aipedia" — while the README should say
        // "AIPedia").
        readme: { title: project.name, description: project.description },
      });
      ctx.db.run("UPDATE projects SET git_host = ?, git_repo = ?, updated_at = ? WHERE id = ?", ctx.git.kind, repo.fullName, Date.now(), project.id);
      return text({ projectId: project.id, repo: repo.fullName, cloneUrl: repo.cloneUrl });
    },
  },
  {
    name: "get_pr_status",
    description: "Read the combined CI status AND formal review state of a pull request (approval gate). Pass issueId to resolve the repo from the issue's project.",
    inputSchema: {
      type: "object",
      properties: {
        prNumber: { type: "number", description: "Pull request number" },
        issueId: { type: "number", description: "Collective issue id (resolves owner/repo from the issue's project)" },
        owner: { type: "string", description: "Repo owner (optional; resolved from the git remote/default or issueId)" },
        repo: { type: "string", description: "Repo name (optional; resolved from the git remote/default or issueId)" },
      },
      required: ["prNumber"],
      additionalProperties: false,
    },
    async run(args, ctx) {
      assertCan(ctx.actorRole, "git.read");
      if (!ctx.git) return "ERROR: git host not configured";
      const owner = args.owner ? String(args.owner) : undefined;
      const repo = args.repo ? String(args.repo) : undefined;
      const { owner: o2, repo: r2 } = resolveRepoFromIssue(ctx.db, args.issueId ? Number(args.issueId) : undefined);
      const st = await ctx.git.getPrStatus({
        prNumber: Number(args.prNumber),
        owner: owner ?? o2,
        repo: repo ?? r2,
      });
      return text({ state: st.state, statuses: st.statuses, reviewState: st.reviewState, approvedBy: st.approvedBy });
    },
  },
  {
    name: "list_git_log",
    description: "List the recent commit history (git log) of a project's repository — what the project has ALREADY built/shipped. The architect MUST call this before suggesting a new feature for a project (architect-feature requests), so it can check whether a proposed feature/improvement already exists in the codebase and avoid suggesting a duplicate. Resolves the repo from the issue's project (pass issueId) or an explicit owner/repo.",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "number", description: "Project id whose repo's git log to read (optional; resolves the repo from the project)" },
        issueId: { type: "number", description: "Collective issue id to resolve the repo from (optional)" },
        owner: { type: "string", description: "Repo owner (optional)" },
        repo: { type: "string", description: "Repo name (optional)" },
        limit: { type: "number", description: "Max commits to return (default 50)" },
      },
      additionalProperties: false,
    },
    async run(args, ctx) {
      assertCan(ctx.actorRole, "git.read");
      if (!ctx.git) return "ERROR: git host not configured";
      // Resolve the repo deterministically: explicit owner/repo -> projectId -> issueId.
      const owner = args.owner ? String(args.owner) : undefined;
      const repo = args.repo ? String(args.repo) : undefined;
      let fromProject: { owner: string | undefined; repo: string | undefined } = { owner, repo };
      if (!fromProject.owner || !fromProject.repo) {
        if (args.projectId !== undefined) {
          const p = projects.getProject(ctx.db, Number(args.projectId));
          if (p?.git_repo) {
            const [o, r] = p.git_repo.split("/", 2);
            fromProject = { owner: fromProject.owner ?? o, repo: fromProject.repo ?? r };
          }
        }
      }
      const { owner: o2, repo: r2 } = resolveRepoFromIssue(ctx.db, args.issueId ? Number(args.issueId) : undefined);
      const resolvedOwner = fromProject.owner ?? o2;
      const resolvedRepo = fromProject.repo ?? r2;
      if (!resolvedOwner || !resolvedRepo) {
        return 'ERROR: could not determine repo owner/name — pass owner/repo, projectId, or issueId (this run has no project repo).';
      }
      const commits = await ctx.git.listGitLog({ owner: resolvedOwner, repo: resolvedRepo, limit: args.limit !== undefined ? Number(args.limit) : undefined });
      return text(commits);
    },
  },
  {
    name: "list_merged_feats",
    description: "List the descriptions of feat-scoped conventional commits merged to the project's main branch (newest first). The architect's primary duplicate-check for already-implemented features: it returns only commits whose conventional-commit type is 'feat' (e.g. 'feat(core): ...', 'feat: ...'), each with its subject AND body so the architect sees what was actually implemented. fix/docs/refactor/chore/test/merge commits are excluded. No length cap. Resolves the repo from the issue's project (pass issueId) or an explicit owner/repo.",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "number", description: "Project id whose repo's merged feat-commits to read (optional; resolves the repo from the project)" },
        issueId: { type: "number", description: "Collective issue id to resolve the repo from (optional)" },
        owner: { type: "string", description: "Repo owner (optional)" },
        repo: { type: "string", description: "Repo name (optional)" },
      },
      additionalProperties: false,
    },
    async run(args, ctx) {
      assertCan(ctx.actorRole, "git.read");
      if (!ctx.git) return "ERROR: git host not configured";
      // Resolve the repo deterministically: explicit owner/repo -> projectId -> issueId.
      const owner = args.owner ? String(args.owner) : undefined;
      const repo = args.repo ? String(args.repo) : undefined;
      let resolvedOwner = owner;
      let resolvedRepo = repo;
      if (!resolvedOwner || !resolvedRepo) {
        if (args.projectId !== undefined) {
          const p = projects.getProject(ctx.db, Number(args.projectId));
          if (p?.git_repo) {
            const [o, r] = p.git_repo.split("/", 2);
            resolvedOwner = resolvedOwner ?? o;
            resolvedRepo = resolvedRepo ?? r;
          }
        }
      }
      const fromIssue = resolveRepoFromIssue(ctx.db, args.issueId ? Number(args.issueId) : undefined);
      resolvedOwner = resolvedOwner ?? fromIssue.owner;
      resolvedRepo = resolvedRepo ?? fromIssue.repo;
      if (!resolvedOwner || !resolvedRepo) {
        return 'ERROR: could not determine repo owner/name — pass owner/repo, projectId, or issueId (this run has no project repo).';
      }
      const commits = await ctx.git.listGitLog({ owner: resolvedOwner, repo: resolvedRepo });
      const feats = commits.filter((c) => parseConventionalType(c.message) === "feat").map((c) => ({
        sha: c.sha,
        subject: conventionalSubject(c.message),
        description: conventionalBody(c.message),
        date: c.date,
      }));
      return text(feats);
    },
  },
  {
    name: "list_releases",
    description: "List releases, optionally filtered by project/status (release manager role).",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "number", description: "Filter releases by project (optional)" },
        status: { type: "string", enum: ["draft", "ready", "deploying", "deployed", "rolled_back"], description: "Filter by release status (optional)" },
      },
      additionalProperties: false,
    },
    async run(args, ctx) {
      assertCan(ctx.actorRole, "releases.create");
      return text(releases.listReleases(ctx.db, {
        projectId: args.projectId ? Number(args.projectId) : undefined,
        status: args.status ? String(args.status) as any : undefined,
      }));
    },
  },
  {
    name: "get_release",
    description: "Get a release with its issues and computed readiness (release manager role).",
    inputSchema: {
      type: "object",
      properties: { releaseId: { type: "number", description: "Id of the release to read" } },
      required: ["releaseId"],
      additionalProperties: false,
    },
    async run(args, ctx) {
      assertCan(ctx.actorRole, "releases.update");
      const r = releases.getRelease(ctx.db, Number(args.releaseId));
      if (!r) return "not found";
      return text({ release: r, issues: releases.releaseIssues(ctx.db, r.id), readiness: releases.releaseReadiness(ctx.db, r.id) });
    },
  },
  {
    name: "create_release",
    description: "Create a new draft release — a named group of issues that ship together (release manager role).",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Release name, e.g. \"v1.1\" or \"Q3 ship\"" },
        projectId: { type: "number", description: "Project this release ships (optional)" },
        description: { type: "string", description: "Release description / goals (optional)" },
      },
      required: ["name"],
      additionalProperties: false,
    },
    async run(args, ctx) {
      assertCan(ctx.actorRole, "releases.create");
      return text(releases.createRelease(ctx.db, {
        projectId: args.projectId ? Number(args.projectId) : undefined,
        name: String(args.name),
        description: args.description ? String(args.description) : undefined,
      }, { actorId: ctx.actorId, actorRole: ctx.actorRole, actorEmail: ctx.actorEmail }));
    },
  },
  {
    name: "update_release",
    description: "Edit a release: rename, set description, or change its lifecycle status (draft -> ready -> ...). Marking a release 'ready' only succeeds once its issues are all done and CI is green (release manager role).",
    inputSchema: {
      type: "object",
      properties: {
        releaseId: { type: "number", description: "Id of the release to edit" },
        name: { type: "string", description: "New name (optional)" },
        description: { type: "string", description: "New description (optional)" },
        status: { type: "string", enum: ["draft", "ready", "deploying", "deployed", "rolled_back"], description: "New lifecycle status (optional)" },
      },
      required: ["releaseId"],
      additionalProperties: false,
    },
    async run(args, ctx) {
      assertCan(ctx.actorRole, "releases.update");
      return text(releases.updateRelease(ctx.db, Number(args.releaseId), {
        name: args.name !== undefined ? String(args.name) : undefined,
        description: args.description !== undefined ? String(args.description) : undefined,
        status: args.status as any,
      }, { actorId: ctx.actorId, actorRole: ctx.actorRole, actorEmail: ctx.actorEmail }) ?? "not found");
    },
  },
  {
    name: "assign_issue_to_release",
    description: "Assign an issue to a release (or remove it with releaseId null). An issue belongs to at most one release. Grouping issues into a release is how a ship is formed (release manager role).",
    inputSchema: {
      type: "object",
      properties: {
        issueId: { type: "number", description: "Id of the issue to group" },
        releaseId: { type: "number", description: "Id of the release to add it to, or null to remove it" },
      },
      required: ["issueId", "releaseId"],
      additionalProperties: false,
    },
    async run(args, ctx) {
      assertCan(ctx.actorRole, "releases.update");
      const rid = args.releaseId == null ? null : Number(args.releaseId);
      return text(releases.setIssueRelease(ctx.db, Number(args.issueId), rid));
    },
  },
  {
    name: "trigger_deploy",
    description: "Trigger the guarded deploy of a release. Enforces readiness: every issue in the release must be done (and CI green when a git host is configured). Moves the release to 'deploying' for the deterministic deploy-runner (release manager role).",
    inputSchema: {
      type: "object",
      properties: { releaseId: { type: "number", description: "Id of the release to deploy" } },
      required: ["releaseId"],
      additionalProperties: false,
    },
    async run(args, ctx) {
      assertCan(ctx.actorRole, "releases.deploy");
      return text(releases.triggerDeploy(ctx.db, Number(args.releaseId), {}));
    },
  },
  {
    name: "review_pr",
    description: "Submit a formal review on a pull request (architect). Event APPROVED or REQUEST_CHANGES. APPROVED deterministically merges the PR (open + approved = merge); REQUEST_CHANGES returns the issue to in_progress for rework with the feedback attached. Pass issueId to resolve the repo from the issue's project.",
    inputSchema: {
      type: "object",
      properties: {
        prNumber: { type: "number", description: "Pull request number" },
        issueId: { type: "number", description: "Collective issue id (resolves owner/repo from the issue's project)" },
        event: { type: "string", enum: ["APPROVED", "REQUEST_CHANGES", "COMMENT"], description: "Review verdict: APPROVED / REQUEST_CHANGES / COMMENT" },
        body: { type: "string", description: "Review summary (optional)" },
        owner: { type: "string", description: "Repo owner (optional; resolved from the git remote/default or issueId)" },
        repo: { type: "string", description: "Repo name (optional; resolved from the git remote/default or issueId)" },
      },
      required: ["prNumber", "event"],
      additionalProperties: false,
    },
    async run(args, ctx) {
      assertCan(ctx.actorRole, "git.review");
      if (!ctx.git) return "ERROR: git host not configured";
      const owner = args.owner ? String(args.owner) : undefined;
      const repo = args.repo ? String(args.repo) : undefined;
      const { owner: o2, repo: r2 } = resolveRepoFromIssue(ctx.db, args.issueId ? Number(args.issueId) : undefined);
      // Issue-derived repo is authoritative: the PR was opened against the
      // issue's project repo, so explicit owner/repo args must not be able to
      // mis-route the review (e.g. passing the bare repo name as owner).
      const reviewBody = args.body ? String(args.body) : args.event === "APPROVED"
        ? "Formal approval — verified against the issue spec."
        : args.event === "REQUEST_CHANGES"
          ? "Requested changes — see review comments."
          : "Review comment.";
      const pr = await ctx.git.reviewPr({
        prNumber: Number(args.prNumber),
        event: args.event as "APPROVED" | "REQUEST_CHANGES" | "COMMENT",
        // Forgejo rejects empty review bodies; default to a meaningful summary
        // so a body-less APPROVED/REQUEST_CHANGES call still lands.
        body: reviewBody,
        owner: o2 ?? owner,
        repo: r2 ?? repo,
      });
      const issueId = args.issueId ? Number(args.issueId) : undefined;
      // Deterministic rework baseline: capture the PR's head SHA as-of this
      // review (before the verdict lands, so a concurrent dev push cannot blur
      // it). REQUEST_CHANGES stores it on the issue; the rework re-entry sweep
      // re-enters review the moment the PR head changes — the dev's pushed fix
      // is the completion signal, no LLM involvement.
      let reviewedSha: string | null = null;
      if (issueId && args.event === "REQUEST_CHANGES") {
        try {
          const p = await ctx.git.getPr({ owner: o2 ?? owner, repo: r2 ?? repo, prNumber: Number(args.prNumber) });
          reviewedSha = p?.headSha ?? null;
        } catch { /* best-effort — the sweep skips issues without a baseline */ }
      }
      const advance = advanceIssueAfterReview(ctx.db, issueId, args.event ? String(args.event) : undefined, reviewBody, Number(args.prNumber));
      if (reviewedSha) ctx.db.run("UPDATE issues SET reviewed_sha=? WHERE id=?", reviewedSha, issueId);
      // Immediate deterministic merge (no LLM): an APPROVED verdict IS the
      // approval gate — the moment it lands, the PR may be merged by pure
      // board+git state (open + approved + CI not failing). Best-effort with
      // the reviewer's git; the API merge sweep (operator token, 60s cadence +
      // dispatch polls) is the authoritative retry path, so a token that cannot
      // merge, a pending CI, or a transient failure never blocks the review
      // result — the sweep merges it within the next tick.
      let merge: { merged: boolean; reason?: string; routed?: { status: string } } = { merged: false };
      if (args.event === "APPROVED" && issueId) {
        try { merge = await maybeMergeApprovedReview(ctx.db, ctx.git, { issueId }); }
        catch (e) { merge = { merged: false, reason: (e as Error).message }; }
      }
      return text({
        prNumber: Number(args.prNumber),
        reviewId: pr.id, state: pr.state, user: pr.user,
        issue: ("issue " + args.issueId + " review " + args.event + advance),
        ...(merge.merged ? { autoMerged: true, routedTo: merge.routed?.status ?? "done" } : {}),
      });
    },
  },
];

// The review verdict must move the issue deterministically (rules in code, not
// the prompt): REQUEST_CHANGES sends it back to IN_PROGRESS (assignee + the PR
// back-link kept) with the review feedback attached as a note on the issue —
// the dev's rework run sees the open PR and what to change, and open_pr refuses
// to create a duplicate. If the rejected work was written by a JUNIOR, it is
// deterministically re-assigned to the senior developer (the rework needs
// senior-level judgment; the assignee determines the next dispatch). APPROVED
// leaves it in review: the deterministic merge policy (maybeMergeApprovedReview)
// merges it the moment it is open + approved.
function advanceIssueAfterReview(db: Db, issueId: number | undefined, event: string | undefined, body?: string, prNumber?: number): string {
  if (event !== "REQUEST_CHANGES" || !issueId) return "";
  // Deterministic junior escalation: rejected junior-written work goes to the
  // SENIOR developer (role 'developer' agent) — the rework needs senior-level
  // judgment, and the assignee determines the next dispatch. Pure board rule:
  // if the current assignee is a junior and a senior exists, re-assign.
  const row = db.get<{ assignee_id: number | null }>("SELECT assignee_id FROM issues WHERE id=?", issueId);
  const assigneeRole = row?.assignee_id != null
    ? db.get<{ role: string }>("SELECT role FROM users WHERE id=?", row.assignee_id)?.role
    : undefined;
  const senior = assigneeRole === "junior"
    ? db.get<{ id: number }>("SELECT id FROM users WHERE role='developer' AND kind='agent' ORDER BY id LIMIT 1")
    : undefined;
  const note = "## Review feedback (REQUEST_CHANGES — PR #" + prNumber + ")\n" +
    (body && body.trim() ? body.trim() : "See the PR review comments.") +
    (senior ? "\n\nEscalated: junior-written work rejected — reassigned to the senior developer for rework." : "");
  // The rework note carries the LATEST feedback only: strip any prior feedback
  // section so repeated rework cycles never grow the description unbounded.
  const cur = db.get<{ description: string }>("SELECT description FROM issues WHERE id=?", issueId);
  const base = (cur?.description ?? "").replace(/## Review feedback \(REQUEST_CHANGES[^]*$/, "").trimEnd();
  const params: (string | number)[] = [];
  let set = "status='in_progress', claimed_by=NULL, claimed_at=NULL";
  if (senior) { set += ", assignee_id=?"; params.push(senior.id); }
  set += ", description=?, updated_at=?";
  params.push((base + "\n\n" + note).trim(), Date.now(), issueId);
  const r = db.run("UPDATE issues SET " + set + " WHERE id=? AND status='review'", ...params);
  return Number(r.changes) > 0
    ? "; issue #" + issueId + " returned to in_progress for rework (open PR #" + prNumber + ", changes requested)" +
      (senior ? "; reassigned to senior (junior-written work rejected)" : "")
    : "";
}

/**
 * THE deterministic merge policy (no LLM): a review-lane issue whose PR is
 * OPEN and formally APPROVED (the required_approvals gate) can be merged —
 * that decision is pure board + git-host state. CI blocks only when FAILING;
 * unknown/pending (no CI configured) does not hold the merge. A successful
 * merge is the only event that may enter the deploy lane, so the issue is
 * routed deploy|done deterministically via routeMergedIssue. Idempotent: a
 * merged/closed PR is a no-op. Shared by review_pr (immediately after an
 * APPROVED verdict lands) and the API merge sweep (retry/backstop on the 60s
 * cadence + every dispatch poll).
 */
export async function maybeMergeApprovedReview(
  db: Db,
  git: GitWorkspace,
  opts: { issueId: number },
): Promise<{ merged: boolean; reason?: string; ciError?: string | null; headSha?: string | null; routed?: { status: string } }> {
  const row = db.get<{ pr_number: number | null; pr_repo: string | null; deployable: number }>(
    "SELECT i.pr_number, i.pr_repo, COALESCE(p.deployable,0) AS deployable FROM issues i LEFT JOIN projects p ON p.id = i.project_id WHERE i.id = ?",
    opts.issueId,
  );
  if (!row?.pr_number || !row.pr_repo) return { merged: false, reason: "no-pr-backlink" };
  const [owner, repo] = row.pr_repo.split("/", 2);
  if (!owner || !repo) return { merged: false, reason: "no-pr-backlink" };
  const pr = await git.getPr({ owner, repo, prNumber: row.pr_number });
  if (pr.merged === true || pr.state === "merged") {
    clearCiError(db, opts.issueId);
    return { merged: false, reason: "already-merged" };
  }
  if (pr.state !== "open" || pr.draft) {
    clearCiError(db, opts.issueId);
    return { merged: false, reason: "not-open" };
  }
  const st = await git.getPrStatus({ owner, repo, prNumber: row.pr_number });
  if (st.state === "failure" || st.state === "error") {
    // Red build: deterministic rejection. Record the failure (the rework prompt
    // carries it) and let the merge sweep return the item to the implementer.
    const ciError = buildCiErrorText(st);
    db.run("UPDATE issues SET ci_error=?, updated_at=? WHERE id=?", ciError, Date.now(), opts.issueId);
    return { merged: false, reason: "ci-failing", ciError, headSha: pr.headSha ?? null };
  }
  // The PR's CI is green (success/pending/unknown): any recorded CI failure is
  // stale — clear it so the rework prompt never cites an old failure.
  clearCiError(db, opts.issueId);
  // Conflicts with the target branch: deterministic rejection (no LLM). A PR
  // whose head cannot cleanly merge into the base cannot land — the merge sweep
  // returns the item to the implementer as rework (merge the target branch in,
  // resolve the conflicts, push). Only an ACTUAL conflict blocks (mergeable ===
  // false); a merely-behind branch (clean merge) proceeds — unlike "require
  // branches up to date", this never forces a rebase on a clean PR. The merge
  // attempt below stays the ground truth when the flag is stale/unknown.
  if (pr.mergeable === false) {
    return {
      merged: false,
      reason: "conflicts",
      ciError: "PR conflicts with the target branch (" + pr.base + ") — merge the target branch into the PR branch, resolve the conflicts, and push",
      headSha: pr.headSha ?? null,
    };
  }
  if (st.reviewState !== "approved") return { merged: false, reason: "not-approved" };
  const merged = await git.mergePr({ owner, repo, prNumber: row.pr_number });
  if (merged.merged !== true && merged.state !== "merged") return { merged: false, reason: "merge-rejected" };
  const out = issues.routeMergedIssue(db, opts.issueId, {
    deployable: row.deployable === 1,
  });
  return { merged: true, routed: out ? { status: out.status } : undefined };
}

function clearCiError(db: Db, issueId: number): void {
  db.run("UPDATE issues SET ci_error=NULL WHERE id=?", issueId);
}

function buildCiErrorText(st: { state: string; statuses: { context: string; state: string; targetUrl?: string; description?: string }[] }): string {
  const bad = st.statuses.filter((s) => s.state === "failure" || s.state === "error");
  const src = bad.length ? bad : st.statuses;
  const text = src.map((s) => `[${s.state}] ${s.context}${s.description ? ": " + s.description : ""}${s.targetUrl ? " (" + s.targetUrl + ")" : ""}`).join("\n");
  return text || "CI status: " + st.state;
}

export const TOOL_MAP: Record<string, CollectiveTool> = Object.fromEntries(TOOLS.map((t) => [t.name, t]));

/**
 * Resolve owner/repo for a PR-related tool from a Collective issue: the issue's
 * project carries git_repo (e.g. "thecollective/aircade"). Lets the manager and
 * architect act on PRs without knowing the repo — the work item's issue id is
 * enough. Returns empty when no issueId or the issue has no project repo.
 */
/** Extract the conventional-commit type from a commit message, e.g. "feat(core): x" -> "feat", "fix: y" -> "fix". Returns null when there is no conventional type prefix (e.g. "Merge pull request ..." commits). */
function parseConventionalType(message: string): string | null {
  const m = /^([a-z]+)(\([^)]*\))?(!)?:/i.exec(message.trim());
  return m ? m[1].toLowerCase() : null;
}

/** The one-line subject of a conventional commit (everything before the first blank line). */
function conventionalSubject(message: string): string {
  const firstLine = message.split(/\r?\n/, 1)[0]?.trim() ?? "";
  return firstLine.replace(/^([a-z]+\([^)]*\)|[a-z]+)(!)?:/i, "").trim();
}

/** The body/description of a conventional commit (everything after the first line), trimmed. */
function conventionalBody(message: string): string {
  const lines = message.split(/\r?\n/);
  return lines.slice(1).join("\n").trim();
}

function resolveRepoFromIssue(db: Db, issueId?: number): { owner: string | undefined; repo: string | undefined } {
  if (!issueId) return { owner: undefined, repo: undefined };
  const row = db.get<{ git_repo: string | null }>(
    "SELECT p.git_repo FROM issues i JOIN projects p ON p.id = i.project_id WHERE i.id = ? AND p.git_repo IS NOT NULL",
    issueId,
  );
  if (!row?.git_repo) return { owner: undefined, repo: undefined };
  const [owner, repo] = row.git_repo.split("/", 2);
  return { owner, repo: repo ?? undefined };
}

/** Programmatic dispatch used by the internal agent runtime (framework-agnostic). */
export async function callTool(name: string, args: Record<string, unknown>, ctx: ToolCtx): Promise<string> {
  const tool = TOOL_MAP[name];
  if (!tool) return `ERROR: unknown tool "${name}"`;
  try {
    return await tool.run(args, ctx);
  } catch (e) {
    return err(e);
  }
}

/** Run a standalone stdio MCP server so any MCP-capable agent can drive the Collective. */
export async function runMcpServer(db: Db, actorRole: Role, actorId: number) {
  const server = new McpServer({ name: "thecollective", version: "0.1.0" });
  for (const tool of TOOLS) {
    server.tool(tool.name, tool.description, tool.inputSchema as any, async (args: any) => {
      const out = await callTool(tool.name, args ?? {}, { db, actorRole, actorId });
      return { content: [{ type: "text" as const, text: out }] };
    });
  }
  const transport = new StdioServerTransport();
  await server.connect(transport);
  return server;
}