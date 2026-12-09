import { execFile } from "node:child_process";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createGitHostProvider, type GitHostProvider, type PullRequest, type GitRepo } from "@collective/gitproviders";

/**
 * gitops: run local git operations against a working tree and turn them into
 * pull requests on the configured git host. This is how agents submit code
 * changes for review instead of writing directly to main.
 */

export interface SubmitChangeInput {
  /** Conventional commit message, e.g. "feat: add git tool surface". */
  commitMessage: string;
  /** PR title (defaults to the commit message). */
  title?: string;
  /** PR body / description. */
  body?: string;
  /** Base branch to branch from and target in the PR (default "main"). */
  base?: string;
  /** Explicit branch name. Defaults to a slug derived from the commit message. */
  branch?: string;
  /** Repo owner (defaults to provider defaultOwner or git remote owner). */
  owner?: string;
  /** Repo name (defaults to the git remote repo name). */
  repo?: string;
  /** Optional issue number(s) to reference in the PR body. */
  issues?: number[];
  /** Committer identity used for the commit (name/email). Defaults to "Collective Agent". */
  author?: { name: string; email: string };
}

export interface SubmitChangeResult {
  branch: string;
  commit: string;
  pr: PullRequest;
}

export interface ListPrsInput {
  owner?: string;
  repo?: string;
  state?: "open" | "closed" | "all";
}

export interface OpenPrInput {
  /** Source branch (already pushed to the remote). */
  head: string;
  /** Target branch (default "main"). */
  base?: string;
  title: string;
  body?: string;
  draft?: boolean;
  /** Repo owner (defaults to provider defaultOwner or git remote owner). */
  owner?: string;
  /** Repo name (defaults to the git remote repo name). */
  repo?: string;
}

export interface PrStatusInput {
  owner?: string;
  repo?: string;
  prNumber: number;
}

/**
 * Build the seed README for a freshly provisioned repo: the project's display
 * name as the H1 and the initial project description underneath. Pure, so it
 * can be unit tested.
 */
export function buildSeedReadme(title: string, description?: string): string {
  const desc = description?.trim();
  return desc ? `# ${title.trim()}\n\n${desc}\n` : `# ${title.trim()}\n`;
}

/** README for a provisioned app: what it is + how to run the stand-in server. */
export function buildAppReadme(title: string, description?: string): string {
  return buildSeedReadme(title, description) +
    "\n## Development\n\n" +
    "Run the hello-world server:\n\n" +
    "```bash\nbun run server.ts\n```\n\n" +
    "It listens on http://localhost:3000 by default (override with `PORT`).\n";
}

/** DNS-safe repo/namespace slug. Mirrors the API's create-repo naming rule. */
export function repoSlug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "app";
}

/** The simplest Bun hello-world server. */
export function buildHelloServer(title: string): string {
  return `const title = ${JSON.stringify(title)};\n\n` +
    "Bun.serve({\n" +
    "  port: Number(process.env.PORT ?? 3000),\n" +
    "  hostname: \"0.0.0.0\",\n" +
    "  fetch() {\n" +
    "    return new Response(\`Hello from \${title}!\\n\`, {\n" +
    "      headers: { \"content-type\": \"text/plain; charset=utf-8\" },\n" +
    "    });\n" +
    "  },\n" +
    "});\n" +
    "console.log(\"listening on :\" + (process.env.PORT ?? 3000));\n";
}

/** Stand-in Dockerfile: Bun runtime, fixed internal port 3000. */
export function buildDockerfile(): string {
  return [
    "FROM oven/bun:1.4",
    "WORKDIR /app",
    "COPY server.ts ./",
    "ENV PORT=3000",
    "EXPOSE 3000",
    'CMD ["bun", "run", "server.ts"]',
    "",
  ].join("\n");
}

/** Forgejo Actions build/push workflow (same remote-BuildKit shape as the apps). */
export function buildDockerWorkflow(image: string): string {
  return `name: Build and push image (Forgejo)\n\n` +
    `# Native image build on the home-network k3s runner (central BuildKit, remote\n` +
    `# driver). Registry creds come from the thecollective ORG secrets (inherited by\n` +
    `# every org repo).\n\n` +
    `on:\n` +
    `  push:\n` +
    `    branches: [main]\n` +
    `  workflow_dispatch:\n\n` +
    `env:\n` +
    `  IMAGE: ${image}\n\n` +
    `jobs:\n` +
    `  build:\n` +
    `    runs-on: ubuntu-latest\n` +
    `    steps:\n` +
    `      - name: Check out the repo\n` +
    `        uses: actions/checkout@v4\n` +
    `      - name: Set up Docker Buildx (remote BuildKit)\n` +
    `        uses: docker/setup-buildx-action@v4\n` +
    `        with:\n` +
    `          driver: remote\n` +
    `          endpoint: \${{ env.BUILDKIT_HOST }}\n` +
    `      - name: Log in to Forgejo registry\n` +
    `        uses: docker/login-action@v3\n` +
    `        with:\n` +
    `          registry: forgejo.schell.io\n` +
    `          username: \${{ secrets.REGISTRY_USERNAME }}\n` +
    `          password: \${{ secrets.REGISTRY_PASSWORD }}\n` +
    `      - name: Build and push\n` +
    `        uses: docker/build-push-action@v6\n` +
    `        with:\n` +
    `          context: .\n` +
    `          push: true\n` +
    `          tags: |\n` +
    `            # Only the stable \`main\` tag (mutable, overwritten each build). No\n` +
    `            # sha-<sha> tag — that accumulates an immutable image per build and\n` +
    `            # clutters the registry. Flux image-automation tracks the \`main\`\n` +
    `            # tag's digest to roll the Deployment.\n` +
    `            \${{ env.IMAGE }}:main\n`;
}

/** Files committed to a freshly provisioned app repo. */
export function buildAppRepoFiles(opts: { title: string; description?: string; slug: string; imageRepo: string }): Record<string, string> {
  return {
    "README.md": buildAppReadme(opts.title, opts.description),
    "Dockerfile": buildDockerfile(),
    "server.ts": buildHelloServer(opts.title),
    ".forgejo/workflows/docker.yml": buildDockerWorkflow(opts.imageRepo),
  };
}

/** Gitops manifests for a provisioned app (minimal stateless Bun workload). */
export function buildGitopsAppFiles(opts: { slug: string; imageRepo: string }): Record<string, string> {
  const { slug, imageRepo } = opts;
  const app = `apps/${slug}`;
  const host = `${slug}.schell.io`;
  const labels = `  labels:\n    app.kubernetes.io/name: ${slug}\n    app.kubernetes.io/part-of: thecollective\n`;
  return {
    [`${app}/namespace.yaml`]: `apiVersion: v1\nkind: Namespace\nmetadata:\n  name: ${slug}\n  labels:\n    app.kubernetes.io/part-of: thecollective\n`,
    [`${app}/externalsecret.yaml`]: `apiVersion: external-secrets.io/v1\nkind: ExternalSecret\nmetadata:\n  name: forgejo-registry\n  namespace: ${slug}\nspec:\n  secretStoreRef:\n    kind: ClusterSecretStore\n    name: vault\n  target:\n    name: forgejo-registry\n    template:\n      type: kubernetes.io/dockerconfigjson\n      data:\n        .dockerconfigjson: "{{ .dockerconfigjson }}"\n  data:\n    - secretKey: dockerconfigjson\n      remoteRef:\n        key: secret/cluster/forgejo-registry\n        property: dockerconfigjson\n`,
    [`${app}/deployment.yaml`]: `apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: ${slug}\n  namespace: ${slug}\n${labels}spec:\n  replicas: 1\n  selector:\n    matchLabels:\n      app.kubernetes.io/name: ${slug}\n  template:\n    metadata:\n      labels:\n        app.kubernetes.io/name: ${slug}\n        app.kubernetes.io/part-of: thecollective\n    spec:\n      imagePullSecrets:\n        - name: forgejo-registry\n      containers:\n        - name: ${slug}\n          image: ${imageRepo}:main # {"$imagepolicy": "${slug}:${slug}-main"}\n          imagePullPolicy: Always\n          ports:\n            - containerPort: 3000\n              name: http\n          resources:\n            requests:\n              cpu: 50m\n              memory: 64Mi\n            limits:\n              cpu: 200m\n              memory: 128Mi\n          readinessProbe:\n            httpGet:\n              path: /\n              port: http\n            initialDelaySeconds: 5\n            periodSeconds: 10\n          livenessProbe:\n            httpGet:\n              path: /\n              port: http\n            initialDelaySeconds: 15\n            periodSeconds: 20\n`,
    [`${app}/service.yaml`]: `apiVersion: v1\nkind: Service\nmetadata:\n  name: ${slug}\n  namespace: ${slug}\n${labels}spec:\n  type: ClusterIP\n  selector:\n    app.kubernetes.io/name: ${slug}\n  ports:\n    - name: http\n      port: 3000\n      targetPort: http\n`,
    [`${app}/ingress.yaml`]: `apiVersion: networking.k8s.io/v1\nkind: Ingress\nmetadata:\n  name: ${slug}\n  namespace: ${slug}\n${labels}  annotations:\n    cert-manager.io/cluster-issuer: cloudflare\nspec:\n  ingressClassName: nginx\n  tls:\n    - hosts:\n        - ${host}\n      secretName: ${slug}-tls\n  rules:\n    - host: ${host}\n      http:\n        paths:\n          - path: /\n            pathType: Prefix\n            backend:\n              service:\n                name: ${slug}\n                port:\n                  name: http\n`,
    [`${app}/imagerepository.yaml`]: `apiVersion: image.toolkit.fluxcd.io/v1\nkind: ImageRepository\nmetadata:\n  name: ${slug}\n  namespace: ${slug}\nspec:\n  image: ${imageRepo}\n  interval: 1m\n  provider: generic\n  secretRef:\n    name: forgejo-registry\n  exclusionList:\n  - ^.*\\.sig$\n`,
    [`${app}/imagepolicy.yaml`]: `apiVersion: image.toolkit.fluxcd.io/v1\nkind: ImagePolicy\nmetadata:\n  name: ${slug}-main\n  namespace: ${slug}\nspec:\n  digestReflectionPolicy: Always\n  filterTags:\n    pattern: ^main$\n  imageRepositoryRef:\n    name: ${slug}\n  interval: 1m\n  policy:\n    alphabetical:\n      order: asc\n`,
    [`${app}/imageupdateautomation.yaml`]: `apiVersion: image.toolkit.fluxcd.io/v1\nkind: ImageUpdateAutomation\nmetadata:\n  name: ${slug}\n  namespace: ${slug}\nspec:\n  git:\n    checkout:\n      ref:\n        branch: main\n    commit:\n      author:\n        email: flux@thecollective.local\n        name: flux\n    push:\n      branch: main\n  interval: 1m\n  sourceRef:\n    kind: GitRepository\n    name: thecollective-gitops\n    namespace: thecollective-gitops\n  update:\n    path: ${app}\n    strategy: Setters\n`,
    [`${app}/kustomization.yaml`]: `apiVersion: kustomize.config.k8s.io/v1beta1\nkind: Kustomization\nresources:\n  - namespace.yaml\n  - externalsecret.yaml\n  - deployment.yaml\n  - service.yaml\n  - ingress.yaml\n  - imagerepository.yaml\n  - imagepolicy.yaml\n  - imageupdateautomation.yaml\n`,
  };
}

/** Append the new app to the root gitops kustomization (idempotent). */
export function appendGitopsAppToKustomization(content: string, slug: string): string {
  const entry = `  - apps/${slug}`;
  if (content.includes(entry)) return content;
  if (!/^resources:\s*$/m.test(content)) {
    throw new Error("gitops root kustomization.yaml has no resources: block");
  }
  return content.replace(/^resources:\s*$/m, `resources:\n${entry}`);
}

/** The gitops repo owner/name (env override: GITOPS_REPO=owner/repo). */
export function gitopsRepoFromEnv(env: NodeJS.ProcessEnv = process.env): { owner: string; repo: string } {
  const raw = env.GITOPS_REPO?.trim() || "thecollective/thecollective-gitops";
  const [owner, repo] = raw.split("/", 2);
  if (!owner || !repo) throw new Error(`GITOPS_REPO must be owner/repo (got ${JSON.stringify(raw)})`);
  return { owner, repo };
}

function writeFiles(dir: string, files: Record<string, string>): void {
  for (const [path, content] of Object.entries(files)) {
    const full = join(dir, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
}

const GIT = process.env.GIT_BIN || (existsSync("/usr/bin/git") ? "/usr/bin/git" : "git");

function runGit(cwd: string, args: string[]): string {
  return execFileSync(GIT, args, { cwd, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" });
}

/**
 * Deterministic app-repo seed (no LLM): a new repo gets a `main` branch with a
 * README, a stand-in Bun hello-world server, a Dockerfile, and the Forgejo
 * build/push workflow. Without a base branch, the first dev agent cannot open
 * a PR; without the workflow, the new app would never publish an image.
 */
export function seedProjectRepo(
  repo: Pick<GitRepo, "owner" | "name">,
  pushUrl: string,
  opts: { title: string; description?: string; slug: string; imageRepo: string; author?: { name: string; email: string } },
): void {
  const dir = mkdtempSync(join(tmpdir(), "collective-seed-"));
  const author = opts.author ?? { name: "The Collective", email: "thecollective@thecollective.local" };
  try {
    runGit(dir, ["init", "-q"]);
    runGit(dir, ["checkout", "-q", "-b", "main"]);
    writeFiles(dir, buildAppRepoFiles(opts));
    runGit(dir, ["add", "-A"]);
    runGit(dir, ["-c", "user.name=" + author.name, "-c", "user.email=" + author.email, "commit", "-q", "-m", `chore: seed ${opts.slug} hello-world app and CI`]);
    runGit(dir, ["remote", "add", "origin", pushUrl]);
    runGit(dir, ["push", "-q", "-u", "origin", "main"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Commit the app's gitops manifests directly to the gitops repo main branch.
 * Flux reconciles immediately; the ingress hostname is active before the first
 * image exists. Idempotent: a second call with no changes makes no commit.
 */
export function seedGitopsApp(
  host: Pick<GitHostProvider, "pushUrl">,
  opts: { slug: string; imageRepo: string; gitopsRepo?: { owner: string; repo: string } },
): void {
  const gitops = opts.gitopsRepo ?? gitopsRepoFromEnv();
  const dir = mkdtempSync(join(tmpdir(), "collective-gitops-seed-"));
  try {
    runGit(dir, ["clone", "-q", "--depth", "1", host.pushUrl(gitops.owner, gitops.repo), dir]);
    writeFiles(dir, buildGitopsAppFiles(opts));
    const rootPath = join(dir, "kustomization.yaml");
    writeFileSync(rootPath, appendGitopsAppToKustomization(readFileSync(rootPath, "utf8"), opts.slug));
    if (!runGit(dir, ["status", "--porcelain"]).trim()) return;
    runGit(dir, ["add", "-A"]);
    runGit(dir, ["-c", "user.name=The Collective", "-c", "user.email=thecollective@thecollective.local", "commit", "-q", "-m", `feat(gitops): add ${opts.slug} app manifests`]);
    try {
      runGit(dir, ["push", "-q", "origin", "main"]);
    } catch {
      // Concurrent provisioning can race the direct-main push; rebase once.
      runGit(dir, ["pull", "--rebase", "origin", "main"]);
      runGit(dir, ["push", "-q", "origin", "main"]);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Full provisioning: seed the app repo (README/Dockerfile/server/workflow) and,
 * for a deployable project, commit its gitops app manifests to main.
 */
export function provisionProjectRepo(
  host: Pick<GitHostProvider, "pushUrl">,
  repo: Pick<GitRepo, "owner" | "name">,
  opts: { title: string; description?: string; deployable?: boolean; gitopsRepo?: { owner: string; repo: string } },
): void {
  const slug = repoSlug(repo.name);
  const imageRepo = `forgejo.schell.io/${repo.owner}/${repo.name}`;
  seedProjectRepo(repo, host.pushUrl(repo.owner, repo.name), {
    title: opts.title, description: opts.description, slug, imageRepo,
  });
  if (opts.deployable) {
    seedGitopsApp(host, { slug, imageRepo, gitopsRepo: opts.gitopsRepo });
  }
}
/** A git working directory plus the remote host used to open PRs. */
export class GitWorkspace {
  constructor(
    private readonly workdir: string,
    private readonly provider: GitHostProvider,
    private readonly defaultRepo?: string,
  ) {}

  /** Git host kind (forgejo | github). */
  get kind(): string { return this.provider.kind; }

  /** Run a git command, returning stdout trimmed. Throws with stderr on failure. */
  private git(args: string[]): Promise<string> {
    return new Promise((resolve, reject) => {
      execFile(GIT, args, { cwd: this.workdir }, (err, stdout, stderr) => {
        if (err) {
          reject(new Error((stderr || err.message).trim()));
        } else {
          resolve(stdout.trim());
        }
      });
    });
  }

  /** Owner/repo pair resolved from provider default, then the git remote. */
  private async resolveOwnerRepo(owner?: string, repo?: string): Promise<{ owner: string; repo: string }> {
    const remote = await this.git(["remote", "get-url", "origin"]).catch(() => "");
    // remote: http(s)://host[:port]/owner/repo(.git) or git@host:owner/repo.git
    const match = remote.match(/(?:^|[^\w\d])([^\/:.]+)\/([^\/]+?)(?:\.git)?$/);
    const remoteOwner = match?.[1] || undefined;
    const remoteRepo = match?.[2] || undefined;
    const defaultOwner = this.provider.defaultOwner;
    // Session-level default repo ("owner/name"): the API container has no git
    // remote, so a per-session default derived from the agent's claimed issue or
    // its review-lane item lets every PR tool resolve the right repo without the
    // model guessing (observed: archi's list_prs failed with 'could not
    // determine repo owner/name' because no owner/repo reached the provider).
    const [defOwner, defRepo] = this.defaultRepo ? this.defaultRepo.split("/", 2) : [undefined, undefined];
    const resolvedOwner = owner || remoteOwner || defOwner || defaultOwner || "";
    const resolvedRepo = repo || remoteRepo || defRepo || "";
    return {
      // For the current repo the git remote is authoritative; defaultOwner is
      // only a fallback for repos that don't exist locally yet.
      owner: resolvedOwner,
      repo: resolvedRepo,
    };
  }

  /** Slugify the conventional-commit type+subject into a branch name. */
  private branchNameFromCommit(message: string): string {
    const type = message.match(/^([a-z]+)(?:\([^)]+\))?:/)?.[1] ?? "change";
    const subject = (message.split(":")[1] ?? message)
      .toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
    const suffix = Date.now().toString(36);
    return `${type}/${subject || "change"}-${suffix}`;
  }

  /** Current branch name. */
  async currentBranch(): Promise<string> {
    return this.git(["branch", "--show-current"]);
  }

  /** True when the working tree is clean. */
  async isClean(): Promise<boolean> {
    return (await this.git(["status", "--porcelain"])) === "";
  }

  /**
   * Create a branch from base, commit all current changes, push, and open a PR.
   * Throws if there is nothing to commit.
   */
  async submitChange(input: SubmitChangeInput): Promise<SubmitChangeResult> {
    // submit_change commits the SERVER's working tree, which can sweep unrelated
    // local changes. It is only enabled explicitly (ENABLE_SERVER_SUBMIT=1); the
    // preferred path for agents is their own workspace + open_pr.
    if (process.env.ENABLE_SERVER_SUBMIT !== "1") {
      throw new Error(
        "submit_change is disabled: it commits the server's working tree. " +
        "Set ENABLE_SERVER_SUBMIT=1 to enable, or work in your own clone and use open_pr.",
      );
    }
    const base = input.base ?? "main";
    const branch = input.branch ?? this.branchNameFromCommit(input.commitMessage);
    const { owner, repo } = await this.resolveOwnerRepo(input.owner, input.repo);
    if (!owner || !repo) {
      throw new Error("could not determine repo owner/name from provider or git remote origin");
    }

    // Ensure we start from the base branch and have the latest.
    await this.git(["fetch", "origin"]);
    await this.git(["checkout", base]).catch(async () => {
      // local base may not exist yet (e.g. first run) — fall back to origin/base
      await this.git(["checkout", "-b", base, `origin/${base}`]);
    });
    // Create/reset the feature branch from base.
    await this.git(["checkout", "-B", branch, `origin/${base}`]);

    const dirty = (await this.git(["status", "--porcelain"])) !== "";
    if (!dirty) {
      // Nothing to commit on top of base — clean up the empty branch.
      await this.git(["checkout", base]).catch(() => undefined);
      throw new Error("no changes to submit — working tree is identical to " + base);
    }

    await this.git(["add", "-A"]);
    const author = input.author ?? { name: "Collective Agent", email: "agent@thecollective.local" };
    await this.git([
      "-c", "user.name=" + author.name,
      "-c", "user.email=" + author.email,
      "commit", "-m", input.commitMessage,
    ]);
    await this.git(["push", "-u", "origin", branch]);

    const body = input.body ?? "";
    const issueRefs = input.issues && input.issues.length > 0
      ? body + (body ? "\n\n" : "") + "Closes " + input.issues.map((n) => "#" + n).join(", ") + "."
      : body;

    const pr = await this.provider.openPr(owner, repo, {
      head: branch,
      base,
      title: input.title ?? input.commitMessage,
      body: issueRefs,
    });

    return { branch, commit: "", pr };
  }

  /**
   * Open a PR for an already-pushed branch — no checkout needed, purely the
   * git-host API. This is the tool an agent uses from its own workspace after
   * it cloned a repo, made changes, and pushed them locally.
   */
  async openPr(input: OpenPrInput): Promise<PullRequest> {
    const { owner, repo } = await this.resolveOwnerRepo(input.owner, input.repo);
    if (!owner || !repo) throw new Error("could not determine repo owner/name");
    return this.provider.openPr(owner, repo, {
      head: input.head,
      base: input.base ?? "main",
      title: input.title,
      body: input.body,
      draft: input.draft,
    });
  }

  async listPrs(input: ListPrsInput = {}): Promise<PullRequest[]> {
    const { owner, repo } = await this.resolveOwnerRepo(input.owner, input.repo);
    if (!owner || !repo) throw new Error("could not determine repo owner/name");
    return this.provider.listPrs(owner, repo, { state: input.state });
  }

  /** Recent commits on a repo's default branch (project git log) — lets the
   *  architect check what the project has already built before suggesting a
   *  new feature, so it avoids proposing an existing feature as a duplicate. */
  async listGitLog(input: { owner?: string; repo?: string; limit?: number }): Promise<import("@collective/gitproviders").GitCommit[]> {
    const { owner, repo } = await this.resolveOwnerRepo(input.owner, input.repo);
    if (!owner || !repo) throw new Error("could not determine repo owner/name");
    return this.provider.listCommits(owner, repo, { limit: input.limit });
  }

  async getPrStatus(input: PrStatusInput): Promise<import("@collective/gitproviders").CommitStatus> {
    const { owner, repo } = await this.resolveOwnerRepo(input.owner, input.repo);
    if (!owner || !repo) throw new Error("could not determine repo owner/name");
    return this.provider.getPrStatus(owner, repo, input.prNumber);
  }

  async getPr(input: { owner?: string; repo?: string; prNumber: number }): Promise<import("@collective/gitproviders").PullRequest> {
    const { owner, repo } = await this.resolveOwnerRepo(input.owner, input.repo);
    if (!owner || !repo) throw new Error("could not determine repo owner/name");
    return this.provider.getPr(owner, repo, input.prNumber);
  }

  /** Formal reviews on a PR, newest first (verdict + written feedback). The
   *  rework worker reads these to see exactly why REQUEST_CHANGES was issued. */
  async getPrReviews(input: { owner?: string; repo?: string; prNumber: number }): Promise<import("@collective/gitproviders").PrReview[]> {
    const { owner, repo } = await this.resolveOwnerRepo(input.owner, input.repo);
    if (!owner || !repo) throw new Error("could not determine repo owner/name");
    return this.provider.getPrReviews(owner, repo, input.prNumber);
  }

  async mergePr(input: { owner?: string; repo?: string; prNumber: number }): Promise<import("@collective/gitproviders").PullRequest> {
    const { owner, repo } = await this.resolveOwnerRepo(input.owner, input.repo);
    if (!owner || !repo) throw new Error("could not determine repo owner/name");
    return this.provider.mergePr(owner, repo, input.prNumber);
  }

  async closePr(input: { owner?: string; repo?: string; prNumber: number }): Promise<import("@collective/gitproviders").PullRequest> {
    const { owner, repo } = await this.resolveOwnerRepo(input.owner, input.repo);
    if (!owner || !repo) throw new Error("could not determine repo owner/name");
    return this.provider.closePr(owner, repo, input.prNumber);
  }

  /**
   * Stray-PR sweep (deterministic, no LLM): Forgejo auto-creates a PR for a
   * push landing on refs/pull/<n>/head (a phantom PR whose head ref IS the pull
   * ref — it has no backing feature branch and never registers a board
   * back-link; observed in the #90 rework loop: pebble's rework worker pushed
   * to pull refs, Forgejo opened phantom PRs #196/#197, and the real PR's head
   * never moved). Close every OPEN PR whose head ref is a pull ref, so the
   * pipeline never tracks a PR that cannot be pushed to. Real PRs (head = a
   * branch name) are never touched.
   */
  async closeStrayPrs(input: { owner?: string; repo?: string } = {}): Promise<number[]> {
    const { owner, repo } = await this.resolveOwnerRepo(input.owner, input.repo);
    if (!owner || !repo) throw new Error("could not determine repo owner/name");
    const prs = await this.provider.listPrs(owner, repo, { state: "open" });
    const strays = prs.filter((p) => p.head.startsWith("refs/pull/") || /^pull\/\d+\/head$/.test(p.head));
    const closed: number[] = [];
    for (const p of strays) {
      await this.provider.closePr(owner, repo, p.number);
      closed.push(p.number);
    }
    return closed;
  }

  async reviewPr(input: { owner?: string; repo?: string; prNumber: number; event: "APPROVED" | "REQUEST_CHANGES" | "COMMENT"; body?: string }): Promise<{ id: number; state: string; user: string }> {
    const { owner, repo } = await this.resolveOwnerRepo(input.owner, input.repo);
    if (!owner || !repo) throw new Error("could not determine repo owner/name");
    return this.provider.reviewPr(owner, repo, input.prNumber, input.event, input.body);
  }

  /** Provision a new repository on the git host (manager: project setup). */
  async createRepo(input: {
    name: string; description?: string; private?: boolean; owner?: string;
    readme?: { title?: string; description?: string };
    deployable?: boolean;
    gitopsRepo?: { owner: string; repo: string };
  }): Promise<GitRepo> {
    const repo = await this.provider.createRepo({
      name: input.name,
      description: input.description,
      private: input.private ?? false,
      owner: input.owner,
    });
    // Deterministic provisioning: seed the app repo (README/Dockerfile/server/
    // workflow) BEFORE any agent touches it — otherwise the first dev cannot
    // open a PR against a non-existent main. Deployable projects also get their
    // gitops manifests committed to thecollective-gitops main.
    provisionProjectRepo(this.provider, repo, {
      title: input.readme?.title ?? input.name,
      description: input.readme?.description ?? input.description,
      deployable: input.deployable,
      gitopsRepo: input.gitopsRepo,
    });
    return repo;
  }
}

/** Resolve the git repository root by walking up from a starting directory. */
export function resolveRepoRoot(start: string = process.cwd()): string {
  // stdio piped so a missing .git (e.g. the API container, which has no repo)
  // doesn't spam the parent's console with git's "fatal: not a git repository"
  // on every failed resolution — the caller catches the throw and falls back.
  return execFileSync(GIT, ["rev-parse", "--show-toplevel"], { cwd: start, stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
}

/**
 * Build a GitWorkspace from GIT_HOST_* environment variables, operating on the
 * repository root (or COLLECTIVE_REPO_DIR when set). Returns null when no git
 * host is configured.
 */
export function gitOpsFromEnv(env: NodeJS.ProcessEnv = process.env, opts: { token?: string; defaultRepo?: string } = {}): GitWorkspace | null {
  const kind = (env.GIT_HOST_KIND ?? "") as "forgejo" | "github";
  if (kind !== "forgejo" && kind !== "github") return null;
  const token = opts.token ?? env.GIT_HOST_TOKEN;
  if (!token) return null;
  const provider = createGitHostProvider({
    kind,
    baseUrl: env.GIT_HOST_BASE_URL,
    token,
    defaultOwner: env.GIT_HOST_DEFAULT_OWNER,
  });
  const repoDir = env.COLLECTIVE_REPO_DIR ?? (() => { try { return resolveRepoRoot(); } catch { return process.cwd(); } })();
  return new GitWorkspace(repoDir, provider, opts.defaultRepo);
}


