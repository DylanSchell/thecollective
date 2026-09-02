# Feature request: Improve the deployer system prompt. it seems confused about it's responsibilitie

> **Board spec archive — source ticket:** The Collective board issue **#105** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#224** · created 2026-08-21.

## Original request

## Feature request
**Submitted via:** public feature-request form

Improve the deployer system prompt. it seems confused about it's responsibilities, especially when it comes to self deploy.

I see chain of thought messages like "Actually, let me reconsider. Since the deploy-runner is running and handles this deterministically, maybe my job is to just verify and move it to done. But the task explicitly says deploy it, verify over HTTP, then move to done."

It should be clarified in the system prompt exactly what the expectation is in these cases ( should devopsbot just move the ticket that causes deployment, or something else ) this information should be researched in the codebase. This is a critical part of the collective, since self-update is a risky operation, and it should at all times be performed in a deterministic and safe way.

---

## Spec

# Spec: Clarify the deployer (devopsbot) system prompt around self-deploy responsibilities

## Context / Problem
The deployer agent's system prompt is ambiguous about its responsibilities in the **self-deploy** flow. It produces confused chain-of-thought like:

> "Actually, let me reconsider. Since the deploy-runner is running and handles this deterministically, maybe my job is to just verify and move it to done. But the task explicitly says deploy it, verify over HTTP, then move to done."

This ambiguity is dangerous: self-update is a risky operation and must always be performed **deterministically and safely**, never by the agent improvising.

## Ground truth to encode (research the codebase first)
Before editing the prompt, the implementer MUST locate and read the deterministic deploy pipeline in the repo to state responsibilities precisely. At minimum confirm:
- The **deploy-runner** (deterministic, guarded) is the ONLY thing that actually performs the deploy. It enforces readiness (`trigger_deploy` moves the release to `deploying` only when every issue in the release is `done` and CI is green) and runs the deploy.
- The **devopsbot / deployer agent** is the orchestrator: it does NOT deploy by hand, does NOT trigger self-deploy ad hoc, and does NOT move issues to `done` itself. Its job is to prepare a deployable state (issues done, CI green), call `trigger_deploy`, then verify the result over HTTP and report, and finally move the ticket that causes the deployment to `done` (per the Collective's normal work-cycle conventions) — unless the pipeline already handles that step deterministically.

The implementer must read the actual system-prompt source and the deploy-runner code, and write the prompt so the agent's stated job matches what the code actually does. Where the code and the current prompt disagree, the prompt text is what changes (do not change deploy-runner behavior).

## Changes required
1. Locate the deployer/devopsbot system prompt in the repo (e.g. the devopsbot prompt / deploy-runner prompt file).
2. Rewrite/clarify the prompt so the self-deploy division of labor is unambiguous and matches the code:
   - Explicit statement that the deterministic deploy-runner performs the deploy, not the agent.
   - Explicit statement of what the agent must do instead: prepare readiness → call `trigger_deploy` → verify over HTTP → move the triggering ticket to `done` (or explicitly defer to whatever the deterministic flow handles).
   - Explicit guardrail: never attempt an ad-hoc/self deploy outside the guarded, deterministic pipeline.
3. Do not change deploy-runner behavior, CI gating, or any deterministic logic — this is a prompt/documentation-of-role change only.

## Acceptance criteria
- [ ] The deployer system prompt now unambiguously states the deterministic deploy-runner performs the deploy.
- [ ] The prompt states the agent's concrete responsibilities in the self-deploy flow (prepare readiness → `trigger_deploy` → verify over HTTP → move the triggering ticket to done, per whatever the code confirms), matching the code.
- [ ] The prompt includes an explicit guardrail against ad-hoc/unsafe self-deploy outside the guarded pipeline.
- [ ] The clarification was derived from reading the actual prompt and deploy-runner source in the repo (cite the files in the PR description).
- [ ] No change to deploy-runner / CI / deterministic deploy behavior.

## Notes for review
- This is a text/role-clarification change. The PR must show the before/after prompt and reference the deploy-runner source files that were read to ground the clarification.
- If the agent's true role differs from the assumptions above, the prompt must be corrected to match the code — the code is authoritative; the prompt follows it.

