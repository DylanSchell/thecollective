import { createHash } from "node:crypto";
import type { Db, Idea, Project, ProjectStatus, Role, ActivityActor, RejectedIdea } from "@collective/core";
import { logActivity, SYSTEM_ACTOR } from "@collective/core";
import { createIssue, emitBoard, listIssues } from "@collective/issues";
import { listReleases, releaseIssues, releaseReadiness } from "@collective/releases";

export function listIdeas(db: Db): Idea[] {
  return db.query<Idea>("SELECT * FROM ideas ORDER BY created_at DESC");
}

export function createIdea(db: Db, opts: { title: string; description?: string; submittedBy?: number }): Idea {
  const { lastInsertRowid } = db.run(
    "INSERT INTO ideas (title, description, submitted_by, status, created_at) VALUES (?, ?, ?, 'open', ?)",
    opts.title, opts.description ?? "", opts.submittedBy ?? null, Date.now(),
  );
  const idea = db.get<Idea>("SELECT * FROM ideas WHERE id = ?", lastInsertRowid)!;
  emitBoard({ type: "board.changed", reason: "idea.seeded", issueId: undefined, projectId: undefined, timestamp: Date.now() });
  return idea;
}

/** Persistent rejected-ideas registry (architect feature #227). Records an idea
 * that was rejected so the architect does not re-suggest it. Deleting an issue
 * that already has a rejected-idea row is idempotent — the row is keyed on
 * source_issue_id, so a repeat delete of the same issue never duplicates. */
export function recordRejectedIdea(
  db: Db,
  opts: { projectId?: number | null; title: string; description?: string | null; sourceIssueId?: number | null; reason?: string | null; rejectedBy?: string | null },
): RejectedIdea {
  if (opts.sourceIssueId != null) {
    const existing = db.get<RejectedIdea>("SELECT * FROM rejected_ideas WHERE source_issue_id = ?", opts.sourceIssueId);
    if (existing) return existing;
  }
  const { lastInsertRowid } = db.run(
    "INSERT INTO rejected_ideas (project_id, title, description, source_issue_id, reason, rejected_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    opts.projectId ?? null, opts.title, opts.description ?? null, opts.sourceIssueId ?? null,
    opts.reason ?? null, opts.rejectedBy ?? null, Date.now(),
  );
  return db.get<RejectedIdea>("SELECT * FROM rejected_ideas WHERE id = ?", lastInsertRowid)!;
}

/** List rejected ideas, newest first. When projectId is given, only that
 * project's rejections are returned; otherwise all rejected ideas are returned. */
export function listRejectedIdeas(db: Db, projectId?: number): RejectedIdea[] {
  if (projectId != null) {
    return db.query<RejectedIdea>("SELECT * FROM rejected_ideas WHERE project_id = ? ORDER BY created_at DESC, id DESC", projectId);
  }
  return db.query<RejectedIdea>("SELECT * FROM rejected_ideas ORDER BY created_at DESC, id DESC");
}

export function acceptIdea(db: Db, id: number): Idea | undefined {
  db.run("UPDATE ideas SET status = 'accepted' WHERE id = ?", id);
  return db.get<Idea>("SELECT * FROM ideas WHERE id = ?", id);
}

interface ProjectRow {
  id: number; name: string; description: string; status: string;
  owner_id: number | null; idea_id: number | null;
  git_host: string | null; git_repo: string | null;
  deployable: number; deploy_port: number | null;
  env_vars: string | null;
  created_at: number; updated_at: number;
}

/** Parse the projects.env_vars JSON column (a key -> value map) into an object. */
export function parseEnvVars(raw: string | null | undefined): Record<string, string> {
  if (!raw) return {};
  try {
    const obj = JSON.parse(raw);
    if (obj && typeof obj === "object" && !Array.isArray(obj)) {
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(obj)) if (k) out[k] = String(v);
      return out;
    }
    return {};
  } catch {
    return {};
  }
}

/** Serialize a key -> value map into the projects.env_vars JSON column. */
export function serializeEnvVars(env: Record<string, string> | undefined): string {
  return JSON.stringify(env ?? {});
}

function rowToProject(row: ProjectRow): Project {
  return {
    id: row.id, name: row.name, description: row.description, status: row.status,
    owner_id: row.owner_id, idea_id: row.idea_id,
    git_host: row.git_host, git_repo: row.git_repo,
    deployable: row.deployable === 1,
    deploy_port: row.deploy_port ?? null,
    env_vars: parseEnvVars(row.env_vars),
    created_at: row.created_at, updated_at: row.updated_at,
  };
}

export function listProjects(db: Db): Project[] {
  return db.query<ProjectRow>("SELECT * FROM projects ORDER BY updated_at DESC").map(rowToProject);
}

/**
 * Smallest free host port >= base not already allocated to another project's
 * deploy_port (8081 is the first site port — marketing site). Deterministic:
 * with the same allocation set the same port is returned, so agents always
 * agree on the next slot and never collide on a port.
 */
export function nextFreePort(db: Db, base = 8081): number {
  const used = new Set(
    db.query<{ deploy_port: number }>("SELECT deploy_port FROM projects WHERE deploy_port IS NOT NULL").map((r) => r.deploy_port),
  );
  let port = base;
  while (used.has(port)) port++;
  return port;
}

export function getProject(db: Db, id: number): Project | undefined {
  const row = db.get<ProjectRow>("SELECT * FROM projects WHERE id = ?", id);
  return row ? rowToProject(row) : undefined;
}

export function createProject(
  db: Db,
  opts: { name: string; description?: string; ownerId?: number; ideaId?: number; gitHost?: string; gitRepo?: string; deployable?: boolean; deployPort?: number; envVars?: Record<string, string> },
  actor?: ActivityActor,
): Project {
  const now = Date.now();
  const { lastInsertRowid } = db.run(
    "INSERT INTO projects (name, description, status, owner_id, idea_id, git_host, git_repo, deployable, deploy_port, env_vars, created_at, updated_at) VALUES (?, ?, 'idea', ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    opts.name, opts.description ?? "", opts.ownerId ?? null, opts.ideaId ?? null,
    opts.gitHost ?? null, opts.gitRepo ?? null, opts.deployable ? 1 : 0, opts.deployPort ?? null,
    serializeEnvVars(opts.envVars), now, now,
  );
  // Seeding an idea into a project consumes it: an idea that is already turned
  // into a project must not stay in the manager's pending queue ("open") forever.
  if (opts.ideaId != null) {
    db.run("UPDATE ideas SET status = 'seeded' WHERE id = ? AND status = 'open'", opts.ideaId);
    // Deterministic initial ticket: a zero-issue project is a dead end — no role
    // has work for it (the architect specs todo ISSUES, devs implement issues).
    // The idea record IS the initial feature request, so it becomes the project's
    // first todo issue, linked to the project, with the idea's title + description
    // carried over verbatim. Pure code — no LLM decides what to write, and the
    // manager does not need to be involved.
    const idea = db.get<Idea>("SELECT * FROM ideas WHERE id = ?", opts.ideaId);
    if (idea) {
      createIssue(db, {
        projectId: Number(lastInsertRowid),
        title: idea.title,
        description: idea.description,
      });
    }
  }
  const project = getProject(db, lastInsertRowid)!;
  emitBoard({ type: "board.changed", reason: "project.created", projectId: project.id, timestamp: now });
  logActivity(db, {
    ...(actor ?? SYSTEM_ACTOR), action: "project.created",
    summary: `created project "${project.name}"`,
    projectId: project.id,
  });
  return project;
}

/** Generic project update: only the provided fields change. */
export function updateProject(
  db: Db,
  id: number,
  patch: { name?: string; description?: string; ownerId?: number | null; ideaId?: number | null; gitHost?: string | null; gitRepo?: string | null; deployable?: boolean; deployPort?: number | null; envVars?: Record<string, string>; status?: ProjectStatus },
  actor?: ActivityActor,
): Project | undefined {
  const prev = getProject(db, id);
  if (!prev) return undefined;
  const sets: string[] = [];
  const params: unknown[] = [];
  if (patch.name !== undefined) { sets.push("name = ?"); params.push(patch.name); }
  if (patch.description !== undefined) { sets.push("description = ?"); params.push(patch.description); }
  if (patch.ownerId !== undefined) { sets.push("owner_id = ?"); params.push(patch.ownerId); }
  if (patch.ideaId !== undefined) { sets.push("idea_id = ?"); params.push(patch.ideaId); }
  if (patch.gitHost !== undefined) { sets.push("git_host = ?"); params.push(patch.gitHost); }
  if (patch.gitRepo !== undefined) { sets.push("git_repo = ?"); params.push(patch.gitRepo); }
  if (patch.deployable !== undefined) { sets.push("deployable = ?"); params.push(patch.deployable ? 1 : 0); }
  if (patch.deployPort !== undefined) { sets.push("deploy_port = ?"); params.push(patch.deployPort); }
  if (patch.envVars !== undefined) { sets.push("env_vars = ?"); params.push(serializeEnvVars(patch.envVars)); }
  if (patch.status !== undefined) { sets.push("status = ?"); params.push(patch.status); }
  if (sets.length === 0) return prev;
  sets.push("updated_at = ?");
  params.push(Date.now(), id);
  db.run("UPDATE projects SET " + sets.join(", ") + " WHERE id = ?", ...params);
  const project = getProject(db, id)!;
  // Project stage change (idea -> spec -> in_progress -> shipped): a lifecycle
  // event for the per-project changelog.
  if (patch.status !== undefined && patch.status !== prev.status) {
    logActivity(db, {
      ...(actor ?? SYSTEM_ACTOR), action: "project.stage_changed",
      summary: `project "${prev.name}" moved ${prev.status} -> ${patch.status}`,
      projectId: id,
    });
  }
  return project;
}

export function updateProjectStatus(db: Db, id: number, status: ProjectStatus, actor?: ActivityActor): Project | undefined {
  const prev = getProject(db, id);
  if (!prev) return undefined;
  db.run("UPDATE projects SET status = ?, updated_at = ? WHERE id = ?", status, Date.now(), id);
  const row = db.get<ProjectRow>("SELECT * FROM projects WHERE id = ?", id);
  const project = row ? rowToProject(row) : undefined;
  if (project && status !== prev.status) {
    logActivity(db, {
      ...(actor ?? SYSTEM_ACTOR), action: "project.stage_changed",
      summary: `project "${prev.name}" moved ${prev.status} -> ${status}`,
      projectId: id,
    });
  }
  return project;
}

export function assignProjectOwner(db: Db, id: number, ownerId: number): Project | undefined {
  db.run("UPDATE projects SET owner_id = ?, updated_at = ? WHERE id = ?", ownerId, Date.now(), id);
  return db.get<Project>("SELECT * FROM projects WHERE id = ?", id);
}
export interface WorkItem {
  kind: "idea" | "project" | "issue" | "message" | "review" | "escalation";
  id: number;
  title: string;
  hint: string;
  /** repo ("owner/name") for the review lane — the session-level git default. */
  repo?: string;
}

/**
 * Deterministic change fingerprint of a work queue: a stable hash of each item's
 * kind + id + source-row version + title. Peek clients (the scheduler) compare
 * fingerprints across ticks so an agent can be skipped entirely — no session, no
 * LLM — when nothing in its queue changed since the last check. Any new item,
 * lane move, assignment, or edit bumps the version and changes the fingerprint.
 */
export function workFingerprint(db: Db, items: WorkItem[]): string {
  const parts: string[] = [];
  for (const i of items) {
    let version = 0;
    if (i.kind === "issue" || i.kind === "review" || i.kind === "escalation") {
      version = db.get<{ v: number }>("SELECT updated_at AS v FROM issues WHERE id = ?", i.id)?.v ?? 0;
    } else if (i.kind === "project") {
      version = db.get<{ v: number }>("SELECT updated_at AS v FROM projects WHERE id = ?", i.id)?.v ?? 0;
    } else if (i.kind === "idea") {
      version = db.get<{ v: number }>("SELECT created_at AS v FROM ideas WHERE id = ?", i.id)?.v ?? 0;
    } else if (i.kind === "message") {
      version = db.get<{ v: number }>("SELECT created_at AS v FROM messages WHERE id = ?", i.id)?.v ?? 0;
    }
    parts.push(i.kind + ":" + i.id + ":" + version + ":" + (i.title ?? ""));
  }
  parts.sort();
  return createHash("sha1").update(parts.join("|")).digest("hex");
}

const priorityOrder = (p: string | undefined): number => (p === "urgent" ? 0 : p === "high" ? 1 : p === "medium" ? 2 : 3);

/** Role-matched work queue: what each persona should check when it connects. */
export function getPendingWork(db: Db, role: Role, identity?: string): WorkItem[] {
  const projects = listProjects(db);
  const ideas = listIdeas(db);
  switch (role) {
    case "manager": {
      // The manager only runs when there is MANAGER work: seeding unseeded ideas
      // and handling issues explicitly assigned to it. It NEVER assigns
      // implementation work — assignment is deterministic (the spec's
      // junior/senior rank routes the issue to junior (juniorbot) or senior
      // (devon) in code, at spec-write and at dispatch). Unassigned todos are
      // either spec-less (archi's one-item spec cycles) or spec'd-and-ranked
      // (already assigned deterministically). If nothing is left, the queue is
      // empty and the deterministic scheduler backs off.
      const seededIds = new Set(projects.filter((p) => p.idea_id != null).map((p) => p.idea_id as number));
      const seeds = ideas.filter((i) => i.status === "open" && !seededIds.has(i.id)).map((i): WorkItem => ({
        kind: "idea", id: i.id, title: i.title, hint: "Open idea: seed it into a project (create_project) and provision its git repo (create_repo on the new project).",
      }));
      // Tasks explicitly assigned to the manager itself (e.g. a human assigned a
      // chore to managerbot) are the manager's to run.
      const managerUser = db.get<{ id: number }>("SELECT id FROM users WHERE role='manager' AND kind='agent'");
      const assigned = managerUser
        ? listIssues(db).filter((i) => i.assignee_id === managerUser.id && i.status !== "done").map((i): WorkItem => ({
            kind: "issue", id: i.id, title: i.title, hint: "Issue assigned to you (manager): handle it directly.",
          }))
        : [];
      // NO review lane here: reviews are dispatched to archi as workers, and
      // merges are deterministic (the API's merge sweep merges any open,
      // formally-approved PR and routes it to deploy/done). The manager never
      // decides a merge — there is no merge work in any queue.
      return [...seeds, ...assigned];
    }
    case "architect": {
      // Architect-feature suggestions (issue #171): backlog items tagged
      // architect-feature, enqueued when the human clicked the "Architect
      // features" button in the top bar. The architect completes each one —
      // checking out the project's main branch, checking the project's backlog
      // for duplicates, then writing the concrete suggestion into the issue via
      // update_issue (title + description). The item stays in the backlog; only
      // the human operator may move it to todo.
      //
      // Loop guard (archi re-feeding completed work): the architect-feature
      // task writes the CONCRETE SUGGESTION into the issue via update_issue
      // (title + description) — it NEVER writes a spec. So the completion signal
      // is the TITLE turning non-boilerplate: a fresh suggestion starts as
      // "Suggest a new feature or improvement for <project>" and becomes the
      // real feature name (e.g. "News researcher: add one-click citation...")
      // once the architect has written it. Once the title has diverged from the
      // boilerplate request, the item is done — it stays in the backlog awaiting
      // a human, and must NOT be re-presented. Otherwise archi re-writes the same
      // suggestion every cycle forever (the #361 loop).
      //
      // Keep the spec-based guard too: items that DID get a spec + spec_rank are
      // implementation tickets, no longer architect work. A suggestion only stays
      // in the queue while it is both still-boilerplate AND un-spec'd.
      const featureSuggestions = listIssues(db, { status: "backlog", label: "architect-feature" })
        .filter((i) => {
          const stillBoilerplate = /^Suggest a new feature or improvement for\s+/i.test(i.title || "");
          const hasSpec = i.spec != null && i.spec.trim() !== "";
          return stillBoilerplate && !hasSpec;
        })
        .map((i): WorkItem => {
        // The git repo for the suggestion's project, so the architect can inspect
        // the project's git log (list_git_log) for already-built features before
        // suggesting anything — this is the whole point of the git-log duplicate
        // check (issue #203): the backlog alone misses what already shipped.
        const proj = i.project_id != null ? db.get<{ git_repo: string | null }>("SELECT git_repo FROM projects WHERE id = ?", i.project_id) : undefined;
        // Inline the project's previously-rejected ideas directly into the task
        // (issue #260): the architect must not rely on remembering to call
        // list_rejected_ideas — the rejected list is right in the prompt, so a
        // rejected topic can never be re-suggested. Deterministic DB read, no git.
        const rejected = i.project_id != null ? listRejectedIdeas(db, i.project_id) : [];
        // Architect feature #310: surface each rejected idea's DESCRIPTION as well
        // as its title. Older/edge records carry the generic request title with the
        // concrete idea only in the description, so a title-only line would not let
        // the architect dedupe against it. Show both so a rejected topic can never
        // be re-suggested, even when the title is boilerplate.
        const rejectedText = rejected.length > 0
          ? rejected.map((r) => {
              const line = r.title + (r.description ? ": " + r.description : "");
              return "- " + line + (r.reason ? " (reason: " + r.reason + ")" : "");
            }).join("\n")
          : "(none on record for this project)";
        return {
          kind: "issue", id: i.id, title: i.title,
          hint: "Feature-suggestion request (issue #" + i.id + ", project repo " + (proj?.git_repo ?? "not configured") + "): BEFORE writing anything, call list_merged_feats(projectId=" + (i.project_id ?? "") + " or issueId=" + i.id + ") to see the feat-commits already built/shipped on main, AND review the project's backlog for duplicates. Then write a concrete new feature/improvement suggestion into this issue via update_issue (issueId " + i.id + ", title=..., description=...). Never suggest something that already exists in the merged feats, was previously rejected, or is already in the backlog. Keep it in the backlog — only the human operator moves a backlog item to todo." +
            "\n\nPREVIOUSLY REJECTED IDEAS FOR THIS PROJECT (do NOT re-suggest any of these):\n" + rejectedText,
        };
      });
      // ONE spec work item per cycle, deterministically picked — archi never
      // decides what to work on. The single item is the highest-priority todo
      // issue WITHOUT a spec: its job is to write the spec (with a junior/senior
      // classification) so the issue can move to in_progress. Reviews are NOT
      // here — the review lane is dispatched to archi as a worker with the repo
      // checked out. Idea-stage projects are the manager's seeding job.
      const specTasks = listIssues(db, { status: "todo" })
        .filter((i) => (i.spec == null || i.spec.trim() === ""))
        .sort((a, b) => priorityOrder(a.priority) - priorityOrder(b.priority) || a.created_at - b.created_at);
      // Multiple architects share the role; each owns a deterministic SLICE of
      // the spec queue (oldest architect = oldest spec-less todo, second =
      // second-oldest, ...) so two spec cycles never write the same issue and
      // the queue drains in parallel across the architect personas.
      let idx = 0;
      if (identity) {
        const archs = db.query<{ email: string }>(
          "SELECT email FROM users WHERE role = 'architect' AND kind = 'agent' ORDER BY id",
        );
        idx = Math.max(0, archs.findIndex((a) => a.email === identity));
      }
      const specItem = specTasks.slice(idx, idx + 1).map((i): WorkItem => ({
        kind: "issue", id: i.id, title: i.title,
        hint: "Issue #" + i.id + " has NO SPEC. Write its spec and attach it via update_issue " +
          "(issueId " + i.id + ", spec=<full spec text>, specRank=junior|senior) — the spec is the gate: " +
          "an issue without a spec cannot move to in_progress, and the classification DETERMINISTICALLY " +
          "routes the issue to a junior or senior agent in code — you never assign, the rank does. " +
          "Do exactly this ONE item and nothing else.",
      }));
      // Feature suggestions come first so the human-triggered requests are
      // handled before the spec queue.
      return [...featureSuggestions, ...specItem];
    }
    case "developer":
      return [...listIssues(db, { status: "todo" }), ...listIssues(db, { status: "in_progress" })].map((i): WorkItem => ({
        kind: "issue", id: i.id, title: i.title, hint: "Implementation task: move this issue toward done.",
      }));
    case "junior":
      // Junior only works on simple tasks assigned to it (workspace-scope already
      // prefers the agent's own issues; this makes the queue explicit + role-tagged).
      return [...listIssues(db, { status: "todo" }), ...listIssues(db, { status: "in_progress" })].map((i): WorkItem => ({
        kind: "issue", id: i.id, title: i.title, hint: "Junior task (assigned): implement exactly this issue, keep it small, open a PR for the architect.",
      }));
    case "documentation":
      // Doc work is issue-based (like developer), scoped to documentation-labeled
      // items in todo/in_progress — mirrors the dispatch path so the dashboard's
      // pending-work count matches what the dispatcher will actually launch.
      return [...listIssues(db, { status: "todo", label: "documentation" }), ...listIssues(db, { status: "in_progress", label: "documentation" })].map((i): WorkItem => ({
        kind: "issue", id: i.id, title: i.title, hint: "Documentation task: write the docs for this issue and open a PR for the architect to review.",
      }));
    case "marketing":
      return projects.filter((p) => p.status !== "idea").map((p): WorkItem => ({
        kind: "project", id: p.id, title: p.name, hint: "Market this project / build a landing page.",
      }));
    case "release": {
      // Release manager pending work (Spec 06): group issues into draft releases,
      // promote releases whose issues are all done to 'ready', and trigger the
      // deploy of ready releases. Deploying releases past a timeout get flagged.
      //
      // Readiness is computed ONLY for draft releases (the only ones that can
      // become ready) and ready releases are listed directly. The old code
      // computed readiness for EVERY release twice — 269 releases × 516 issues
      // made the dashboard's pending-work sweep block the API for ~70s.
      const drafts = listReleases(db, { status: "draft" });
      const draftItems = drafts.map((r): WorkItem => ({
        kind: "issue", id: r.id, title: "Release (draft): " + r.name,
        hint: "Draft release — group open issues into it (assign_issue_to_release) and set a name/description (update_release).",
      }));
      const ready = drafts.map((r) => ({ release: r, readiness: releaseReadiness(db, r.id) }))
        .filter((x) => x.readiness.allDone)
        .map((x): WorkItem => ({
          kind: "issue", id: x.release.id, title: "Release ready to ship: " + x.release.name,
          hint: "All " + x.readiness.done + " issue(s) are done — mark the release 'ready' (update_release) so it can be deployed.",
        }));
      const deployable = listReleases(db, { status: "ready" }).map((r): WorkItem => ({
        kind: "issue", id: r.id, title: "Release ready to deploy: " + r.name,
        hint: "Release is 'ready' — trigger the deploy (trigger_deploy) so the deterministic deploy-runner ships it.",
      }));
      return [...draftItems, ...ready, ...deployable];
    }
    case "support": {
      // Triage queue: recent messages in the #support channel (human/agent reports).
      // Excludes the support agent's OWN reports (it must not triage its own
      // output) and threads that already have a reply (handled) so the queue drains.
      const rows = db.query<{ id: number; body: string; author: string; created_at: number }>(
        `SELECT m.id, m.body, u.name AS author, m.created_at FROM messages m
         JOIN channels c ON c.id = m.channel_id
         JOIN users u ON u.id = m.author_id
         WHERE c.name = 'support' AND m.thread_root_id IS NULL
           AND u.role != 'support'
           AND NOT EXISTS (SELECT 1 FROM messages r WHERE r.thread_root_id = m.id)
         ORDER BY m.created_at DESC LIMIT 20`,
      );
      return rows.map((r): WorkItem => {
        const first = r.body.split(/\n/)[0].replace(/^@[A-Za-z0-9_.-]+\s*/, "").slice(0, 80);
        return {
          kind: "message", id: r.id,
          title: (first || "support report") + " (by " + r.author + ")",
          hint: "Triage this report in #support: verify, reproduce if possible, create an issue, reply with the issue reference.",
        };
      });
    }
  }
}
export function updateProjectGit(db: Db, id: number, gitHost: string, gitRepo: string, actor?: ActivityActor): Project | undefined {
  db.run("UPDATE projects SET git_host = ?, git_repo = ?, updated_at = ? WHERE id = ?", gitHost, gitRepo, Date.now(), id);
  const project = db.get<Project>("SELECT * FROM projects WHERE id = ?", id);
  if (project) {
    logActivity(db, {
      ...(actor ?? SYSTEM_ACTOR), action: "project.git_created",
      summary: `git repo created for project "${project.name}" (${gitRepo})`,
      projectId: id,
    });
  }
  return project;
}

export * from "./env-expect.js";
