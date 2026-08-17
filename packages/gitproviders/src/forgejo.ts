import { request } from "./http.js";
import type { GitHostConfig, GitRepo, GitHostProvider } from "./types.js";

/** Forgejo and Gitea share the same REST API. */
export class ForgejoProvider implements GitHostProvider {
  readonly kind = "forgejo" as const;
  private base: string;
  private cfg: GitHostConfig;

  constructor(cfg: GitHostConfig) {
    this.cfg = cfg;
    this.base = (cfg.baseUrl ?? "https://git.example.com").replace(/\/$/, "");
  }

  private owner() {
    return this.cfg.defaultOwner ?? this.cfg.token.split(":").pop() ?? "user";
  }

  async createRepo(opts: { name: string; description?: string; private?: boolean }): Promise<GitRepo> {
    // Honor the configured default owner: create under an org when set, else the
    // authenticated user's own namespace.
    const path = this.cfg.defaultOwner
      ? `${this.base}/api/v1/orgs/${encodeURIComponent(this.cfg.defaultOwner)}/repos`
      : `${this.base}/api/v1/user/repos`;
    const data = await request(path, this.cfg.token, {
      method: "POST",
      body: JSON.stringify({ name: opts.name, description: opts.description, private: opts.private ?? false }),
    });
    return {
      name: data.name, owner: data.owner.login, fullName: data.full_name,
      cloneUrl: data.clone_url, defaultBranch: data.default_branch ?? "main",
      createdAt: data.created_at,
    };
  }

  async listRepos(opts?: { owner?: string }): Promise<GitRepo[]> {
    const owner = opts?.owner ?? this.owner();
    const data = await request(`${this.base}/api/v1/repos/search?q=&uid=0`, this.cfg.token);
    return (data.data ?? []).map((r: any) => ({
      name: r.name, owner: r.owner?.login ?? owner, fullName: r.full_name,
      cloneUrl: r.clone_url, defaultBranch: r.default_branch ?? "main", createdAt: r.created_at,
    }));
  }

  async getRepo(owner: string, name: string): Promise<GitRepo | undefined> {
    const data = await request(`${this.base}/api/v1/repos/${owner}/${name}`, this.cfg.token);
    return {
      name: data.name, owner: data.owner.login, fullName: data.full_name,
      cloneUrl: data.clone_url, defaultBranch: data.default_branch ?? "main", createdAt: data.created_at,
    };
  }
}