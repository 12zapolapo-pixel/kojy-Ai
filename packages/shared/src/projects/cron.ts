/**
 * Step 34: schedules for a bot's jobs, as 5-field cron ("0 9 * * *" = every
 * day at 09:00) in the owner's time zone. Numbers, *, lists (1,15),
 * ranges (1-5) and steps (*\/10, 8-18/2). Day of week 0-7 (0 and 7 = Sunday).
 */
const FIELDS = [
  { name: "minute", min: 0, max: 59 }, { name: "hour", min: 0, max: 23 }, { name: "day of month", min: 1, max: 31 },
  { name: "month", min: 1, max: 12 }, { name: "day of week", min: 0, max: 7 },
] as const;

export interface Cron { sets: Set<number>[]; anyDay: boolean; anyWeekday: boolean }

/** The schedule, or what's wrong with it in words. */
export function parseCron(expr: string): Cron | string {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return "A schedule has 5 parts: minute hour day month weekday (e.g. 0 9 * * * for every day at 09:00).";
  const sets: Set<number>[] = [];
  for (const [i, part] of parts.entries()) {
    const f = FIELDS[i]!;
    const set = new Set<number>();
    for (const item of part.split(",")) {
      const m = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/.exec(item);
      if (!m) return `"${item}" isn't a valid ${f.name}.`;
      const step = m[2] ? Number(m[2]) : 1;
      const [lo, hi] = m[1] === "*" ? [f.min, f.max] : m[1]!.includes("-") ? m[1]!.split("-").map(Number) as [number, number] : [Number(m[1]), m[2] ? f.max : Number(m[1])];
      if (step < 1 || lo < f.min || hi > f.max || lo > hi) return `"${item}" is out of range for the ${f.name} (${f.min}-${f.max}).`;
      for (let v = lo; v <= hi; v += step) set.add(i === 4 && v === 7 ? 0 : v);
    }
    sets.push(set);
  }
  return { sets, anyDay: parts[2] === "*", anyWeekday: parts[4] === "*" };
}

/** The minute, hour, day, month and weekday of a moment in a time zone. */
export function zonedParts(at: Date, timeZone: string): number[] {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", minute: "numeric", hour: "numeric", day: "numeric", month: "numeric", weekday: "short" })
    .formatToParts(at).map((x) => [x.type, x.value]));
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(p.weekday!);
  return [Number(p.minute), Number(p.hour), Number(p.day), Number(p.month), weekday];
}

/** Whether the schedule runs in the minute of `at`. Day of month and weekday: either, when both are set (as in cron). */
export function cronMatches(cron: Cron, at: Date, timeZone = "UTC"): boolean {
  const [mi, h, d, mo, wd] = zonedParts(at, timeZone) as [number, number, number, number, number];
  if (!cron.sets[0]!.has(mi) || !cron.sets[1]!.has(h) || !cron.sets[3]!.has(mo)) return false;
  const day = cron.sets[2]!.has(d), week = cron.sets[4]!.has(wd);
  return cron.anyDay || cron.anyWeekday ? day && week : day || week;
}

/** The next minute it runs after `from` (searching a year ahead), or null. */
export function nextRun(cron: Cron, from: Date, timeZone = "UTC"): Date | null {
  const t = new Date(Math.floor(from.getTime() / 60_000) * 60_000 + 60_000);
  for (let i = 0; i < 366 * 24 * 60; i++, t.setTime(t.getTime() + 60_000)) {
    if (cronMatches(cron, t, timeZone)) return new Date(t);
  }
  return null;
}

export function isTimeZone(tz: string): boolean {
  try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return true; } catch { return false; }
}
