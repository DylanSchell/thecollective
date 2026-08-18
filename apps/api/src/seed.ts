import { db } from "./db.js";
import { createChannel } from "@collective/chat";
import { createIdea } from "@collective/projects";
import { createIssue } from "@collective/issues";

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

// Seed the global agent-config row ('*') from LLM_* env at first boot, so the
// resolution chain has a concrete global default. Role rows stay empty (inherit).
const provider = process.env.PI_PROVIDER;
const model = process.env.LLM_MODEL;
const baseUrl = process.env.LLM_BASE_URL;
if (provider || model || baseUrl) {
  db.run(
    `INSERT INTO agent_config (role, provider, model, base_url, enabled, updated_at)
     VALUES ('*', ?, ?, ?, 1, ?)`,
    provider ?? null, model ?? null, baseUrl ?? null, Date.now(),
  );
}

console.log("Seeded: users, channels, ideas, issues.");
console.log({ ada, archi, devon, managerBot, bob });