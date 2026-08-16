import { ForgejoProvider } from "./forgejo.js";
import { GitHubProvider } from "./github.js";
import type { GitHostConfig, GitHostProvider } from "./types.js";

export * from "./types.js";
export { ForgejoProvider } from "./forgejo.js";
export { GitHubProvider } from "./github.js";
export { GitHostError } from "./http.js";
export * from "./env.js";

export function createGitHostProvider(cfg: GitHostConfig): GitHostProvider {
  switch (cfg.kind) {
    case "forgejo": return new ForgejoProvider(cfg);
    case "github": return new GitHubProvider(cfg);
    default: throw new Error(`Unsupported git host kind`);
  }
}