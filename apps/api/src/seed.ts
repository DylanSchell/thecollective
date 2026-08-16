import { db } from "./db.js";
import { createChannel } from "@collective/chat";
import { createIdea } from "@collective/projects";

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

console.log("Seeded: users, channels, ideas.");
console.log({ ada, archi, devon, managerBot, bob });