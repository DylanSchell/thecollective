import { describe, it, expect } from "bun:test";
import { nextOccurrence, cadenceLabel, isCadence, defaultTimezone } from "./recurrence.js";

// Helpers to read the wall-clock components of a returned epoch in a timezone,
// so assertions are independent of the raw epoch number.
function parts(ts: number, timeZone: string): { day: number; hour: number; dow: number } {
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    weekday: "short",
  });
  const out: Record<string, string> = {};
  for (const p of dtf.formatToParts(new Date(ts))) out[p.type] = p.value;
  const dowMap: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return { day: parseInt(out.day, 10), hour: parseInt(out.hour, 10), dow: dowMap[out.weekday] };
}

const UTC = "UTC";

describe("nextOccurrence", () => {
  it("daily advances to the same wall-clock time the next calendar day", () => {
    const from = Date.UTC(2024, 0, 15, 9, 30, 0); // Jan 15 2024 09:30 UTC
    const next = nextOccurrence("daily", from, UTC);
    const p = parts(next, UTC);
    expect(p.day).toBe(16);
    expect(p.hour).toBe(9);
  });

  it("daily is strictly after `from`", () => {
    const from = Date.UTC(2024, 5, 1, 0, 0, 0);
    expect(nextOccurrence("daily", from, UTC)).toBeGreaterThan(from);
  });

  it("weekly advances seven days and keeps the same weekday", () => {
    const from = Date.UTC(2024, 0, 15, 8, 0, 0); // a Monday
    const next = nextOccurrence("weekly", from, UTC);
    const p = parts(next, UTC);
    expect(p.dow).toBe(1); // still Monday
    expect((next - from) / 86_400_000).toBe(7);
  });

  it("monthly advances one month and keeps the day-of-month", () => {
    const from = Date.UTC(2024, 2, 15, 10, 0, 0); // Mar 15
    const next = nextOccurrence("monthly", from, UTC);
    const p = parts(next, UTC);
    expect(p.day).toBe(15);
    const d = new Date(next);
    expect(d.getUTCMonth()).toBe(3); // April
  });

  it("monthly clamps the day for short months (Jan 31 -> Feb 28)", () => {
    const from = Date.UTC(2024, 0, 31, 12, 0, 0); // Jan 31 2024
    const next = nextOccurrence("monthly", from, UTC);
    const d = new Date(next);
    expect(d.getUTCMonth()).toBe(1); // Feb
    expect(d.getUTCDate()).toBe(29); // 2024 is a leap year -> Feb 29
    expect(next).toBeGreaterThan(from);
  });

  it("monthly clamp still advances month-over-month afterwards", () => {
    // Jan 31 -> Feb 29 -> Mar 29 (never drifts into April).
    const jan31 = Date.UTC(2024, 0, 31, 12, 0, 0);
    const feb = nextOccurrence("monthly", jan31, UTC);
    const mar = nextOccurrence("monthly", feb, UTC);
    expect(new Date(mar).getUTCMonth()).toBe(2); // March
    expect(new Date(mar).getUTCDate()).toBe(29);
  });

  it("handles year boundaries (Dec -> Jan)", () => {
    const from = Date.UTC(2024, 11, 31, 9, 0, 0);
    const daily = nextOccurrence("daily", from, UTC);
    expect(new Date(daily).getUTCFullYear()).toBe(2025);
    expect(new Date(daily).getUTCMonth()).toBe(0);
    expect(new Date(daily).getUTCDate()).toBe(1);
  });

  it("is DST-safe: a daily step across a spring-forward keeps local wall time", () => {
    // Europe/Berlin spring-forward 2024 happened Mar 31, 02:00 CET -> 03:00 CEST.
    // A daily run at 01:30 on Mar 30 should still be 01:30 on Mar 31 (a 23h day).
    const from = Date.UTC(2024, 2, 30, 0, 30, 0); // 01:30 Berlin (UTC+1)
    const next = nextOccurrence("daily", from, "Europe/Berlin");
    const p = parts(next, "Europe/Berlin");
    expect(p.hour).toBe(1);
    expect(p.day).toBe(31);
  });

  it("is DST-safe: a daily step across a fall-back keeps local wall time", () => {
    // Europe/Berlin fall-back 2024 happened Oct 27, 03:00 CEST -> 02:00 CET.
    // A run at 02:30 Berlin on Oct 27 (CEST, UTC+2) must stay 02:30 on Oct 28
    // (CET, UTC+1) — the wall clock is preserved even though the day is 25h.
    const from = Date.UTC(2024, 9, 27, 0, 30, 0); // 02:30 Berlin CEST
    const fromParts = parts(from, "Europe/Berlin");
    const next = nextOccurrence("daily", from, "Europe/Berlin");
    const p = parts(next, "Europe/Berlin");
    expect(p.hour).toBe(fromParts.hour); // same wall hour, not shifted
    expect(p.day).toBe(fromParts.day + 1);
  });
});

describe("cadence helpers", () => {
  it("cadenceLabel renders a readable string", () => {
    expect(cadenceLabel("daily")).toBe("Every day");
    expect(cadenceLabel("weekly")).toBe("Every week");
    expect(cadenceLabel("monthly")).toBe("Every month");
  });

  it("isCadence validates", () => {
    expect(isCadence("daily")).toBe(true);
    expect(isCadence("yearly")).toBe(false);
    expect(isCadence(undefined)).toBe(false);
  });

  it("defaultTimezone returns a non-empty IANA id", () => {
    expect(defaultTimezone().length).toBeGreaterThan(0);
  });
});
