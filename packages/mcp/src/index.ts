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
const NON_IMPL_ROLES = new Set<Role>(["architect", "support", "release", "manager", "team-lead", "devops"]);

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
    name: "create_project",
    description: "Create a new project in the store.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Project name" },
        description: { type: "string", description: "Project description / goals" },
        ideaId: { type: "number", description: "Id of the idea this project is seeded from (optional)" },
      },
      required: ["name"],
      additionalProperties: false,
    },
    async run(args, ctx) {
      assertCan(ctx.actorRole, "projects.create");
      return text(projects.createProject(ctx.db, { name: String(args.name), description: args.description ? String(args.description) : undefined, ideaId: args.ideaId ? Number(args.ideaId) : undefined, ownerId: ctx.actorId }));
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
    description: "Edit a project: mark it deployable (has a Dockerfile / ships as a container or site) so merged work goes to the deploy lane, or clear it; advance a project's lifecycle stage (idea -> spec -> in_progress -> shipped).",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "number", description: "Id of the project to edit" },
        deployable: { type: "boolean", description: "Whether this project deploys (Dockerfile/site). Only deployable projects get merged work parked in the deploy lane." },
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
        status: args.status !== undefined ? String(args.status) as any : undefined,
      });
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
    description: "List the project board (issues grouped by status).",
    inputSchema: { type: "object", properties: { projectId: { type: "number", description: "Scope the board to one project (optional)" } }, additionalProperties: false },
    async run(args, ctx) {
      assertCan(ctx.actorRole, "projects.list");
      return text(issues.listBoard(ctx.db, args.projectId ? Number(args.projectId) : undefined));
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
      }));
    },
  },
  {
    name: "list_issues",
    description: "List issues, optionally filtered by project/status.",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "number", description: "Filter issues by project (optional)" },
        status: { type: "string", enum: ["todo", "in_progress", "review", "deploy", "done"], description: "Filter by board column (optional)" },
      },
      additionalProperties: false,
    },
    async run(args, ctx) {
      assertCan(ctx.actorRole, "projects.list");
      return text(issues.listIssues(ctx.db, {
        projectId: args.projectId ? Number(args.projectId) : undefined,
        status: args.status ? String(args.status) : undefined,
      }));
    },
  },
  {
    name: "update_issue_status",
    description: "Move an issue between board columns (todo/in_progress/review/done).",
    inputSchema: {
      type: "object",
      properties: {
        issueId: { type: "number", description: "Id of the issue to move" },
        status: { type: "string", enum: ["todo", "in_progress", "review", "deploy", "done"], description: "Target board column" },
      },
      required: ["issueId", "status"],
      additionalProperties: false,
    },
    async run(args, ctx) {
      assertCan(ctx.actorRole, "issues.update");
      const status = args.status as any;
      const iid = Number(args.issueId);
      if (!issues.canEditStatus(ctx.db, iid, status)) {
        return text({ error: "deploy is a deterministic lane: only a verified merge_pr may move an issue to deploy, and merged deploy items stay owned by devops until shipped" });
      }
      return text(issues.updateIssueStatus(ctx.db, iid, status) ?? "not found");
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
        status: { type: "string", enum: ["todo", "in_progress", "review", "deploy", "done"], description: "Board column (optional)" },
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
      if (status !== undefined && !issues.canEditStatus(ctx.db, iid, status)) {
        return text({ error: "deploy is a deterministic lane: only a verified merge_pr may move an issue to deploy, and merged deploy items stay owned by devops until shipped" });
      }
      const out = issues.updateIssue(ctx.db, iid, {
        title: args.title !== undefined ? String(args.title) : undefined,
        description: args.description !== undefined ? String(args.description) : undefined,
        spec: args.spec !== undefined ? String(args.spec) : undefined,
        specRank: args.specRank !== undefined ? String(args.specRank) as "junior" | "senior" : undefined,
        status,
        priority: args.priority as any,
        assigneeId: args.assigneeId !== undefined ? Number(args.assigneeId) : undefined,
      });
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
      const issue = ctx.db.get("SELECT id, status FROM issues WHERE id = ?", id) as { id: number; status: string } | undefined;
      if (issue && (issue.status === "todo" || issue.status === "in_progress")) {
        const u = ctx.db.get("SELECT id, role FROM users WHERE id = ?", aid) as { id: number; role: string } | undefined;
        if (u && NON_IMPL_ROLES.has(u.role as Role)) {
          return text("refused: issue #" + issue.id + " is implementation work (status " + issue.status + ") and cannot be assigned to " + u.role +
            ". Assign to devon (3) or junior (8) instead — the architect reviews/specs, support files/tracks, release coordinates, and the manager coordinates; none of them implement.");
        }
      }
      return text(issues.assignIssue(ctx.db, id, aid) ?? "not found");
    },
  },
  {
    name: "list_messages",
    description: "List messages in a chat channel.",
    inputSchema: { type: "object", properties: { channelId: { type: "number", description: "Id of the channel to read" } }, required: ["channelId"], additionalProperties: false },
    async run(args, ctx) {
      return text(chat.listMessages(ctx.db, Number(args.channelId)));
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
        // Deterministic pr_number back-link (no LLM dependency): merge_pr can
        // later resolve this issue from the PR number alone, even when the
        // manager forgets to pass issueId. The repo is the issue's project repo.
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
    description: "Provision a git repository on the configured host for a project (manager: complete project setup).",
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
      });
      ctx.db.run("UPDATE projects SET git_host = ?, git_repo = ?, updated_at = ? WHERE id = ?", ctx.git.kind, repo.fullName, Date.now(), project.id);
      return text({ projectId: project.id, repo: repo.fullName, cloneUrl: repo.cloneUrl });
    },
  },
  {
    name: "merge_pr",
    description: "Merge an open pull request (manager: merge reviewed, CI-green PRs). Pass issueId when the PR closes a Collective issue — the repo is resolved from the issue's project, so the manager does not need to know the repo.",
    inputSchema: {
      type: "object",
      properties: {
        prNumber: { type: "number", description: "Pull request number to merge" },
        issueId: { type: "number", description: "Collective issue id the PR closes (resolves owner/repo from the issue's project)" },
        owner: { type: "string", description: "Repo owner (optional; resolved from the git remote/default or issueId)" },
        repo: { type: "string", description: "Repo name (optional; resolved from the git remote/default or issueId)" },
      },
      required: ["prNumber"],
      additionalProperties: false,
    },
    async run(args, ctx) {
      assertCan(ctx.actorRole, "git.submit");
      if (!ctx.git) return "ERROR: git host not configured";
      const owner = args.owner ? String(args.owner) : undefined;
      const repo = args.repo ? String(args.repo) : undefined;
      const { owner: o2, repo: r2 } = resolveRepoFromIssue(ctx.db, args.issueId ? Number(args.issueId) : undefined);
      // Issue-derived repo is authoritative (see review_pr): the PR lives on the
      // issue's project repo, so explicit args must not mis-route the merge.
      const prNumber = Number(args.prNumber);
      // Deterministic issue resolution: when the manager merges a PR without
      // passing issueId, resolve the issue from the pr_number back-link that
      // open_pr recorded — the LLM must not be the gatekeeper of this transition.
      const repoHint = r2 ?? (repo ? String(repo) : null);
      const resolvedId =
        args.issueId !== undefined
          ? Number(args.issueId)
          : (ctx.db.get<{ id: number }>(
              "SELECT id FROM issues WHERE pr_number = ? AND status != 'done' AND (pr_repo IS NULL OR pr_repo = '' OR ? IS NULL OR pr_repo = ? OR pr_repo LIKE '%/' || ?) ORDER BY id DESC LIMIT 1",
              prNumber,
              repoHint,
              repoHint,
              repoHint,
            )?.id ?? undefined);
      // Best-effort head sha for stuck-work tracking (issue #44): if the PR head
      // changed since the last failed attempt, the streak resets — a fresh commit
      // re-runs CI/review, so a prior failure no longer counts toward "stuck".
      let headSha: string | undefined;
      if (resolvedId !== undefined) {
        try {
          const prs = await ctx.git.listPrs({ owner: o2 ?? owner, repo: r2 ?? repo, state: "all" });
          headSha = prs.find((p) => p.number === prNumber)?.headSha;
        } catch { /* head tracking is best-effort */ }
      }
      try {
        const pr = await ctx.git.mergePr({ prNumber, owner: o2 ?? owner, repo: r2 ?? repo });
        if (resolvedId !== undefined) issues.clearMergeAttempt(ctx.db, resolvedId); // a successful merge clears the streak
        // Deterministic deploy-lane transition (issue #47): a successful merge is
        // the ONLY event that may move an issue into the deploy lane. Route the
        // issue purely from board state — deployable project -> deploy (auto-owned
        // by devops), otherwise -> done. No agent judgment call.
        let routed: { status: string; assigneeId: number | null } | null = null;
        // Hosts differ on post-merge state (github: "merged"; forgejo: "closed" +
        // merged=true) — trust the merged flag, never `state === "merged"`.
        if (resolvedId !== undefined && (pr.merged === true || pr.state === "merged")) {
          const iid = resolvedId;
          const proj = ctx.db.get<{ deployable: number }>(
            "SELECT p.deployable FROM projects p JOIN issues i ON i.project_id = p.id WHERE i.id = ?",
            iid,
          );
          const devops = ctx.db.get<{ id: number }>("SELECT id FROM users WHERE role = 'devops' ORDER BY id LIMIT 1");
          const out = issues.routeMergedIssue(ctx.db, iid, {
            deployable: proj?.deployable === 1,
            devopsUserId: devops?.id ?? 0,
          });
          if (out) routed = { status: out.status, assigneeId: out.assignee_id };
        }
        return text({ prNumber: pr.number, prTitle: pr.title, state: pr.state, url: pr.url, routed, resolvedIssueId: resolvedId ?? null });
      } catch (e) {
        // Stuck-work detector (issue #44): surface a repeated failed merge as an
        // ESCALATION signal instead of a per-cycle retry, and classify ghost PRs
        // (branch already in target) so the manager closes + reconciles them.
        const error = e instanceof Error ? e.message : String(e);
        let attempts = 0;
        if (resolvedId !== undefined) {
          issues.recordMergeAttempt(ctx.db, { issueId: resolvedId, prNumber, headSha, error });
          attempts = issues.getMergeAttempt(ctx.db, resolvedId)?.attempts ?? 0;
        }
        const ghost = issues.classifyMergeError(error) === "ghost";
        const stuck = resolvedId !== undefined ? issues.isMergeStuck(ctx.db, resolvedId) : false;
        const escalate = stuck || ghost;
        return text({
          prNumber,
          merged: false,
          error,
          ghost,
          stuck,
          attempts,
          escalate,
          resolvedIssueId: resolvedId ?? null,
          hint: escalate
            ? "STUCK: do not retry per-cycle. Escalate ONCE to #management with this exact error and the PR number. " +
              (ghost ? "The branch is already in the target branch (ghost PR) — close the PR and reconcile the issue (done if the work landed, reopen as todo otherwise). " : "") +
              "Back off and await operator/manager direction rather than retrying every cycle."
            : undefined,
        });
      }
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
      }));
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
      }) ?? "not found");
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
    description: "Submit a formal review on a pull request (architect). Event APPROVED or REQUEST_CHANGES; this is the approval gate the manager checks before merging. Pass issueId to resolve the repo from the issue's project.",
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
      const pr = await ctx.git.reviewPr({
        prNumber: Number(args.prNumber),
        event: args.event as "APPROVED" | "REQUEST_CHANGES" | "COMMENT",
        // Forgejo rejects empty review bodies; default to a meaningful summary
        // so a body-less APPROVED/REQUEST_CHANGES call still lands.
        body: args.body ? String(args.body) : args.event === "APPROVED"
          ? "Formal approval — verified against the issue spec."
          : args.event === "REQUEST_CHANGES"
            ? "Requested changes — see review comments."
            : "Review comment.",
        owner: o2 ?? owner,
        repo: r2 ?? repo,
      });
      return text({
        prNumber: Number(args.prNumber),
        reviewId: pr.id, state: pr.state, user: pr.user,
        issue: ("issue " + args.issueId + " review " + args.event + (advanceIssueAfterReview(ctx.db, args.issueId ? Number(args.issueId) : undefined, args.event ? String(args.event) : undefined))),
      });
    },
  },
];

// The review verdict must move the issue deterministically (rules in code, not
// the prompt): REQUEST_CHANGES sends it back to todo (assignee kept) so the dev
// picks it up, fixes, and pushes a new revision — without this the item would
// sit in review forever and the hold-off would spin the review loop on an
// unchanged PR. APPROVED leaves it in review for the manager's merge job.
function advanceIssueAfterReview(db: Db, issueId: number | undefined, event: string | undefined): string {
  if (event !== "REQUEST_CHANGES" || !issueId) return "";
  const r = db.run(
    "UPDATE issues SET status='todo', claimed_by=NULL, claimed_at=NULL, updated_at=? WHERE id=? AND status='review'",
    Date.now(), issueId,
  );
  return Number(r.changes) > 0 ? "; issue #" + issueId + " returned to todo for revision" : "";
}

export const TOOL_MAP: Record<string, CollectiveTool> = Object.fromEntries(TOOLS.map((t) => [t.name, t]));

/**
 * Resolve owner/repo for a PR-related tool from a Collective issue: the issue's
 * project carries git_repo (e.g. "thecollective/aircade"). Lets the manager and
 * architect act on PRs without knowing the repo — the work item's issue id is
 * enough. Returns empty when no issueId or the issue has no project repo.
 */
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