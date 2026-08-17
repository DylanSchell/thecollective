import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface PiSessionTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface PiSession {
  baseUrl: string;
  token: string;
  identity: string;
  role: string;
  userId?: number;
  systemPrompt?: string;
  tools: PiSessionTool[];
}

/** Load the session from COLLECTIVE_SESSION file, else from COLLECTIVE_* env vars. */
export function loadSession(): PiSession | null {
  const file = process.env.COLLECTIVE_SESSION;
  if (file) {
    try {
      return JSON.parse(readFileSync(file, "utf8")) as PiSession;
    } catch {
      return null;
    }
  }
  const baseUrl = process.env.COLLECTIVE_BASE_URL ?? "http://localhost:3000";
  const token = process.env.COLLECTIVE_TOKEN;
  if (!token) return null;
  return {
    baseUrl, token,
    identity: process.env.COLLECTIVE_IDENTITY ?? "?",
    role: process.env.COLLECTIVE_ROLE ?? "?",
    tools: [],
  };
}

/** Persist a session to a temp file for the pi child process, returning the path. */
export function writeSession(session: PiSession): string {
  const file = join(tmpdir(), "collective-pi-session-" + process.pid + "-" + Date.now() + ".json");
  writeFileSync(file, JSON.stringify(session), "utf8");
  return file;
}

/** Connect to The Collective as an identity and resolve a session. */
export async function connectSession(baseUrl: string, identity: string): Promise<PiSession> {
  const res = await fetch(baseUrl.replace(/\/$/, "") + "/api/agent/session", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ identity }),
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error("connect failed " + res.status + ": " + body);
  }
  const data = (await res.json()) as {
    token: string; role: string; userId: number; systemPrompt: string;
    tools: PiSessionTool[];
  };
  return { baseUrl, token: data.token, identity, role: data.role, userId: data.userId, systemPrompt: data.systemPrompt, tools: data.tools };
}

export function removeSession(file: string): void {
  try { rmSync(file, { force: true }); } catch {}
}