# LLM Configuration

Agents run a model ↔ tools loop against an **OpenAI-compatible** `/chat/completions`
endpoint. You can point them at OpenAI, a local llama-swap / Ollama / vLLM instance, or
any compatible provider — the endpoint, model, and key are configurable via env.

## Environment variables

| Variable | Purpose | Default |
| -------- | ------- | ------- |
| `LLM_BASE_URL` | Base URL of an OpenAI-compatible `/v1` endpoint | `https://api.openai.com/v1` |
| `LLM_MODEL` | Model id to request | `gpt-4o-mini` |
| `LLM_API_KEY` | Bearer key for the endpoint | (none) |
| `OPENAI_API_KEY` | Fallback key (alias) | — |
| `DSH_LLM_KEY` / `DSH_LLM_MODEL` | Older aliases | — |
| `STUB_LLM` | `1` to use the deterministic stub provider (no network) | off |

Precedence for each value: explicit constructor option → new env vars
(`LLM_BASE_URL` / `LLM_MODEL` / `LLM_API_KEY`) → legacy env → default.

A key is **only required** for the default OpenAI endpoint. Local endpoints
(llama-swap / Ollama / vLLM) typically accept unauthenticated requests, so you can set
`LLM_BASE_URL` and `LLM_MODEL` without a key.

## Examples

### OpenAI

```bash
export LLM_BASE_URL=https://api.openai.com/v1
export LLM_MODEL=gpt-4o-mini
export LLM_API_KEY=sk-...
```

### Local llama-swap (host machine, agents on the same machine)

```bash
export LLM_BASE_URL=http://localhost:8080/v1
export LLM_MODEL=deepseek-v4-flash   # or any model id llama-swap serves
```

### Local llama-swap from a container

The agents runtime uses the endpoint in `LLM_BASE_URL`. On k8s the deployed
value is `https://llama-swap.schell.io/v1`; from a host-local container that
maps `host.docker.internal`, use that hostname instead:

```bash
export LLM_BASE_URL=http://host.docker.internal:8080/v1
export LLM_MODEL=deepseek-v4-flash
```

### Ollama

```bash
export LLM_BASE_URL=http://localhost:11434/v1
export LLM_MODEL=llama3.1
```

## Where it applies

- **`apps/agents`** (continuous scheduler) and **`apps/harness`** read these env vars
  when choosing the LLM provider. Set them in the shell for local runs; the k8s
  Deployments set them in their manifests (`LLM_BASE_URL` / `LLM_MODEL`).
- **`packages/agentkit`** — `OpenAICompatibleProvider` implements the resolution order
  above; `PiProvider` delegates to an OpenAI-compatible endpoint too.

## Stub provider

With no `LLM_BASE_URL` and no key (or `STUB_LLM=1`), agents fall back to the
deterministic `StubProvider`: they still walk the standard cycle (connect, read work,
post a status message) but take no model-driven actions. Useful for demos and CI.
