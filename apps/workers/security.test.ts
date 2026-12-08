// Security regression tests for issue #110:
// "Workers can read EVERY identity's Forgejo token" (impersonation).
//
// The k8s model: each agent-worker Job references ONLY its own identity's
// per-identity Secret (forgejo-token-<localpart>) via FG_TOKEN secretKeyRef.
// No identity->token map is mounted or read by app code; a worker holds exactly
// one credential — its own — and structurally cannot impersonate another
// identity on git.
import { describe, it, expect } from "bun:test";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { workerJobSpec, tokenSecretName } from "./src/dispatcher.js";

const ROOT = join(__dirname, "..", "..");
const COMPOSE = join(ROOT, "docker-compose.yml");
const ENTRYPOINT = join(ROOT, "apps", "workers", "agent-entrypoint.sh");

describe("issue #110 — workers hold exactly one token, their own (impersonation is structurally impossible)", () => {
  it("tokenSecretName maps an identity email to its own per-identity Secret", () => {
    expect(tokenSecretName("rex@thecollective.com")).toBe("forgejo-token-rex");
    expect(tokenSecretName("devon@thecollective.com")).toBe("forgejo-token-devon");
  });

  it("workerJobSpec injects FG_TOKEN ONLY via the identity's own Secret (secretKeyRef), never a map or a plain value", () => {
    const spec = workerJobSpec({
      identity: "rex@thecollective.com", repo: "thecollective/aircade", issueId: 42,
      reviewPr: null, reworkPr: null, reworkPrBranch: null, endpoint: "https://llama-swap.schell.io/v1",
    });
    const env = spec.spec.template.spec.containers[0].env;
    const fg = env.find((e: any) => e.name === "FG_TOKEN");
    expect(fg).toBeDefined();
    // Must be a Secret reference to the identity's OWN secret — never a literal value.
    expect(fg.valueFrom?.secretKeyRef?.name).toBe("forgejo-token-rex");
    expect(fg.valueFrom?.secretKeyRef?.key).toBe("token");
    expect(fg.value).toBeUndefined();
    // No other identity's secret is referenced anywhere in the Job env.
    const refs = env.filter((e: any) => e.valueFrom?.secretKeyRef).map((e: any) => e.valueFrom.secretKeyRef.name);
    expect(refs).toEqual(["forgejo-token-rex"]);
  });

  it("workerJobSpec does not mount any tokens map / shared tokens volume", () => {
    const spec = workerJobSpec({
      identity: "devon@thecollective.com", repo: null, issueId: null,
      reviewPr: null, reworkPr: null, reworkPrBranch: null, endpoint: null,
    });
    const json = JSON.stringify(spec);
    expect(json).not.toContain("forgejo-tokens.json");
    expect(json).not.toContain("FORGEJO_TOKENS_FILE");
    expect(json).not.toContain("/run/secrets");
    expect(json).not.toContain("tokens.json");
  });

  it("compose: agent-worker does NOT mount or reference the all-identities tokens file", () => {
    const yaml = readFileSync(COMPOSE, "utf8");
    const block = serviceBlock(yaml, "agent-worker");
    expect(block).not.toContain("/run/secrets/forgejo-tokens.json");
    expect(block).not.toContain("FORGEJO_TOKENS_FILE");
    expect(block).not.toContain("FORGEJO_TOKENS_HOST_FILE");
  });

  it("compose: the devops-worker service was removed (deploy lane owned by the deterministic deploy-runner)", () => {
    const yaml = readFileSync(COMPOSE, "utf8");
    expect(yaml).not.toMatch(/^  devops-worker:/m);
  });

  it("entrypoint provisions git credentials from FG_TOKEN only — no tokens-file fallback exists", () => {
    const sh = readFileSync(ENTRYPOINT, "utf8");
    expect(sh).toContain("FG_TOKEN");
    // The worker must never read the all-identities file: no reference to it,
    // and no node -e that parses a token map.
    expect(sh).not.toContain("FORGEJO_TOKENS_FILE");
    expect(sh).not.toContain("forgejo-tokens.json");
    expect(sh).not.toContain("readFileSync(process.env.FORGEJO_TOKENS_FILE");
  });
});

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
