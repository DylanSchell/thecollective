import {
  runToolLoop, PiProvider, OpenAICompatibleProvider, StubProvider, type LLMProvider,
} from "@collective/agentkit";
import { ApiClient } from "./api-client.js";

const BASE = process.env.DSH_API ?? "http://localhost:3000";
const identity = process.env.IDENTITY ?? process.argv[2] ?? "bob@thecollective.com";
const client = new ApiClient(BASE);

function chooseProvider(): LLMProvider {
  const which = (process.env.LLM ?? "auto").toLowerCase();
  if (which === "pi") return new PiProvider();
  if (which === "openai") return new OpenAICompatibleProvider();
  const hasKey = !!(process.env.OPENAI_API_KEY || process.env.DSH_LLM_KEY || process.env.PI_API_KEY);
  return process.env.STUB_LLM === "1" || !hasKey ? new StubProvider() : new OpenAICompatibleProvider();
}

const llm = chooseProvider();
console.log("== The Collective harness ==");
console.log("identity:", identity, "| llm:", llm.stub ? "stub" : llm.constructor.name);

// 1. CONNECT: resolve identity -> role -> system prompt + tool manifest
const session = await client.connect(identity);
console.log("role:", session.role, "| name:", session.name, "| capabilities:", session.capabilities.join(", "));
console.log("--- system prompt ---");
console.log(session.systemPrompt);
console.log("--- tools ---");
console.log(session.tools.map((t) => "- " + t.name).join("\n"));

// 2. READ: inbox + role-matched pending work
const inbox = await client.inbox(session.token);
const work = await client.work(session.token);
console.log("--- inbox ---", inbox.length, "messages");
for (const m of inbox.slice(0, 5)) console.log("  [" + m.channel + "] " + m.author + ": " + m.body.slice(0, 80));
console.log("--- pending work ---", work.length, "items");
for (const w of work) console.log("  [" + w.kind + "#" + w.id + "] " + w.title + " — " + w.hint);

const instruction =
  "You are the " + session.role + " of The Collective. " +
  "Run your standard cycle now. Inbox: " + JSON.stringify(inbox) +
  ". Pending work: " + JSON.stringify(work) +
  ". Take one useful, permitted action (e.g. post a message reporting your review), then summarize what you did.";

// 3. WORK: run the tool loop over the HTTP tools interface
let output: string;
if (llm.stub) {
  // Deterministic demo: acknowledge the review in the first channel.
  const chans = await client.executeTool(session.token, "list_channels", {});
  let firstId = 1;
  try {
    const arr = JSON.parse(chans.result);
    if (Array.isArray(arr) && arr.length > 0) firstId = arr[0].id;
  } catch {}
  await client.executeTool(session.token, "post_message", {
    channelId: firstId,
    body: "👋 " + session.name + " (" + session.role + ") connected. Reviewed " + work.length + " work items; no action taken (stub).",
  });
  output = "posted status message to channel #" + firstId;
} else {
  const execute = async (name: string, args: Record<string, unknown>) => {
    const r = await client.executeTool(session.token, name, args);
    return r.result;
  };
  output = await runToolLoop({
    llm, system: session.systemPrompt, instruction,
    tools: session.tools, execute,
  });
}
console.log("--- output ---");
console.log(output);

// 4. SHUTDOWN: end the session
await client.end(session.token);
console.log("session ended. bye, " + session.name + ".");
