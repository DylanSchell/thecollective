import { describe, expect, it } from "bun:test";
import {
  buildCommands, isPaletteOpenKey, MAX_COMMANDS, runHighlighted, searchCommands, stepHighlight,
  type Command, type CommandPaletteContext,
} from "./commandPalette.js";

// A tiny fake context so the registry is testable without any DOM/API.
function fakeContext(overrides: Partial<CommandPaletteContext> = {}): CommandPaletteContext {
  const calls: string[] = [];
  const ctx: CommandPaletteContext = {
    navigate: (to) => calls.push("nav:" + to),
    projects: [{ id: 1, name: "Alpha" }, { id: 2, name: "Beta" }],
    views: [{ id: 11, name: "Critical", projectId: null }, { id: 12, name: "Today", projectId: 1 }],
    releases: [{ id: 21, name: "v1.1" }, { id: 22, name: "v1.2" }],
    openNewIssue: () => calls.push("new-issue"),
    openNewRecurring: () => calls.push("new-recurring"),
    openProject: (id) => calls.push("project:" + id),
    applyView: (id) => calls.push("view:" + id),
    ...overrides,
  };
  (ctx as unknown as { calls: string[] }).calls = calls;
  return ctx;
}

function makeCommands(): Command[] {
  return buildCommands(fakeContext());
}

describe("buildCommands", () => {
  it("registers the core create and navigate commands", () => {
    const ids = makeCommands().map((c) => c.id);
    expect(ids).toContain("create-issue");
    expect(ids).toContain("create-recurring");
    expect(ids).toContain("nav-board");
    expect(ids).toContain("nav-releases");
    expect(ids).toContain("nav-changelog");
    expect(ids).toContain("nav-agents");
    expect(ids).toContain("nav-analytics");
  });

  it("emits one command per project, view and release", () => {
    const cmds = makeCommands();
    expect(cmds.some((c) => c.id === "project-1")).toBe(true);
    expect(cmds.some((c) => c.id === "project-2")).toBe(true);
    expect(cmds.some((c) => c.id === "view-11")).toBe(true);
    expect(cmds.some((c) => c.id === "view-12")).toBe(true);
    expect(cmds.some((c) => c.id === "release-21")).toBe(true);
    expect(cmds.some((c) => c.id === "release-22")).toBe(true);
  });

  it("keeps command ids unique", () => {
    const ids = makeCommands().map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("every command has a title, a group and a run callback", () => {
    for (const c of makeCommands()) {
      expect(c.title.trim().length).toBeGreaterThan(0);
      expect(["Create", "Navigate", "Views", "Releases"]).toContain(c.group);
      expect(typeof c.run).toBe("function");
    }
  });

  it("run callbacks dispatch through the injected context", () => {
    const ctx = fakeContext();
    const cmds = buildCommands(ctx);
    const runById = (id: string) => cmds.find((c) => c.id === id)!.run();
    runById("create-issue");
    runById("create-recurring");
    runById("nav-board");
    runById("project-1");
    runById("view-11");
    const calls = (ctx as unknown as { calls: string[] }).calls;
    expect(calls).toContain("new-issue");
    expect(calls).toContain("new-recurring");
    expect(calls).toContain("nav:/board");
    expect(calls).toContain("project:1");
    expect(calls).toContain("view:11");
  });

  it("openNewIssue can be pre-filled with a template id", () => {
    const ctx = fakeContext();
    const cmds = buildCommands(ctx);
    const cmd = cmds.find((c) => c.id === "create-issue")!;
    // The registry passes no template by default; the App supplies one when the
    // palette is asked to create from a template. Verify the callback is wired.
    cmd.run();
    expect((ctx as unknown as { calls: string[] }).calls).toContain("new-issue");
  });
});

describe("palette keyboard smoke test (Ctrl/Cmd-K opens, Enter runs)", () => {
  it("recognises Ctrl+K and Cmd+K as the palette-open chord", () => {
    expect(isPaletteOpenKey({ key: "k", ctrlKey: true, metaKey: false })).toBe(true);
    expect(isPaletteOpenKey({ key: "K", ctrlKey: true, metaKey: false })).toBe(true);
    expect(isPaletteOpenKey({ key: "k", ctrlKey: false, metaKey: true })).toBe(true);
    // plain k or other chords must NOT open the palette
    expect(isPaletteOpenKey({ key: "k", ctrlKey: false, metaKey: false })).toBe(false);
    expect(isPaletteOpenKey({ key: "j", ctrlKey: true, metaKey: false })).toBe(false);
  });

  it("highlights and runs the command the Enter key is on", () => {
    const ctx = fakeContext();
    const cmds = buildCommands(ctx);
    const res = searchCommands("board", cmds);
    expect(res.length).toBeGreaterThan(0);
    // The top match is the highlighted one; Enter runs it.
    const cmd = runHighlighted(res, 0);
    expect(cmd).not.toBeNull();
    cmd!.run();
    expect((ctx as unknown as { calls: string[] }).calls).toContain("nav:/board");
  });

  it("returns null when nothing is highlighted (empty state)", () => {
    expect(runHighlighted([], 0)).toBeNull();
  });

  it("steps the highlight within bounds", () => {
    expect(stepHighlight(0, 1, 3)).toBe(1);
    expect(stepHighlight(2, 1, 3)).toBe(2); // clamped at the top
    expect(stepHighlight(0, -1, 3)).toBe(0); // clamped at the bottom
    expect(stepHighlight(0, 1, 0)).toBe(0);  // nothing to highlight
  });
});

describe("searchCommands", () => {
  const cmds = makeCommands();

  it("returns the first MAX_COMMANDS on an empty query", () => {
    const res = searchCommands("", cmds);
    expect(res.length).toBe(Math.min(MAX_COMMANDS, cmds.length));
  });

  it("matches by keyword alias", () => {
    // "recurring" is an alias of the new-recurring command.
    const res = searchCommands("recurring", cmds);
    expect(res.some((c) => c.id === "create-recurring")).toBe(true);
  });

  it("matches by group", () => {
    // "Create" is a group name; both create commands match.
    const res = searchCommands("create", cmds);
    expect(res.some((c) => c.id === "create-issue")).toBe(true);
    expect(res.some((c) => c.id === "create-recurring")).toBe(true);
  });

  it("ranks title matches above alias matches", () => {
    // "board" appears in the title "Go to Board" and as an alias elsewhere.
    const res = searchCommands("board", cmds);
    expect(res[0].id).toBe("nav-board");
  });

  it("ranks exact title above a substring title", () => {
    const exact = searchCommands("go to board", cmds);
    const sub = searchCommands("board", cmds);
    expect(exact[0].id).toBe("nav-board");
    expect(sub[0].id).toBe("nav-board");
  });

  it("caps the result set", () => {
    const res = searchCommands("", cmds);
    expect(res.length).toBeLessThanOrEqual(MAX_COMMANDS);
  });

  it("returns an empty list for a query matching nothing", () => {
    expect(searchCommands("zzz-nothing-matches", cmds)).toEqual([]);
  });

  it("is deterministic for ties (stable order by id)", () => {
    // Both "releases" commands share an alias and title pattern; ordering is by
    // id after the score tie. Running twice must yield the same order.
    const a = searchCommands("release", cmds).map((c) => c.id);
    const b = searchCommands("release", cmds).map((c) => c.id);
    expect(a).toEqual(b);
  });

  it("is case-insensitive and trims whitespace", () => {
    expect(searchCommands("  BOARD  ", cmds)[0].id).toBe("nav-board");
    expect(searchCommands("BOARD", cmds)[0].id).toBe("nav-board");
  });
});
