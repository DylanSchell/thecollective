import type { ExtensionAPI, RegisterToolOpts } from "@earendil-works/pi-coding-agent";
import { loadSession, type PiSessionTool } from "./session.js";
import { jsonSchemaToTypebox } from "./schema-to-typebox.js";

/**
 * pi extension: exposes The Collective's tools to the pi CLI agent harness
 * under an identity. Load it with:
 *   pi -e integrations/pi/src/extension.ts --system-prompt "<role prompt>" -p "<instruction>"
 * It reads the identity session from COLLECTIVE_SESSION (a JSON file written by
 * the wrapper in agent.ts) or from COLLECTIVE_BASE_URL/COLLECTIVE_TOKEN.
 */

/** Fallback tool manifest when no session manifest is provided. */
const DEFAULT_TOOLS: PiSessionTool[] = [
  { name: "list_ideas", description: "List open ideas (seeds) in the Collective.", inputSchema: { type: "object", properties: {} } },
  { name: "create_idea", description: "Seed a new idea (management role).", inputSchema: { type: "object", properties: { title: { type: "string" }, description: { type: "string" } }, required: ["title"] } },
  { name: "create_project", description: "Create a new project in the store.", inputSchema: { type: "object", properties: { name: { type: "string" }, description: { type: "string" } }, required: ["name"] } },
  { name: "list_projects", description: "List all projects.", inputSchema: { type: "object", properties: {} } },
  { name: "get_project", description: "Fetch a single project by id (project record + compact open-issue summary). Use for project context instead of list_issues, which can dump large boards into context.", inputSchema: { type: "object", properties: { projectId: { type: "number" } }, required: ["projectId"] } },
  { name: "get_issue", description: "Fetch a single issue by id (full record + its project context). issueId is an ISSUE id, not a project id.", inputSchema: { type: "object", properties: { issueId: { type: "number" } }, required: ["issueId"] } },
  { name: "list_channels", description: "List chat channels.", inputSchema: { type: "object", properties: {} } },
  { name: "list_messages", description: "List messages in a channel (bounded, unread-first). By default returns only messages you have not already seen and no older than 24h; pass all: true for full history (still size-capped ~50K chars); optional since (epoch ms) bounds how far back the full dump goes.", inputSchema: { type: "object", properties: { channelId: { type: "number" }, all: { type: "boolean", description: "Full history, still size-capped (default false)" }, since: { type: "number", description: "epoch-ms floor, honored only with all: true" } }, required: ["channelId"] } },
  { name: "post_message", description: "Post a message to a chat channel.", inputSchema: { type: "object", properties: { channelId: { type: "number" }, body: { type: "string" } }, required: ["channelId", "body"] } },
  { name: "list_board", description: "List the project board (issues grouped by status).", inputSchema: { type: "object", properties: { projectId: { type: "number" } } } },
  { name: "list_issues", description: "List issues (open-only by default — pass status: \"all\" to include done).", inputSchema: { type: "object", properties: { projectId: { type: "number" }, status: { type: "string", enum: ["todo", "in_progress", "review", "deploy", "done", "all"] } } } },
  { name: "create_issue", description: "Create an issue/task.", inputSchema: { type: "object", properties: { title: { type: "string" }, description: { type: "string" }, priority: { type: "string", enum: ["low", "medium", "high", "urgent"] } }, required: ["title"] } },
  { name: "update_issue_status", description: "Move an issue between board columns.", inputSchema: { type: "object", properties: { issueId: { type: "number" }, status: { type: "string", enum: ["todo", "in_progress", "review", "deploy", "done"] } }, required: ["issueId", "status"] } },
  { name: "update_issue", description: "Edit an issue title and/or description (plus status/priority/assignee).", inputSchema: { type: "object", properties: { issueId: { type: "number" }, title: { type: "string" }, description: { type: "string" }, status: { type: "string", enum: ["todo", "in_progress", "review", "deploy", "done"] }, priority: { type: "string", enum: ["low", "medium", "high", "urgent"] }, assigneeId: { type: "number" } }, required: ["issueId"] } },
  { name: "assign_issue", description: "Assign an issue to a developer by user id.", inputSchema: { type: "object", properties: { issueId: { type: "number" }, assigneeId: { type: "number" } }, required: ["issueId", "assigneeId"] } },
  { name: "submit_change", description: "Commit all current working-tree changes on a feature branch and open a pull request for review (developer role).", inputSchema: { type: "object", properties: { commitMessage: { type: "string" }, title: { type: "string" }, body: { type: "string" }, branch: { type: "string" }, base: { type: "string" }, issues: { type: "array", items: { type: "number" } } }, required: ["commitMessage"] } },
  { name: "open_pr", description: "Open a pull request for an already-pushed branch (agent works in its own clone; no server checkout needed). Pass issueId to resolve the repo from the issue's project and auto-advance the board to review.", inputSchema: { type: "object", properties: { head: { type: "string" }, base: { type: "string" }, title: { type: "string" }, body: { type: "string" }, repo: { type: "string" }, issueId: { type: "number" } }, required: ["head", "title"] } },
  { name: "list_prs", description: "List pull requests (optionally filtered by state).", inputSchema: { type: "object", properties: { state: { enum: ["open", "closed", "all"] } } } },
  { name: "get_pr_status", description: "Read the combined CI status AND formal review state of a pull request. Pass issueId to resolve the repo from the issue's project.", inputSchema: { type: "object", properties: { prNumber: { type: "number" }, issueId: { type: "number" } }, required: ["prNumber"] } },
  { name: "review_pr", description: "Submit a formal review on a pull request (APPROVED / REQUEST_CHANGES / COMMENT). Pass issueId to resolve the repo from the issue's project.", inputSchema: { type: "object", properties: { prNumber: { type: "number" }, issueId: { type: "number" }, event: { type: "string", enum: ["APPROVED", "REQUEST_CHANGES", "COMMENT"] }, body: { type: "string" } }, required: ["prNumber", "event"] } },
];

/** Call one Collective tool over the identity-scoped HTTP interface. */
async function callCollective(baseUrl: string, token: string, name: string, args: Record<string, unknown>): Promise<string> {
  const res = await fetch(baseUrl.replace(/\/$/, "") + "/api/agent/tool", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
    body: JSON.stringify({ name, args }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    return "ERROR " + res.status + ": " + body;
  }
  const data = (await res.json()) as { result?: string };
  return data.result ?? "no result";
}

export default function collectiveExtension(pi: ExtensionAPI): void {
  const session = loadSession();
  if (!session) {
    pi.on("session_start", (_e, ctx) => {
      (ctx.ui as { notify?: (m: string, kind?: string) => void })?.notify?.(
        "The Collective extension has no session. Run the wrapper instead: bun run agent:pi <identity> (e.g. bob@thecollective.com). Or set COLLECTIVE_BASE_URL + COLLECTIVE_TOKEN for direct use.", "warning",
      );
    });
    return;
  }
  const baseUrl = session.baseUrl;
  const token = session.token;
  // The API's session manifest is authoritative; DEFAULT_TOOLS is the fallback
  // when no manifest is present — mirror the per-role surface (the architect
  // has no list_issues: its cycle is one deterministic item and the full issue
  // dump is pure context pollution; and list_messages is the raw channel
  // archive, which only support has a demonstrated need for — every other role
  // is fed by the deterministic inbox digest).
  const isSupport = session.role === "support";
  const fallbackTools = DEFAULT_TOOLS.filter((t) => {
    if (session.role === "architect" && t.name === "list_issues") return false;
    if (!isSupport && t.name === "list_messages") return false;
    return true;
  });
  const tools = session.tools.length > 0 ? session.tools : fallbackTools;

  for (const tool of tools) {
    const opts: RegisterToolOpts = {
      name: tool.name,
      label: "collective_" + tool.name,
      description: tool.description + " (The Collective, identity " + session.identity + ")",
      promptSnippet: "Use " + tool.name + " to act on The Collective as " + session.identity,
      parameters: jsonSchemaToTypebox(tool.inputSchema),
      async execute(_toolCallId, params) {
        const result = await callCollective(baseUrl, token, tool.name, (params ?? {}) as Record<string, unknown>);
        return { content: [{ type: "text", text: result }], details: { tool: tool.name } };
      },
    };
    pi.registerTool(opts);
  }

  pi.registerCommand("collective", {
    description: "Show the current Collective identity session.",
    handler: (_args, ctx) => {
      (ctx.ui as { notify?: (m: string, kind?: string) => void })?.notify?.(
        "Collective: " + session.identity + " (" + session.role + ") @ " + baseUrl, "info",
      );
    },
  });

  pi.on("session_start", (_e, ctx) => {
    (ctx.ui as { notify?: (m: string, kind?: string) => void })?.notify?.(
      "Connected to The Collective as " + session.identity + " (" + session.role + "). " + tools.length + " tools registered.", "info",
    );
  });
}