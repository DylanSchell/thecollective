import { db } from "./db.js";
import type { Db, Role } from "@collective/core";
import { createChannel } from "@collective/chat";
import { createIdea } from "@collective/projects";
import { createIssue } from "@collective/issues";

/** Standard agent identities, keyed by email (local-part = Forgejo username). */
export const AGENT_USERS: { name: string; email: string; role: Role }[] = [
  { name: "ManagerBot", email: "managerbot@thecollective.com", role: "manager" },
  { name: "Archi", email: "archi@thecollective.com", role: "architect" },
  { name: "Devon", email: "devon@thecollective.com", role: "developer" },
  { name: "SupportBot", email: "supportbot@thecollective.com", role: "support" },
  { name: "DevOpsBot", email: "devopsbot@thecollective.com", role: "devops" },
];

/**
 * Idempotent bootstrap: ensure every standard agent identity exists (agents added
 * after the original seed — e.g. support/devops — are created on boot, not only in
 * fresh installs). Returns the number of users created.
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

const existing = db.get<{ n: number }>("SELECT COUNT(*) AS n FROM users")?.n ?? 0;
if (existing > 0) {
  console.log("Already seeded. Skipping.");
  process.exit(0);
}

const now = Date.now();
const ins = (name: string, email: string, role: string, kind: "human" | "agent") => {
  const { lastInsertRowid } = db.run(
    "INSERT INTO users (name, email, role, kind, created_at) VALUES (?, ?, ?, ?, ?)",
    name, email, role, kind, now,
  );
  return lastInsertRowid;
};

const ada = ins("Ada", "ada@thecollective.com", "manager", "human");
const archi = ins("Archi", "archi@thecollective.com", "architect", "agent");
const devon = ins("Devon", "devon@thecollective.com", "developer", "agent");
const managerBot = ins("ManagerBot", "managerbot@thecollective.com", "manager", "agent");
const bob = ins("Bob", "bob@thecollective.com", "developer", "human");

createChannel(db, "general");
createChannel(db, "management");
createChannel(db, "support");

createIdea(db, {
  title: "A CLI for the Collective",
  description: "A command-line tool that lets developers and agents talk to the Collective from a terminal.",
  submittedBy: ada,
});
createIdea(db, {
  title: "Public marketing site",
  description: "A landing page that markets the Collective and its projects.",
  submittedBy: ada,
});

createIssue(db, { title: "Design the CLI command surface", description: "Map the Collective interfaces to CLI subcommands.", priority: "high", assigneeId: devon });
createIssue(db, { title: "Implement chat via the CLI", description: "Read and post messages from the terminal.", priority: "medium", assigneeId: devon });
createIssue(db, { title: "Write the landing page copy", description: "Draft marketing copy for the public site.", priority: "low" });

console.log("Seeded: users, channels, ideas, issues.");
console.log({ ada, archi, devon, managerBot, bob });