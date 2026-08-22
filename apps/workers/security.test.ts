// Security regression tests for issue #110:
// "Workers can read EVERY identity's Forgejo token" (impersonation).
//
// The fix: the all-identities tokens file (forgejo-agent-tokens.json) is NEVER
// mounted into a worker container. Instead the dispatcher (trusted infra, no
// LLM) resolves the dispatched identity's OWN token and injects it as a single
// FG_TOKEN env var, scoped per dispatched identity. A worker therefore holds
// exactly one credential — its own — and structurally cannot impersonate
// another identity on git.
import { describe, it, expect } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { identityToken } from "./dispatcher.mjs";

const ROOT = join(__dirname, "..", "..");
const COMPOSE = join(ROOT, "docker-compose.yml");
const ENTRYPOINT = join(ROOT, "apps", "workers", "agent-entrypoint.sh");

const ALL_IDENTITY_TOKENS = {
  devon: "devon-token",
  archi: "archi-token",
  managerbot: "managerbot-token",
  supportbot: "supportbot-token",
  devopsbot: "devopsbot-token",
  juniorbot: "juniorbot-token",
  vitruvius: "vitruvius-token",
  rex: "rex-token",
  pebble: "pebble-token",
};

/** Extract one top-level compose service block (2-space-indent `name:` -> next). */
function serviceBlock(yaml: string, name: string): string {
  const start = yaml.indexOf(`  ${name}:`);
  expect(start, `compose service '${name}' not found`).toBeGreaterThanOrEqual(0);
  const lines = yaml.slice(start).split("\n");
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (i > 0 && /^  [A-Za-z0-9_-]+:/.test(lines[i])) break; // next service at same indent
    out.push(lines[i]);
  }
  return out.join("\n");
}

describe("issue #110 — workers hold exactly one token, their own (impersonation is structurally impossible)", () => {
  it("identityToken returns exactly the identity's own token (single value), never another identity's", () => {
    const dir = mkdtempSync(join(tmpdir(), "tokens-"));
    try {
      const file = join(dir, "tokens.json");
      writeFileSync(file, JSON.stringify(ALL_IDENTITY_TOKENS));
      // rex gets exactly rex's token — nothing else.
      expect(identityToken("rex@thecollective.com", file)).toBe("rex-token");
      expect(identityToken("devon@thecollective.com", file)).toBe("devon-token");
      // an unknown identity yields nothing (no token to inject).
      expect(identityToken("ghost@thecollective.com", file)).toBe("");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("identityToken is empty when no tokens file is available (workers never have one)", () => {
    expect(identityToken("devon@thecollective.com", "")).toBe("");
    expect(identityToken("devon@thecollective.com", null as any)).toBe("");
    expect(identityToken("devon@thecollective.com", "/nonexistent/tokens.json")).toBe("");
  });

  it("compose: agent-worker does NOT mount or reference the all-identities tokens file", () => {
    const yaml = require("node:fs").readFileSync(COMPOSE, "utf8");
    const block = serviceBlock(yaml, "agent-worker");
    expect(block).not.toContain("/run/secrets/forgejo-tokens.json");
    expect(block).not.toContain("FORGEJO_TOKENS_FILE");
    expect(block).not.toContain("FORGEJO_TOKENS_HOST_FILE");
  });

  it("compose: devops-worker does NOT mount or reference the all-identities tokens file", () => {
    const yaml = require("node:fs").readFileSync(COMPOSE, "utf8");
    const block = serviceBlock(yaml, "devops-worker");
    expect(block).not.toContain("/run/secrets/forgejo-tokens.json");
    expect(block).not.toContain("FORGEJO_TOKENS_FILE");
    expect(block).not.toContain("FORGEJO_TOKENS_HOST_FILE");
  });

  it("compose: the dispatcher (trusted infra) mounts the tokens file to inject per-identity tokens", () => {
    const yaml = require("node:fs").readFileSync(COMPOSE, "utf8");
    const block = serviceBlock(yaml, "dispatcher");
    expect(block).toContain("FORGEJO_TOKENS_FILE: /run/secrets/forgejo-tokens.json");
    expect(block).toContain(":/run/secrets/forgejo-tokens.json:ro");
  });

  it("entrypoint provisions git credentials from FG_TOKEN only — no tokens-file fallback exists", () => {
    const sh = require("node:fs").readFileSync(ENTRYPOINT, "utf8");
    expect(sh).toContain('FG_TOKEN');
    // The worker must never read the all-identities file: no reference to it,
    // and no node -e that parses a token map.
    expect(sh).not.toContain("FORGEJO_TOKENS_FILE");
    expect(sh).not.toContain("forgejo-tokens.json");
    expect(sh).not.toContain("readFileSync(process.env.FORGEJO_TOKENS_FILE");
  });
});
