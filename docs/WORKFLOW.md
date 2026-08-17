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

## CI

Forgejo Actions (act_runner) builds and checks every push / PR. See
`.forgejo/workflows/ci.yml` for the pipeline (install -> typecheck -> build).
