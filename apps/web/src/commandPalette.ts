// Command palette (issue #360): a pure, dependency-free command-registry module
// plus the searchCommands matcher, unit-tested in commandPalette.test.ts.
//
// This module deliberately has NO React or DOM imports: it defines the Command
// shape, the buildCommands factory (which turns an injected context into the
// concrete command list, so `run` callbacks are testable with a fake context),
// and the pure searchCommands(query, commands) matcher. The React modal in
// CommandPalette.tsx owns the actual DOM wiring (keyboard, focus trap, ARIA).

export type CommandGroup = "Create" | "Navigate" | "Views" | "Releases";

export interface Command {
  id: string;
  title: string;
  aliases: string[];
  group: CommandGroup;
  run: () => void;
}

// The context the palette needs to build real commands. Injected by the App so
// the registry stays pure and testable with a fake context.
export interface CommandPaletteContext {
  navigate: (to: string) => void;
  projects: { id: number; name: string }[];
  views: { id: number; name: string; projectId: number | null }[];
  releases: { id: number; name: string }[];
  openNewIssue: (templateId?: string) => void;
  openNewRecurring: () => void;
  openProject: (projectId: number) => void;
  applyView: (viewId: number) => void;
}

// Cap on how many commands searchCommands returns (deterministic, bounded).
export const MAX_COMMANDS = 12;

// Rank one command against a lower-cased, trimmed query. Higher score wins.
// Title is ranked above alias which is ranked above group: an exact title match
// is the best hit, then a title prefix, then a title substring, then an alias
// substring, then a group substring. Returns 0 for no match.
function rankCommand(c: Command, q: string): number {
  const title = c.title.toLowerCase();
  const group = c.group.toLowerCase();
  if (title === q) return 100;
  if (title.startsWith(q)) return 80;
  if (title.includes(q)) return 60;
  if (c.aliases.some((a) => a.toLowerCase().includes(q))) return 40;
  if (group.includes(q)) return 20;
  return 0;
}

// Pure matcher: filter + rank + cap. An empty query returns the first
// MAX_COMMANDS commands (the default view). Deterministic ties are broken by
// command id (localeCompare) so the ordering is stable across renders.
export function searchCommands(query: string, commands: Command[]): Command[] {
  const q = query.trim().toLowerCase();
  if (!q) return commands.slice(0, MAX_COMMANDS);
  return commands
    .map((c) => ({ c, score: rankCommand(c, q) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.c.id.localeCompare(b.c.id))
    .slice(0, MAX_COMMANDS)
    .map((x) => x.c);
}

// Build the concrete command list for the current context. Groups: Create
// (new issue / new recurring), Navigate (board, each project, changelog,
// agents, analytics), Views (switch saved named views), Releases (jump to a
// specific release). Commands dispatch through the existing routes/APIs via the
// injected callbacks — no new write endpoints are required.
// ---- Palette keyboard helpers (pure, so the smoke test is dependency-free) ----

// Is this key event the Ctrl/Cmd-K palette-open chord? Works for both the
// Ctrl+K (Windows/Linux) and Cmd+K (macOS) shortcuts.
export function isPaletteOpenKey(e: { key: string; ctrlKey: boolean; metaKey: boolean }): boolean {
  return (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k";
}

// Move the highlight by `delta` (+1/-1) within a list of `length` items,
// clamping at the ends (no wrap). Returns 0 when there is nothing to highlight.
export function stepHighlight(current: number, delta: number, length: number): number {
  if (length <= 0) return 0;
  return Math.min(length - 1, Math.max(0, current + delta));
}

// The command the Enter key should run for a given highlight, or null when no
// command is highlighted (empty state).
export function runHighlighted(results: Command[], highlight: number): Command | null {
  return results[highlight] ?? null;
}

export function buildCommands(ctx: CommandPaletteContext): Command[] {
  const commands: Command[] = [];

  // ---- Create ----
  commands.push({
    id: "create-issue",
    title: "New issue",
    aliases: ["create", "add", "task", "new"],
    group: "Create",
    run: () => ctx.openNewIssue(),
  });
  commands.push({
    id: "create-recurring",
    title: "New recurring issue",
    aliases: ["recurring", "schedule", "cadence", "repeat"],
    group: "Create",
    run: () => ctx.openNewRecurring(),
  });

  // ---- Navigate ----
  commands.push({ id: "nav-board", title: "Go to Board", aliases: ["board", "issues"], group: "Navigate", run: () => ctx.navigate("/board") });
  commands.push({ id: "nav-changelog", title: "Go to Changelog", aliases: ["changelog"], group: "Navigate", run: () => ctx.navigate("/changelog") });
  commands.push({ id: "nav-agents", title: "Go to Agents", aliases: ["agents"], group: "Navigate", run: () => ctx.navigate("/agents") });
  commands.push({ id: "nav-analytics", title: "Go to Analytics", aliases: ["analytics", "metrics"], group: "Navigate", run: () => ctx.navigate("/analytics") });

  // One command per project.
  for (const p of ctx.projects) {
    commands.push({
      id: "project-" + p.id,
      title: "Open project " + p.name,
      aliases: ["project", "go", "filter"],
      group: "Navigate",
      run: () => ctx.openProject(p.id),
    });
  }

  // ---- Views ----
  for (const v of ctx.views) {
    commands.push({
      id: "view-" + v.id,
      title: "Apply view " + v.name,
      aliases: ["view", "saved", "filter", "preset"],
      group: "Views",
      run: () => ctx.applyView(v.id),
    });
  }

  // ---- Releases ----
  commands.push({
    id: "nav-releases",
    title: "Go to Releases",
    aliases: ["release"],
    group: "Navigate",
    run: () => ctx.navigate("/releases"),
  });
  for (const r of ctx.releases) {
    commands.push({
      id: "release-" + r.id,
      title: "Open release " + r.name,
      aliases: ["release"],
      group: "Releases",
      run: () => ctx.navigate("/releases"),
    });
  }

  return commands;
}
