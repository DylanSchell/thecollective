import type { Db, Idea, Project, ProjectStatus } from "@collective/core";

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

export function listProjects(db: Db): Project[] {
  return db.query<Project>("SELECT * FROM projects ORDER BY updated_at DESC");
}

export function getProject(db: Db, id: number): Project | undefined {
  return db.get<Project>("SELECT * FROM projects WHERE id = ?", id);
}

export function createProject(
  db: Db,
  opts: { name: string; description?: string; ownerId?: number; ideaId?: number; gitHost?: string; gitRepo?: string },
): Project {
  const now = Date.now();
  const { lastInsertRowid } = db.run(
    "INSERT INTO projects (name, description, status, owner_id, idea_id, git_host, git_repo, created_at, updated_at) VALUES (?, ?, 'idea', ?, ?, ?, ?, ?, ?)",
    opts.name, opts.description ?? "", opts.ownerId ?? null, opts.ideaId ?? null,
    opts.gitHost ?? null, opts.gitRepo ?? null, now, now,
  );
  return db.get<Project>("SELECT * FROM projects WHERE id = ?", lastInsertRowid)!;
}

export function updateProjectStatus(db: Db, id: number, status: ProjectStatus): Project | undefined {
  db.run("UPDATE projects SET status = ?, updated_at = ? WHERE id = ?", status, Date.now(), id);
  return db.get<Project>("SELECT * FROM projects WHERE id = ?", id);
}

export function assignProjectOwner(db: Db, id: number, ownerId: number): Project | undefined {
  db.run("UPDATE projects SET owner_id = ?, updated_at = ? WHERE id = ?", ownerId, Date.now(), id);
  return db.get<Project>("SELECT * FROM projects WHERE id = ?", id);
}
