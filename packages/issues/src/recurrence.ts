// Recurring scheduled issues (architect feature — issue #321).
//
// This module is intentionally PURE and dependency-free: it only computes the
// next occurrence of a recurrence cadence from a reference instant. No DB, no
// I/O — so it is trivially unit-testable and safe to import from both the
// issue-tracker backend scheduler and the web recurring-template UI.
//
// DST-safety: cadence steps are computed in the target timezone's WALL CLOCK
// (calendar arithmetic), never by adding a fixed number of milliseconds. A
// daily run "same local time next day" survives a DST shift (23h or 25h day)
// because we re-derive the epoch from the shifted local components rather than
// blindly adding 86_400_000 ms.

/** How often a recurring template materializes a new issue. */
export type Cadence = "daily" | "weekly" | "monthly";

export const CADENCES: Cadence[] = ["daily", "weekly", "monthly"];

export function isCadence(v: unknown): v is Cadence {
  return v === "daily" || v === "weekly" || v === "monthly";
}

/** The server's default timezone (what the operator sees unless overridden). */
export function defaultTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

/** A wall-clock breakdown of an instant in a given IANA timezone. */
interface WallClock {
  year: number;
  month: number; // 1-12
  day: number; // 1-31
  hour: number; // 0-23
  minute: number; // 0-59
  second: number; // 0-59
}

/** Break an epoch-ms instant into local wall-clock components in `timeZone`. */
function toWallClock(ts: number, timeZone: string): WallClock {
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  const parts: Record<string, string> = {};
  for (const p of dtf.formatToParts(new Date(ts))) parts[p.type] = p.value;
  // hour12:false can yield "24" for midnight in some environments -> normalize.
  let hour = parseInt(parts.hour ?? "0", 10);
  if (hour === 24) hour = 0;
  return {
    year: parseInt(parts.year ?? "0", 10),
    month: parseInt(parts.month ?? "1", 10),
    day: parseInt(parts.day ?? "1", 10),
    hour,
    minute: parseInt(parts.minute ?? "0", 10),
    second: parseInt(parts.second ?? "0", 10),
  };
}

/**
 * Reconstruct the epoch-ms instant whose wall clock in `timeZone` equals the
 * given components. Because offsets vary by date (DST), we iterate a fixed
 * number of times: start from a UTC guess, read its wall clock back, and nudge
 * the guess by the wall-clock error until it converges (usually 1-2 passes).
 */
function wallClockToEpoch(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  timeZone: string,
): number {
  const targetDay = Date.UTC(year, month - 1, day);
  const targetTimeOfDay = (hour * 3600 + minute * 60 + second) * 1000;
  let guess = targetDay + targetTimeOfDay; // treat as if UTC (first pass)
  for (let i = 0; i < 4; i++) {
    const wc = toWallClock(guess, timeZone);
    const wcDay = Date.UTC(wc.year, wc.month - 1, wc.day);
    const wcTimeOfDay = (wc.hour * 3600 + wc.minute * 60 + wc.second) * 1000;
    const dayError = targetDay - wcDay;
    const timeError = targetTimeOfDay - wcTimeOfDay;
    if (dayError === 0 && timeError === 0) break;
    guess += dayError + timeError;
  }
  return guess;
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate(); // month is 1-12
}

/** Advance a wall clock by `days` (used for daily and weekly cadences). */
function addDays(wc: WallClock, days: number): WallClock {
  const dayMs = Date.UTC(wc.year, wc.month - 1, wc.day) + days * 86_400_000;
  const d = new Date(dayMs);
  return { ...wc, year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

/**
 * Advance a wall clock by one month, clamping the day to the target month's
 * length (a monthly recurrence on Jan 31 lands on Feb 28/29, never Mar 3).
 */
function addMonth(wc: WallClock): WallClock {
  let month = wc.month + 1;
  let year = wc.year;
  if (month > 12) {
    month = 1;
    year += 1;
  }
  const day = Math.min(wc.day, daysInMonth(year, month));
  return { ...wc, year, month, day };
}

/**
 * Compute the next run instant for a recurrence.
 *
 * @param cadence  daily | weekly | monthly.
 * @param from     reference instant (epoch ms) — the result is strictly after it.
 * @param timeZone IANA timezone for the calendar arithmetic (defaults to the
 *                 server's local timezone so the operator sees local wall time).
 * @returns epoch ms of the next occurrence.
 */
export function nextOccurrence(
  cadence: Cadence,
  from: number,
  timeZone: string = defaultTimezone(),
): number {
  const base = toWallClock(from, timeZone);
  let next: WallClock;
  switch (cadence) {
    case "daily":
      next = addDays(base, 1);
      break;
    case "weekly":
      next = addDays(base, 7);
      break;
    case "monthly":
      next = addMonth(base);
      break;
    default:
      throw new Error(`unknown cadence: ${String(cadence)}`);
  }
  let ts = wallClockToEpoch(next.year, next.month, next.day, next.hour, next.minute, next.second, timeZone);
  // Defensive: the reconstructed instant must be strictly after `from` (a
  // monthly clamp could otherwise round-trip to the same wall time on a
  // sub-second boundary). Guarantee forward progress by nudging a millisecond.
  if (ts <= from) ts = from + 1;
  return ts;
}

/** Human-readable description of a cadence, e.g. "Every day". */
export function cadenceLabel(cadence: Cadence): string {
  switch (cadence) {
    case "daily":
      return "Every day";
    case "weekly":
      return "Every week";
    case "monthly":
      return "Every month";
  }
}
