/**
 * Board-change event bus (issue #167).
 *
 * The main scheduler runs on a fixed timer tick, which means new work — a
 * feature request, a seeded idea, or a ticket changing state — is only picked
 * up on the next tick. This bus lets every board mutation publish a
 * lightweight "board changed" signal so the scheduler can wake immediately and
 * act without waiting for the timer.
 *
 * It is an in-process pub/sub (same pattern as @collective/chat). The API
 * emits on each mutation and streams these events to connected subscribers
 * (the scheduler process) over `/api/events/board` (SSE). Because the timer
 * remains as a backstop, a missed event can never strand work — it only means
 * the next scheduled tick catches it.
 */
export type BoardChangeReason =
  | "idea.seeded"
  | "project.created"
  | "issue.created"
  | "issue.updated"
  | "issue.deleted";

export interface BoardEvent {
  type: "board.changed";
  reason: BoardChangeReason;
  issueId?: number;
  projectId?: number;
  timestamp: number;
}

type Listener = (e: BoardEvent) => void;
const listeners = new Set<Listener>();

/** Subscribe to board-change events; returns an unsubscribe function. */
export function subscribeBoard(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Publish a board-change event to all subscribers. */
export function emitBoard(e: BoardEvent): void {
  for (const l of listeners) l(e);
}
