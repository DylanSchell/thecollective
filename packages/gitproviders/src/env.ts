import { createGitHostProvider } from "./index.js";
import type { GitHostConfig, GitHostKind, GitHostProvider } from "./types.js";

/** Read a Git host configuration from GIT_HOST_* environment variables. */
export function gitHostConfigFromEnv(env: NodeJS.ProcessEnv = process.env): GitHostConfig | null {
  const kind = (env.GIT_HOST_KIND ?? "") as GitHostKind;
  if (kind !== "forgejo" && kind !== "github") return null;
  if (!env.GIT_HOST_TOKEN) return null;
  return {
    kind,
    baseUrl: env.GIT_HOST_BASE_URL,
    token: env.GIT_HOST_TOKEN,
    defaultOwner: env.GIT_HOST_DEFAULT_OWNER,
  };
}

/** Returns a configured provider or null when no git host is available. */
export function gitHostFromEnv(env: NodeJS.ProcessEnv = process.env): GitHostProvider | null {
  const cfg = gitHostConfigFromEnv(env);
  return cfg ? createGitHostProvider(cfg) : null;
}
