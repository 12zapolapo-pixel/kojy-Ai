/** Step 34: job schedules. */
import { describe, expect, it } from "vitest";
import { cronMatches, nextRun, parseCron, type Cron } from "../../../packages/shared/src/projects/cron.js";

const c = (e: string) => parseCron(e) as Cron;

describe("parseCron", () => {
  it("says what's wrong in words", () => {
    expect(parseCron("0 9 * *")).toContain("5 parts");
    expect(parseCron("61 * * * *")).toContain("out of range for the minute");
    expect(parseCron("a * * * *")).toContain('"a" isn\'t a valid minute');
  });
  it("lists, ranges, steps; 7 is Sunday", () => {
    expect([...c("*/15 * * * *").sets[0]!]).toEqual([0, 15, 30, 45]);
    expect([...c("0 8-18/5 * * *").sets[1]!]).toEqual([8, 13, 18]);
    expect([...c("0 0 * * 5,7").sets[4]!]).toEqual([5, 0]);
  });
});

describe("when it runs", () => {
  it("every day at 09:00 in the owner's time zone", () => {
    const daily = c("0 9 * * *");
    expect(cronMatches(daily, new Date("2026-06-01T09:00:00Z"))).toBe(true);
    expect(cronMatches(daily, new Date("2026-06-01T09:00:00Z"), "America/New_York")).toBe(false);
    expect(cronMatches(daily, new Date("2026-06-01T13:00:00Z"), "America/New_York")).toBe(true); // EDT = UTC-4
    expect(nextRun(daily, new Date("2026-06-01T09:00:00Z"))?.toISOString()).toBe("2026-06-02T09:00:00.000Z");
  });
  it("weekdays only; day of month OR weekday when both are given, as in cron", () => {
    expect(nextRun(c("30 7 * * 1-5"), new Date("2026-06-05T08:00:00Z"))?.toISOString()).toBe("2026-06-08T07:30:00.000Z"); // Fri → Mon
    const either = c("0 0 1 * 1");
    expect(cronMatches(either, new Date("2026-06-01T00:00:00Z"))).toBe(true); // the 1st (a Monday too)
    expect(cronMatches(either, new Date("2026-06-08T00:00:00Z"))).toBe(true); // a Monday
    expect(cronMatches(either, new Date("2026-06-09T00:00:00Z"))).toBe(false);
  });
});
