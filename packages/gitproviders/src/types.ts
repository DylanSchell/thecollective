export type GitHostKind = "forgejo" | "github";

export interface GitRepo {
  name: string;
  owner: string;
  fullName: string;
  cloneUrl: string;
  defaultBranch: string;
  createdAt: string;
}

export interface GitHostProvider {
  readonly kind: GitHostKind;
  /** Create an empty repository and return its metadata. */
  createRepo(opts: { owner?: string; name: string; description?: string; private?: boolean }): Promise<GitRepo>;
  listRepos(opts?: { owner?: string }): Promise<GitRepo[]>;
  getRepo(owner: string, name: string): Promise<GitRepo | undefined>;
}

export interface GitHostConfig {
  kind: GitHostKind;
  /** Base URL for self-hosted hosts (e.g. https://git.example.com). GitHub ignores this. */
  baseUrl?: string;
  /** API token / personal access token. */
  token: string;
  /** Default org/user owner for created repos. */
  defaultOwner?: string;
}
