import { request } from "./http.js";
import type { GitHostConfig, GitRepo, GitHostProvider } from "./types.js";

const BASE = "https://api.github.com";

export class GitHubProvider implements GitHostProvider {
  readonly kind = "github" as const;
  private cfg: GitHostConfig;

  constructor(cfg: GitHostConfig) {
    this.cfg = cfg;
  }

  private owner() {
    return this.cfg.defaultOwner ?? "user";
  }

  async createRepo(opts: { name: string; description?: string; private?: boolean }): Promise<GitRepo> {
    const data = await request(`${BASE}/user/repos`, this.cfg.token, {
      method: "POST",
      body: JSON.stringify({ name: opts.name, description: opts.description, private: opts.private ?? false }),
    });
    return this.map(data);
  }

  async listRepos(opts?: { owner?: string }): Promise<GitRepo[]> {
    const owner = opts?.owner ?? this.owner();
    const data = await request(`${BASE}/users/${owner}/repos?per_page=100`, this.cfg.token);
    return (data as any[]).map((r) => this.map(r));
  }

  async getRepo(owner: string, name: string): Promise<GitRepo | undefined> {
    const data = await request(`${BASE}/repos/${owner}/${name}`, this.cfg.token);
    return this.map(data);
  }

  private map(r: any): GitRepo {
    return {
      name: r.name, owner: r.owner?.login ?? this.owner(), fullName: r.full_name,
      cloneUrl: r.clone_url, defaultBranch: r.default_branch ?? "main", createdAt: r.created_at,
    };
  }
}
