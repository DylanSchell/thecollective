declare module "@earendil-works/pi-coding-agent" {
  export interface PiToolResult {
    content: { type: "text"; text: string }[];
    details?: Record<string, unknown>;
  }
  export interface RegisterToolOpts<P = unknown> {
    name: string;
    label?: string;
    description: string;
    promptSnippet?: string;
    promptGuidelines?: string[];
    parameters: unknown;
    prepareArguments?(args: Record<string, unknown>): Record<string, unknown>;
    execute(
      toolCallId: string,
      params: P,
      signal?: AbortSignal,
      onUpdate?: (data: { content?: { type: "text"; text: string }[] }) => void,
      ctx?: unknown,
    ): Promise<PiToolResult> | PiToolResult;
  }
  export interface ExtensionCommandContext { ui: unknown; }
  export interface ExtensionContext { ui: unknown; }
  export interface ExtensionAPI {
    registerTool(opts: RegisterToolOpts): void;
    registerCommand(name: string, opts: { description: string; handler: (args: string, ctx: ExtensionCommandContext) => Promise<void> | void }): void;
    on(event: string, handler: (event: unknown, ctx: ExtensionContext) => unknown): void;
    appendEntry(entry: unknown): void;
  }
}
