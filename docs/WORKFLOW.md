# Development Workflow

This project's source of truth is the Forgejo org repo. All new feature work flows
through branches and merges on Forgejo.

## Branching

- Feature branches are created from `main`.
- Naming: `feature/<short-name>`, `fix/<short-name>`, `chore/<short-name>`,
  `docs/<short-name>`, `refactor/<short-name>`.
- Example: `feature/agent-dashboard`, `fix/git-org-repos`.

## Conventional commits

Commit messages follow [Conventional Commits](https://www.conventionalcommits.org/):

```
type(scope): subject
```

- Types: `feat`, `fix`, `refactor`, `docs`, `chore`, `test`, `build`, `ci`, `perf`.
- `scope` is optional but encouraged (e.g. `feat(api):`, `fix(gitproviders):`).
- Imperative subject, lowercase, no trailing period.

## Merging

- When a feature is complete and verified, the branch is merged into `main`.
- **Review gate:** if there is any uncertainty about whether something should land
  (design decisions, risky changes, new public surface), the user is asked to review
  the branch on Forgejo *before* merging.
- Routine, low-risk, well-understood changes may be merged directly after CI passes.

### CI gate on merges (agent responsibility)

The agent is **responsible for tracking every PR's CI run** and must **not merge a
PR until its required CI check is green**. Concretely:

- Watch the status check on the PR head before merging.
- If the check is pending/running, wait for it to finish.
- If it fails, do not merge - fix, push to the branch, and wait for a green re-run.
- Merging with a red or missing CI check is a workflow violation.

## CI

Forgejo Actions (act_runner) builds and checks every push / PR on the self-hosted
runner (`mac-studio`, docker-in-dind). See `.forgejo/workflows/ci.yml` for the
pipeline (install -> typecheck -> build).

`main` is protected (enforced on Forgejo): direct pushes are blocked, the required
status check `CI / build (pull_request)` must pass, and 1 approval is required.
So all changes land via a branch + PR with a green CI run and a review.
