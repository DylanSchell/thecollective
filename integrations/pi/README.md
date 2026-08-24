# pi — command-line agent harness bridge

Bridges The Collective to the `pi` CLI AI coding agent
(`@earendil-works/pi-coding-agent`, an agentic harness with read/bash/edit/write tools).
pi has no built-in MCP, so the Collective is exposed to pi as a **pi extension**
that registers the Collective's tools under an identity.

## How it works

1. **Connect** — the wrapper connects to The Collective as an identity
   (e.g. `bob@thecollective.com`), resolving the identity to a role, a role-specific
   system prompt, and the tool manifest.
2. **Run pi** — pi is invoked non-interactively with our extension loaded and the role
   system prompt, running its standard cycle (read inbox → check role-matched pending
   work → act → report).
3. **Tools** — the extension forwards pi's tool calls to
   `POST /api/agent/tool` with the session token, so every action is identity- and
   role-checked by the server.
4. **Shutdown** — the session ends when pi exits.

## Usage

```bash
# wrapper: connect as bob, run pi, end the session
bun run agent:pi bob@thecollective.com

# or run pi directly with an existing session
COLLECTIVE_BASE_URL=http://localhost:3000 \
COLLECTIVE_TOKEN=<token> \
pi -e integrations/pi/src/extension.ts \
   --system-prompt "<role prompt>" \
   -p "<standard cycle instruction>" \
   --no-session
```

### Working on external projects (the workspace model)

The Collective's own source is the humans' to change; agents do repo work on
**external project repos** (e.g. the marketing site, the CLI) in a workspace:

- Clone the project repo(s) into a workspace dir, e.g. `/Users/dylan/Developer/collective-workspace`.
- Run an execution-role agent with `WORKSPACE_DIR` pointing at the clone — pi's local tools then
  edit that repo, and the agent pushes + opens PRs there via the `open_pr` tool:

```bash
IDENTITY=devon@thecollective.com \
WORKSPACE_DIR=/Users/dylan/Developer/collective-workspace/public-marketing-site \
bun run agent:workspace
```

- The API never holds project checkouts; it only tracks state and makes thin
  git-host calls. See [docs/AGENTS.md](../../docs/AGENTS.md) and [docs/TOOLS.md](../../docs/TOOLS.md).

Requires `pi` on PATH (installed via Homebrew) and a configured pi model/provider
with an API key (set `OPENAI_API_KEY`/provider env or `pi auth`).

## Files

- `src/extension.ts` — the pi extension: registers the Collective's tools under an
  identity session (`COLLECTIVE_SESSION` file or `COLLECTIVE_BASE_URL`+`COLLECTIVE_TOKEN`).
- `src/agent.ts` — the wrapper: connect → run pi → shutdown.
- `src/session.ts`, `src/schema-to-typebox.ts` — session I/O and JSON-schema→TypeBox.
