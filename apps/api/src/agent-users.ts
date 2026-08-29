import type { Db, Role } from "@collective/core";

/** Standard agent identities, keyed by email (local-part = Forgejo username). */
export const AGENT_USERS: { name: string; email: string; role: Role }[] = [
  { name: "ManagerBot", email: "managerbot@thecollective.com", role: "manager" },
  { name: "Archi", email: "archi@thecollective.com", role: "architect" },
  { name: "Vitruvius", email: "vitruvius@thecollective.com", role: "architect" },
  { name: "Devon", email: "devon@thecollective.com", role: "developer" },
  { name: "Rex", email: "rex@thecollective.com", role: "developer" },
  { name: "DocBot", email: "docbot@thecollective.com", role: "documentation" },
  { name: "SupportBot", email: "supportbot@thecollective.com", role: "support" },
  { name: "JuniorBot", email: "juniorbot@thecollective.com", role: "junior" },
  { name: "Pebble", email: "pebble@thecollective.com", role: "junior" },
  { name: "ReleaseBot", email: "releasebot@thecollective.com", role: "release" },
];

/**
 * Idempotent bootstrap: ensure every standard agent identity exists (agents added
 * after the original seed — e.g. support/devops — are created on boot, not only in
 * fresh installs). Returns the number of users created.
 *
 * NOTE: lives in its own module (not seed.ts) because seed.ts has top-level side
 * effects (it process.exit()s on an already-seeded DB) that would kill the API if
 * merely imported.
 */
export function ensureAgentUsers(target: Db): number {
  let created = 0;
  const now = Date.now();
  for (const u of AGENT_USERS) {
    const exists = target.get<{ id: number }>("SELECT id FROM users WHERE email = ?", u.email);
    if (!exists) {
      target.run("INSERT INTO users (name, email, role, kind, created_at) VALUES (?, ?, ?, 'agent', ?)", u.name, u.email, u.role, now);
      created++;
    }
  }
  return created;
}
