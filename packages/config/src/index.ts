import type { Db } from "@collective/core";

/**
 * Role & agent runtime configuration (Spec 03).
 *
 * The `agent_config` table holds per-role overrides plus a single global-default
 * row (`'*'`). Each agent's *effective* config is resolved server-side through a
 * shared fallback chain:
 *
 *   role row -> global ('*') row -> env (PI_PROVIDER/LLM_MODEL/LLM_BASE_URL) -> built-in
 *
 * API keys resolve through a shorter chain (role -> global -> env) with no
 * built-in fallback: an empty/missing field means "no API key" so the client
 * never sends a bearer header (or an empty key) for that endpoint.
 */

export const GLOBAL_ROLE = "*";

// Junior role defaults (Spec 05): the secondary, cheaper endpoint hosting only
// qwen36-35b. Used to seed a junior agent_config row at boot so the Settings UI
// can edit it, exactly like any other role. JUNIOR_LLM_* env vars override the
// built-in defaults so the operator can point it at a different endpoint.
export const JUNIOR_ROLE = "junior";
export const JUNIOR_DEFAULT_PROVIDER = "llama-swap";
export const JUNIOR_DEFAULT_MODEL = "qwen36-35b";
export const JUNIOR_DEFAULT_BASE_URL = "http://mac-mini-desktop.local:8080";

export const BUILTIN_PROVIDER = "llama-swap";
export const BUILTIN_MODEL = "deepseek-v4-flash-0731";
export const BUILTIN_BASE_URL = "http://host.docker.internal:8080";

export interface AgentConfigRow {
  role: string;
  provider: string | null;
  model: string | null;
  base_url: string | null;
  api_key: string | null;
  enabled: number;
  updated_at: number;
}

export type FieldSource = "role" | "global" | "env" | "builtin";
export type EnabledSource = "role" | "global" | "default";

export interface EffectiveAgentConfig {
  role: string;
  provider: string;
  model: string;
  base_url: string;
  api_key: string | null;
  enabled: boolean;
  source: {
    provider: FieldSource;
    model: FieldSource;
    base_url: FieldSource;
    api_key: FieldSource;
    enabled: EnabledSource;
  };
}

export interface EnvConfig {
  provider?: string;
  model?: string;
  base_url?: string;
  api_key?: string;
}

// ---------- Store ----------

export function listAgentConfigs(db: Db): AgentConfigRow[] {
  return db.query<AgentConfigRow>(
    "SELECT * FROM agent_config ORDER BY (role = ?) DESC, role ASC",
    GLOBAL_ROLE,
  );
}

export function getAgentConfigRow(db: Db, role: string): AgentConfigRow | undefined {
  return db.get<AgentConfigRow>("SELECT * FROM agent_config WHERE role = ?", role);
}

export interface AgentConfigPatch {
  role: string;
  provider?: string | null;
  model?: string | null;
  base_url?: string | null;
  api_key?: string | null;
  enabled?: number;
}

/** Normalize a stored key: empty/whitespace means "no API key", stored as NULL. */
function normalizeApiKey(key: string | null | undefined): string | null {
  const trimmed = key?.trim();
  return trimmed ? trimmed : null;
}

/**
 * Upsert a single row (role or `'*'` global). Returns the stored row.
 *
 * API key semantics: `undefined` leaves the stored key untouched ("keep"); a
 * `null`/empty string clears it to NULL ("no key"); a non-empty string sets it.
 */
export function upsertAgentConfig(db: Db, cfg: AgentConfigPatch): AgentConfigRow {
  const now = Date.now();
  const apiKey = cfg.api_key === undefined ? undefined : normalizeApiKey(cfg.api_key);
  if (apiKey === undefined) {
    // Keep existing key: insert NULL for a new row, but never overwrite on conflict.
    db.run(
      `INSERT INTO agent_config (role, provider, model, base_url, api_key, enabled, updated_at)
       VALUES (?, ?, ?, ?, NULL, ?, ?)
       ON CONFLICT(role) DO UPDATE SET
         provider = excluded.provider,
         model = excluded.model,
         base_url = excluded.base_url,
         enabled = excluded.enabled,
         updated_at = excluded.updated_at`,
      cfg.role,
      cfg.provider ?? null,
      cfg.model ?? null,
      cfg.base_url ?? null,
      cfg.enabled ?? 1,
      now,
    );
  } else {
    db.run(
      `INSERT INTO agent_config (role, provider, model, base_url, api_key, enabled, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(role) DO UPDATE SET
         provider = excluded.provider,
         model = excluded.model,
         base_url = excluded.base_url,
         api_key = excluded.api_key,
         enabled = excluded.enabled,
         updated_at = excluded.updated_at`,
      cfg.role,
      cfg.provider ?? null,
      cfg.model ?? null,
      cfg.base_url ?? null,
      apiKey,
      cfg.enabled ?? 1,
      now,
    );
  }
  return getAgentConfigRow(db, cfg.role)!;
}

/**
 * Reset the given role rows back to "inherit" by deleting them (the global row
 * is always preserved). Returns the number of rows cleared.
 */
export function clearRoleConfigs(db: Db, roles: readonly string[]): number {
  if (roles.length === 0) return 0;
  const placeholders = roles.map(() => "?").join(",");
  const r = db.run(
    `DELETE FROM agent_config WHERE role IN (${placeholders}) AND role != ?`,
    ...roles,
    GLOBAL_ROLE,
  );
  return Number(r.changes);
}

// ---------- Resolution ----------

/**
 * Seed (or refresh) the junior role row from JUNIOR_LLM_* env vars, falling back
 * to the built-in secondary-endpoint defaults. Idempotent: only writes when a
 * junior row does not yet exist, so an operator's Settings-UI edits win. Returns
 * the stored row.
 */
export function seedJuniorConfig(db: Db, env: NodeJS.ProcessEnv = process.env): AgentConfigRow | undefined {
  const existing = getAgentConfigRow(db, JUNIOR_ROLE);
  if (existing) return existing; // operator-configured row wins
  const provider = env.JUNIOR_LLM_PROVIDER ?? JUNIOR_DEFAULT_PROVIDER;
  const model = env.JUNIOR_LLM_MODEL ?? JUNIOR_DEFAULT_MODEL;
  const baseUrl = env.JUNIOR_LLM_BASE_URL ?? JUNIOR_DEFAULT_BASE_URL;
  return upsertAgentConfig(db, {
    role: JUNIOR_ROLE,
    provider,
    model,
    base_url: baseUrl,
    enabled: env.JUNIOR_LLM_ENABLED === "0" ? 0 : 1,
  });
}

export function envConfig(env: NodeJS.ProcessEnv = process.env): EnvConfig {
  return {
    provider: env.PI_PROVIDER || undefined,
    model: env.LLM_MODEL || undefined,
    base_url: env.LLM_BASE_URL || undefined,
    api_key: env.LLM_API_KEY || env.OPENAI_API_KEY || undefined,
  };
}

/**
 * Resolve the effective agent config for a role through the shared chain:
 * role row -> global row -> env -> built-in.
 */
export function resolveAgentConfig(
  db: Db,
  role: string,
  env: NodeJS.ProcessEnv = process.env,
): EffectiveAgentConfig {
  const roleRow = getAgentConfigRow(db, role);
  const globalRow = getAgentConfigRow(db, GLOBAL_ROLE);
  const envCfg = envConfig(env);

  const pick = <T>(
    roleVal: T | null | undefined,
    globalVal: T | null | undefined,
    envVal: T | undefined,
    builtin: T,
  ): { value: T; source: FieldSource } => {
    if (roleVal != null) return { value: roleVal, source: "role" };
    if (globalVal != null) return { value: globalVal, source: "global" };
    if (envVal != null) return { value: envVal, source: "env" };
    return { value: builtin, source: "builtin" };
  };

  const provider = pick(roleRow?.provider, globalRow?.provider, envCfg.provider, BUILTIN_PROVIDER);
  const model = pick(roleRow?.model, globalRow?.model, envCfg.model, BUILTIN_MODEL);
  const baseUrl = pick(roleRow?.base_url, globalRow?.base_url, envCfg.base_url, BUILTIN_BASE_URL);
  // API key resolves role -> global -> env with no built-in: null means no key.
  const apiKey = pick<string | null>(
    normalizeApiKey(roleRow?.api_key),
    normalizeApiKey(globalRow?.api_key),
    envCfg.api_key ?? null,
    null,
  );

  let enabled: boolean;
  let enabledSource: EnabledSource;
  if (roleRow) {
    enabled = roleRow.enabled !== 0;
    enabledSource = "role";
  } else if (globalRow) {
    enabled = globalRow.enabled !== 0;
    enabledSource = "global";
  } else {
    enabled = true;
    enabledSource = "default";
  }

  return {
    role,
    provider: provider.value,
    model: model.value,
    base_url: baseUrl.value,
    api_key: apiKey.value,
    enabled,
    source: { provider: provider.source, model: model.source, base_url: baseUrl.source, api_key: apiKey.source, enabled: enabledSource },
  };
}

/** Resolve the effective config for every known role (used by the manager GET). */
export function resolveAll(db: Db, roles: readonly string[], env: NodeJS.ProcessEnv = process.env): EffectiveAgentConfig[] {
  return roles.map((role) => resolveAgentConfig(db, role, env));
}

// ---------- API key read-back (masking) ----------

/**
 * Placeholder returned to the web UI when an API key is set, so the raw secret
 * is never dumped to a display/list endpoint. The real value is only exposed on
 * the resolution path that feeds the pi bridge (`/api/agent/config`).
 */
export const MASKED_API_KEY = "\u2022\u2022\u2022\u2022"; // "••••"

/** Mask a stored/effective API key for UI display: marker when set, else null. */
export function maskApiKey(key: string | null | undefined): string | null {
  return key ? MASKED_API_KEY : null;
}
