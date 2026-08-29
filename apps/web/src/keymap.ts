// Keyboard-shortcut keymap + help-table builder for the board (issue #243).
//
// This module is deliberately pure and framework-agnostic: it defines the
// binding data and the pure helpers the Board wires into its keydown handler,
// with no React or DOM imports, so it is unit-testable in isolation
// (keymap.test.ts). The Board owns the actual DOM wiring (focus refs, scroll-
// into-view, the keydown listener) and the "are we typing in a field?" guard.

export type LaneKey = "todo" | "in_progress" | "review" | "deploy" | "done";

export interface Binding {
  id: string;
  keys: string;        // human-readable chord, e.g. "j / k"
  label: string;       // short action name for the help table
  description: string; // one-line help text
}

// The order lanes are rendered and traversed on the board.
export const LANE_ORDER: LaneKey[] = ["todo", "in_progress", "review", "deploy", "done"];

// The g+[lane] chord: which key jumps to which lane. Using the first letter of
// each lane's on-screen title (To do, In progress, In review, Deploy, Done).
export const LANE_JUMP_KEYS: Record<string, LaneKey> = {
  t: "todo",
  i: "in_progress",
  r: "review",
  d: "deploy",
  o: "done",
};

// Top-level bindings (excluding the g+[lane] chord, which expands into one row
// per lane for the help table).
export const BINDINGS: Binding[] = [
  { id: "move-next", keys: "j", label: "Next issue", description: "Move the selection down to the next issue on the board." },
  { id: "move-prev", keys: "k", label: "Previous issue", description: "Move the selection up to the previous issue on the board." },
  { id: "lane-prev", keys: "h", label: "Previous lane", description: "Move the selection to the previous lane's first issue." },
  { id: "lane-next", keys: "l", label: "Next lane", description: "Move the selection to the next lane's first issue." },
  { id: "lane-jump", keys: "g", label: "Jump to a lane", description: "Press g then a lane key (t/i/r/d/o) to jump the selection to that lane." },
  { id: "focus-search", keys: "/", label: "Focus search", description: "Focus the board search box." },
  { id: "new-issue", keys: "n", label: "New issue", description: "Open the new-issue form." },
  { id: "open-detail", keys: "Enter", label: "Open issue", description: "Open the selected issue's detail view." },
  { id: "close", keys: "Esc", label: "Close", description: "Close the open overlay / detail / help." },
  { id: "help", keys: "?", label: "Shortcut help", description: "Show this keyboard-shortcut reference." },
];

// Expanded g+[lane] rows for the help table (one per lane).
export interface LaneJumpHelp {
  keys: string;
  lane: LaneKey;
  label: string;
  description: string;
}
export const LANE_BINDINGS: LaneJumpHelp[] = LANE_ORDER.map((lane) => {
  const key = Object.keys(LANE_JUMP_KEYS).find((k) => LANE_JUMP_KEYS[k] === lane) ?? lane;
  const label = lane.replace("_", " ");
  return {
    keys: "g + " + key,
    lane,
    label: "Jump to " + label,
    description: "Select the first issue in the " + label + " lane.",
  };
});

export interface HelpRow {
  keys: string;
  label: string;
  description: string;
}

// Build the complete help table for the shortcut-help modal: the top-level
// bindings (with the lane-jump chord expanded into one row per lane).
export function buildHelpTable(): HelpRow[] {
  const rows: HelpRow[] = [];
  for (const b of BINDINGS) {
    if (b.id === "lane-jump") {
      rows.push(...LANE_BINDINGS.map((lb) => ({ keys: lb.keys, label: lb.label, description: lb.description })));
    } else {
      rows.push({ keys: b.keys, label: b.label, description: b.description });
    }
  }
  return rows;
}

// Map a lane key letter to its lane, or null if it isn't a lane-jump key.
export function laneKeyToLane(key: string): LaneKey | null {
  return LANE_JUMP_KEYS[key] ?? null;
}

// Is this a lane-jump trigger (the `g` prefix key)?
export function isLaneJumpPrefix(key: string): boolean {
  return key === "g";
}
