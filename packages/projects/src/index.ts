import { createHash } from "node:crypto";
import type { Db, Idea, Project, ProjectStatus, Role } from "@collective/core";
import { listIssues } from "@collective/issues";
import { listReleases, releaseIssues, releaseReadiness } from "@collective/releases";

export function listIdeas(db: Db): Idea[] {
  return db.query<Idea>("SELECT * FROM ideas ORDER BY created_at DESC");
}

export function createIdea(db: Db, opts: { title: string; description?: string; submittedBy?: number }): Idea {
  const { lastInsertRowid } = db.run(
    "INSERT INTO ideas (title, description, submitted_by, status, created_at) VALUES (?, ?, ?, 'open', ?)",
    opts.title, opts.description ?? "", opts.submittedBy ?? null, Date.now(),
  );
  return db.get<Idea>("SELECT * FROM ideas WHERE id = ?", lastInsertRowid)!;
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
  created_at: number; updated_at: number;
}

function rowToProject(row: ProjectRow): Project {
  return {
    id: row.id, name: row.name, description: row.description, status: row.status,
    owner_id: row.owner_id, idea_id: row.idea_id,
    git_host: row.git_host, git_repo: row.git_repo,
    deployable: row.deployable === 1,
    deploy_port: row.deploy_port ?? null,
    created_at: row.created_at, updated_at: row.updated_at,
  };
}

export function listProjects(db: Db): Project[] {
  return db.query<ProjectRow>("SELECT * FROM projects ORDER BY updated_at DESC").map(rowToProject);
}

export function getProject(db: Db, id: number): Project | undefined {
  const row = db.get<ProjectRow>("SELECT * FROM projects WHERE id = ?", id);
  return row ? rowToProject(row) : undefined;
}

export function createProject(
  db: Db,
  opts: { name: string; description?: string; ownerId?: number; ideaId?: number; gitHost?: string; gitRepo?: string; deployable?: boolean; deployPort?: number },
): Project {
  const now = Date.now();
  const { lastInsertRowid } = db.run(
    "INSERT INTO projects (name, description, status, owner_id, idea_id, git_host, git_repo, deployable, deploy_port, created_at, updated_at) VALUES (?, ?, 'idea', ?, ?, ?, ?, ?, ?, ?, ?)",
    opts.name, opts.description ?? "", opts.ownerId ?? null, opts.ideaId ?? null,
    opts.gitHost ?? null, opts.gitRepo ?? null, opts.deployable ? 1 : 0, opts.deployPort ?? null, now, now,
  );
  // Seeding an idea into a project consumes it: an idea that is already turned
  // into a project must not stay in the manager's pending queue ("open") forever.
  if (opts.ideaId != null) {
    db.run("UPDATE ideas SET status = 'seeded' WHERE id = ? AND status = 'open'", opts.ideaId);
  }
  return getProject(db, lastInsertRowid)!;
}

/** Generic project update: only the provided fields change. */
export function updateProject(
  db: Db,
  id: number,
  patch: { name?: string; description?: string; ownerId?: number | null; ideaId?: number | null; gitHost?: string | null; gitRepo?: string | null; deployable?: boolean; deployPort?: number | null; status?: ProjectStatus },
): Project | undefined {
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
  if (patch.status !== undefined) { sets.push("status = ?"); params.push(patch.status); }
  if (sets.length === 0) return getProject(db, id);
  sets.push("updated_at = ?");
  params.push(Date.now(), id);
  db.run("UPDATE projects SET " + sets.join(", ") + " WHERE id = ?", ...params);
  return getProject(db, id);
}

export function updateProjectStatus(db: Db, id: number, status: ProjectStatus): Project | undefined {
  db.run("UPDATE projects SET status = ?, updated_at = ? WHERE id = ?", status, Date.now(), id);
  const row = db.get<ProjectRow>("SELECT * FROM projects WHERE id = ?", id);
  return row ? rowToProject(row) : undefined;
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
      // ONE work item per cycle, deterministically picked — archi never decides
      // what to work on. The single item is the highest-priority todo issue
      // WITHOUT a spec: its job is to write the spec (with a junior/senior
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
      return specTasks.slice(idx, idx + 1).map((i): WorkItem => ({
        kind: "issue", id: i.id, title: i.title,
        hint: "Issue #" + i.id + " has NO SPEC. Write its spec and attach it via update_issue " +
          "(issueId " + i.id + ", spec=<full spec text>, specRank=junior|senior) — the spec is the gate: " +
          "an issue without a spec cannot move to in_progress, and the classification DETERMINISTICALLY " +
          "routes the issue to a junior or senior agent in code — you never assign, the rank does. " +
          "Do exactly this ONE item and nothing else.",
      }));
    }
    case "team-lead":
      return listIssues(db, { status: "todo" }).map((i): WorkItem => ({
        kind: "issue", id: i.id, title: i.title, hint: "Unassigned task: assign it to a developer on the board.",
      }));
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
      return projects.map((p): WorkItem => ({
        kind: "project", id: p.id, title: p.name, hint: "Write documentation for end users, developers, and agents.",
      }));
    case "marketing":
      return projects.filter((p) => p.status !== "idea").map((p): WorkItem => ({
        kind: "project", id: p.id, title: p.name, hint: "Market this project / build a landing page.",
      }));
    case "devops":
      // The DEPLOY lane is devops' queue to SUPERVISE, not execute: a verified merge is
      // the only thing that enters it, and the no-LLM deploy-runner owns every ship from
      // there (runbook -> verify over HTTP -> done), including the platform self-deploy.
      // DevOpsBot verifies shipped state and escalates stuck items — it never ships by
      // hand or marks an unshipped issue done. in_progress/review entries are context for
      // that supervision, not work to implement.
      return [...listIssues(db, { status: "deploy" }), ...listIssues(db, { status: "in_progress" }), ...listIssues(db, { status: "review" })].map((i): WorkItem => ({
        kind: "issue", id: i.id, title: i.title,
        hint: i.status === "deploy"
          ? "Deploy-lane item — SUPERVISE, do NOT ship: the no-LLM deploy-runner owns this ship deterministically (build -> verify over HTTP -> move to done), including the platform self-deploy. Do NOT run the deploy yourself and do NOT mark it done before the ship is verified — a false 'done' silently loses unshipped work. Verify the shipped state over HTTP (or docker ps); if the item is STUCK in the deploy lane, diagnose safely (is thecollective-deploy-runner running? what do its logs say?) and escalate in #management with your findings."
          : "In-flight board work — context for your deployment supervision only: you never implement or review it; note its state only if it affects a deployment.",
      }));
    case "release": {
      // Release manager pending work (Spec 06): group issues into draft releases,
      // promote releases whose issues are all done to 'ready', and trigger the
      // deploy of ready releases. Deploying releases past a timeout get flagged.
      const drafts = listReleases(db, { status: "draft" }).map((r): WorkItem => ({
        kind: "issue", id: r.id, title: "Release (draft): " + r.name,
        hint: "Draft release — group open issues into it (assign_issue_to_release) and set a name/description (update_release).",
      }));
      const ready = listReleases(db).map((r) => ({ release: r, readiness: releaseReadiness(db, r.id) }))
        .filter((x) => x.readiness.allDone && x.release.status === "draft")
        .map((x): WorkItem => ({
          kind: "issue", id: x.release.id, title: "Release ready to ship: " + x.release.name,
          hint: "All " + x.readiness.done + " issue(s) are done — mark the release 'ready' (update_release) so it can be deployed.",
        }));
      const deployable = listReleases(db).map((r) => ({ release: r, readiness: releaseReadiness(db, r.id) }))
        .filter((x) => x.release.status === "ready")
        .map((x): WorkItem => ({
          kind: "issue", id: x.release.id, title: "Release ready to deploy: " + x.release.name,
          hint: "Release is 'ready' — trigger the deploy (trigger_deploy) so the deterministic deploy-runner ships it.",
        }));
      return [...drafts, ...ready, ...deployable];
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
export function updateProjectGit(db: Db, id: number, gitHost: string, gitRepo: string): Project | undefined {
  db.run("UPDATE projects SET git_host = ?, git_repo = ?, updated_at = ? WHERE id = ?", gitHost, gitRepo, Date.now(), id);
  return db.get<Project>("SELECT * FROM projects WHERE id = ?", id);
}
