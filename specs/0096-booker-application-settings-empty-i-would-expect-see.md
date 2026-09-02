# Feature request: The booker application settings are empty, I would expect to see the needed/opti

> **Board spec archive — source ticket:** The Collective board issue **#327** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#276** · created 2026-08-31.

## Original request

## Feature request
**Submitted via:** public feature-request form

The booker application settings are empty, I would expect to see the needed/optional environment variables there.

---

## Spec

# Spec: Show expected/required/optional environment variables on the project settings screen

## Overview
The Collective already ships a per-project deployment-config screen (issue #185) where the operator can edit the environment variables passed to a deployable app's container (`-e KEY=VALUE`). For an app like **Booker** the screen is empty: `env_vars` is `{}`, and there is no indication of which environment variables the application actually needs. The operator has to know them by heart. This spec makes that screen useful: for a deployable application project it displays the application's **expected** environment variables — derived deterministically from the app's own repo — split into **required** and **optional**, with a short description and a default value where known, alongside the operator's currently-configured values (which remain editable exactly as today).

This is an improvement to the existing deploy-config screen in the Collective platform (thecollective/thecollective). It does not change how containers are run.

## Non-goals / explicit avoids
- NOT a change to the deploy-runner's `docker run` command or how env vars are injected.
- NOT secret management / encryption / masking of secret values (out of scope; the operator can still type values as today).
- NOT a runtime health check of whether a missing var breaks the app.
- Does not require the app repo to change; the feature degrades gracefully when no declaration exists.

## Where the expected env vars come from (deterministic, no LLM)
Derive the expected list from the application project's repository (resolved from `Project.git_repo`). Precedence, first match wins:

1. **`env.example.json`** at the repo root — an explicit machine-readable declaration:
   ```json
   {
     "PORT":            { "required": true,  "description": "HTTP listen port", "default": "8088" },
     "HOST":            { "required": false, "description": "Bind address",     "default": "0.0.0.0" },
     "LLM_BASE_URL":    { "required": true,  "description": "LLM OpenAI-compatible base URL" },
     "CACHE_DIR":       { "required": false, "description": "Persistent cache dir" }
   }
   ```
   This is the most precise source (required/optional + description + default).
2. **`.env.example` / `.env.sample`** at the repo root — parsed as `KEY=VALUE` lines; `# required` on the line (or a trailing `# required` comment) marks it required; a `# description: ...` trailing comment or a preceding `#` comment block supplies the description. Default value = the `VALUE` if present, else blank.
3. **Source scan fallback** — recursively scan tracked source files in the repo for `process.env.KEY` / `Bun.env.KEY` / `Deno.env.get("KEY")` references and list the keys found as **required-unknown** (no required/optional classification, no description). This keeps the feature useful even when the app ships no example file.
4. If none of the above yields anything, the screen shows a helpful **empty state** (a short explanatory message + a "How to declare env vars" hint linking to `env.example.json` / `.env.example`) instead of a bare blank page.

## Pure, dependency-free helpers (unit-tested, no I/O)
- `parseEnvExample(content: string)` → `{ key, required, description, default }[]` from `.env.example`/`.env.sample` text. Handles comments, blank lines, inline comments, `KEY=VALUE` with optional quotes, and the `# required` / `# description:` markers. Deterministic ordering (as authored, then by key).
- `parseEnvExampleJson(content: string)` → same shape from the JSON form; validates the schema, tolerates missing fields.
- `scanEnvRefs(sources: string[])` → ordered set of env keys referenced in source text via `process.env.`, `Bun.env.`, `Deno.env.get(`.
- `classifyEnv(expected, configured)` → for each expected key, whether it is currently configured and whether it is satisfied (required + unset → "missing"); deterministic.

## Data model
No new persisted schema required. The expected list is **derived at read time** from the repo (via the git host) and combined with the already-persisted `projects.env_vars` JSON column. `Project.env_vars` remains the single source of truth for configured values and is unchanged. (Optionally cache the parsed expected list with a TTL to avoid a git read on every load.)

## API
New read-only endpoint `GET /api/projects/:id/env-config` returning:
```json
{
  "configured": { "PORT": "8088" },
  "expected": [
    { "key": "PORT", "required": true, "description": "HTTP listen port", "default": "8088",
      "configured": true, "missing": false },
    { "key": "LLM_BASE_URL", "required": true, "configured": false, "missing": true }
  ]
}
```
- `configured` mirrors the existing `projects.env_vars` (unchanged write path via `updateProject.envVars`).
- `expected` is derived by the helpers above, ordered deterministically (required-first then by key).
- Empty/undetermined projects return `expected: []` with an `emptyState: "none" | "scan-empty" | "no-repo"` hint so the UI can render the right message.

## UI (existing deploy-config screen, enhanced)
On the ProjectConfig modal / settings screen for a deployable project:
- A new **"Environment variables"** section header shows the expected vars in a table: **KEY** | **Required/Optional badge** | **Description** | **Default** | **Configured value** (current value or a "not set" placeholder).
- Required-but-unset vars render with a highlighted "missing" badge so the operator immediately sees what to fill in.
- The existing per-key edit controls (add/edit/delete value) are unchanged and still write to `env_vars`.
- A "declared in <env.example.json|.env.example|source scan>" caption tells the operator where the expected list came from.
- When `expected` is empty, render the helpful empty state described above rather than a blank page.

## Acceptance criteria
1. Opening the deploy-config screen for a deployable project whose repo declares env vars shows the expected variables with required/optional badges, description, default, and current value — no longer an empty page.
2. Required-but-unconfigured variables are visibly flagged as missing; the operator can still add/edit/delete values exactly as today (write path unchanged).
3. The expected list is deterministic and derived with no LLM call; `parseEnvExample`, `parseEnvExampleJson`, and `scanEnvRefs` are unit-tested (comments, inline comments, required/description markers, quotes, empty/blank input, ordering, scan of the three reference syntaxes).
4. A project with no declaration and no scanable references renders a helpful empty state, not a blank screen.
5. No change to deploy-runner behavior or the persisted `env_vars` model; existing configured env vars still deploy as before.

## Test plan
- `parseEnvExample`: empty string, comments/blank lines, `# required` and `# description:` markers, inline comments, quoted values, deterministic ordering, malformed lines skipped.
- `parseEnvExampleJson`: valid doc, missing optional fields, invalid JSON rejected gracefully.
- `scanEnvRefs`: `process.env.X`, `Bun.env.Y`, `Deno.env.get("Z")`, dedupe, ordering, no false positives.
- `classifyEnv`: required+unset → missing; optional+unset → not missing; set → configured.
- API: `env-config` merges configured + expected, empty-state hint for undetermined project, deterministic order.
- Web: table renders badges/description/default/missing flags; edit controls still write `env_vars`; empty-state message shows for `expected: []`.

