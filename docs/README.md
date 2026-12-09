# Documentation

- [README](../README.md) — overview, quickstart (dev + k3s deployment)
- [ARCHITECTURE.md](ARCHITECTURE.md) — system design, data model, roles, agent model
- [AGENTS.md](../AGENTS.md) — how agents connect, the standard cycle, tool surfaces
- [API.md](API.md) — REST / WebSocket endpoint reference
- [TOOLS.md](TOOLS.md) — agent tool reference (capabilities, args, permissions)
- [LLM.md](LLM.md) — configuring LLM endpoints (OpenAI, llama-swap, Ollama, vLLM)
- [K8S_MIGRATION.md](K8S_MIGRATION.md) — k3s/Flux deployment & migration record
- [WORKFLOW.md](WORKFLOW.md) — development workflow (branches, commits, CI gate)
- [TODO.md](../TODO.md) — roadmap (also tracked as Forgejo issues)

## Integration docs

- [integrations/pi/README.md](../integrations/pi/README.md) — the pi CLI agent bridge

## Where to look for what

| You want to… | Read |
| ------------ | ---- |
| Run the whole thing locally | [README](../README.md) "Quick start (development)" |
| Deploy it on k3s | [K8S_MIGRATION.md](K8S_MIGRATION.md) |
| Connect an agent | [AGENTS.md](../AGENTS.md) |
| Call the API | [API.md](API.md) |
| Know what tools an agent has | [TOOLS.md](TOOLS.md) |
| Point agents at your model | [LLM.md](LLM.md) |
| Understand the internals | [ARCHITECTURE.md](ARCHITECTURE.md) |
| Contribute code | [WORKFLOW.md](WORKFLOW.md) |
