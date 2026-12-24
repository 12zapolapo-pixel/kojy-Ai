/**
 * Step 36: the alert watcher. Every 20 seconds it looks at every bot and
 * keeps one open alert per problem (down, keeps crashing, out of memory, a
 * secret refused). A new problem is sent to the owner's channels (Discord,
 * Telegram, email) once, and one that comes and goes not again for a while;
 * it closes when the problem goes away, and "down" says so when the bot is
 * back. Quiet hours hold messages until they end
 * (a problem already gone by then isn't sent). Once a week, owners who asked
 * get a report of their bots' week.
 * OWNERSHIP: apps/runner
 */

import { and, eq, gte, inArray, isNull, lt, or, sql, desc } from "drizzle-orm";
import { notifyUser, pushToUser, type Database } from "@kojyai/db";
import { alertSettings, botAlerts, botActivity, botIncidents, botProjects, users } from "@kojyai/db/schema";
import { decryptApiKey } from "@kojyai/shared/crypto";
import {
  DOWN_AFTER_MS, ONE_SHOT_ALERT_MS, alertText, deliverAlert, inQuietHours, weeklyText,
  type AlertChannels, type AlertKind, type WeeklyBot,
} from "@kojyai/shared/projects";
import { createLogger } from "./logger.js";

const log = createLogger("alerts");
const TICK_MS = Number(process.env.KOJY_ALERT_TICK_MS ?? 20_000);
/** Restarts within this window that make "keeps crashing". */
const CRASH_WINDOW_MS = 10 * 60_000;
const CRASH_LOOP_RESTARTS = 3;
/**
 * The same problem of the same bot, back again: the owner isn't told a second
 * time within this long. A bot restarting every 3 minutes opened and closed
 * "keeps crashing" all day: 3,400 notifications in ten days. A problem that's
 * still there when the time is up is sent then.
 */
const REPEAT_AFTER_MS: Partial<Record<AlertKind, number>> = {
  down: 30 * 60_000, crash_loop: 6 * 3_600_000, out_of_memory: 6 * 3_600_000, secret: 12 * 3_600_000,
};
/** An incident seen this recently is a live problem. */
const INCIDENT_FRESH_MS = 10 * 60_000;
/** No owner gets more than this many alert messages an hour (a server-wide outage mustn't flood them). */
const MAX_PER_HOUR = 12;
const WEEK = 7 * 86_400_000;
const BOOT_GRACE_MS = Number(process.env.KOJY_ALERT_BOOT_GRACE_MS ?? 3 * 60_000);
const CONDITION_KINDS: AlertKind[] = ["down", "crash_loop", "out_of_memory", "secret"];

type Row = { id: number; uuid: string; name: string; ownerId: number; desiredState: string; status: string; statusMessage: string | null; restartCount: number; alertsEnabled: boolean };

export function channelsOf(row: typeof alertSettings.$inferSelect | undefined): AlertChannels | null {
  if (!row) return null;
  let token: string | null = null;
  if (row.telegramToken) {
    try { token = decryptApiKey(row.telegramToken); } catch { token = null; }
  }
  return {
    email: row.email, discordWebhook: row.discordWebhook, telegramToken: token, telegramChatId: row.telegramChatId,
    quietStart: row.quietStart, quietEnd: row.quietEnd, timeZone: row.timeZone,
  };
}

export class AlertWatcher {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private downSince = new Map<number, number>();
  private restarts = new Map<number, { at: number; count: number }[]>();
  private sentLog = new Map<number, number[]>();
  /** When each bot last restarted by itself (at first: when it was first looked at); 0 once someone started it afresh. */
  private lastRestart = new Map<number, number>();
  /** Bots start one at a time after KojyAI restarts: none is "down" in the first minutes. */
  private readonly bootedAt = Date.now();

  constructor(private db: Database, private appUrl = process.env.APP_URL ?? process.env.FRONTEND_URL ?? "") {}

  start(): void {
    if (this.timer || process.env.KOJY_ALERTS === "off") return;
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** A one-time problem (the daily check found a red line): one alert a day at most. */
  async raise(projectId: number, kind: AlertKind, detail: string): Promise<void> {
    const [open] = await this.db.select({ id: botAlerts.id }).from(botAlerts)
      .where(and(eq(botAlerts.projectId, projectId), eq(botAlerts.kind, kind), isNull(botAlerts.closedAt))).limit(1);
    if (open) { await this.db.update(botAlerts).set({ lastSeenAt: new Date(), detail }).where(eq(botAlerts.id, open.id)); return; }
    await this.db.insert(botAlerts).values({ projectId, kind, detail });
  }

  async tick(now = Date.now()): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const rows: Row[] = await this.db.select({
        id: botProjects.id, uuid: botProjects.uuid, name: botProjects.name, ownerId: botProjects.ownerId,
        desiredState: botProjects.desiredState, status: botProjects.status, statusMessage: botProjects.statusMessage,
        restartCount: botProjects.restartCount, alertsEnabled: botProjects.alertsEnabled,
      }).from(botProjects);
      const live = await this.conditions(rows, now);
      await this.sync(rows, live, now);
      await this.send(rows, now);
      await this.weekly(now);
    } catch (err) {
      log.warn({ err }, "The alert check failed");
    } finally {
      this.running = false;
    }
  }

  /** What's wrong with each bot right now: project id → kind → detail. */
  private async conditions(rows: Row[], now: number): Promise<Map<number, Map<AlertKind, string>>> {
    const out = new Map<number, Map<AlertKind, string>>();
    const put = (id: number, kind: AlertKind, detail: string): void => {
      if (!out.has(id)) out.set(id, new Map());
      out.get(id)!.set(kind, detail);
    };
    const ids = new Set(rows.map((r) => r.id));
    for (const r of rows) {
      const wanted = r.desiredState === "running";
      // Installing packages can take a while: down only when that goes on for 5 minutes.
      const grace = r.status === "installing" ? 5 * 60_000 : DOWN_AFTER_MS;
      if (wanted && r.status !== "running") {
        const since = this.downSince.get(r.id) ?? now;
        this.downSince.set(r.id, since);
        if (now - since >= grace && now - this.bootedAt >= BOOT_GRACE_MS) put(r.id, "down", r.statusMessage ? `It isn't running: ${r.statusMessage.slice(0, 300)}` : "");
      } else {
        this.downSince.delete(r.id);
      }
      const before = this.restarts.get(r.id) ?? [];
      const last = before[before.length - 1]?.count;
      if (last === undefined || r.restartCount > last) this.lastRestart.set(r.id, now);
      // The count goes back to 0 when the owner or Kojy (re)starts it: earlier restarts say nothing about that.
      const reset = last !== undefined && r.restartCount < last;
      if (reset) this.lastRestart.set(r.id, 0);
      const hist = reset ? [] : before.filter((h) => now - h.at <= CRASH_WINDOW_MS);
      if (!hist.length || hist[hist.length - 1]!.count !== r.restartCount) hist.push({ at: now, count: r.restartCount });
      this.restarts.set(r.id, hist);
      const rose = r.restartCount - hist[0]!.count;
      if (wanted && rose >= CRASH_LOOP_RESTARTS) put(r.id, "crash_loop", `It restarted ${rose} times in the last ${Math.round((now - hist[0]!.at) / 60_000) || 1} minutes.`);
    }
    for (const id of this.downSince.keys()) if (!ids.has(id)) this.downSince.delete(id);
    for (const id of this.restarts.keys()) if (!ids.has(id)) { this.restarts.delete(id); this.lastRestart.delete(id); }

    const fresh = await this.db.select({ projectId: botIncidents.projectId, category: botIncidents.category, summary: botIncidents.summary })
      .from(botIncidents)
      .where(and(
        inArray(botIncidents.category, ["out_of_memory", "missing_secret", "highrise_refused"]),
        inArray(botIncidents.state, ["open", "needs_owner"]),
        gte(botIncidents.lastSeenAt, new Date(now - INCIDENT_FRESH_MS)),
      ));
    for (const i of fresh) put(i.projectId, i.category === "out_of_memory" ? "out_of_memory" : "secret", i.summary);
    return out;
  }

  /** Opens alerts for new problems and closes ones that went away. */
  private async sync(rows: Row[], live: Map<number, Map<AlertKind, string>>, now: number): Promise<void> {
    const byId = new Map(rows.map((r) => [r.id, r]));
    const open = await this.db.select().from(botAlerts).where(isNull(botAlerts.closedAt));
    const openKey = new Set(open.map((a) => `${a.projectId}:${a.kind}`));
    for (const a of open) {
      const kind = a.kind as AlertKind;
      const still = live.get(a.projectId)?.get(kind);
      // "Keeps crashing" ends when the bot ran a whole crash window without a restart (or is stopped, or was started afresh),
      // not when one of its restarts falls out of the count.
      const calm = byId.get(a.projectId)?.desiredState !== "running" || now - (this.lastRestart.get(a.projectId) ?? now) >= CRASH_WINDOW_MS;
      const ended = still === undefined && (kind !== "crash_loop" || calm);
      const gone = !byId.has(a.projectId)
        || (CONDITION_KINDS.includes(kind) ? ended : now - a.openedAt.getTime() > ONE_SHOT_ALERT_MS);
      if (gone) {
        await this.db.update(botAlerts).set({ closedAt: new Date(now) }).where(eq(botAlerts.id, a.id));
        const r = byId.get(a.projectId);
        // "Back up" only for a sent "down": the owner was told it was down.
        if (r && a.sentAt && a.sentTo && kind === "down") await this.message(r, { title: `${r.name} is running again`, body: `It was down for ${minutes(now - a.openedAt.getTime())}.` }, now);
      } else if (still !== undefined) {
        await this.db.update(botAlerts).set({ lastSeenAt: new Date(now), detail: still || a.detail }).where(eq(botAlerts.id, a.id));
      }
    }
    for (const [projectId, kinds] of live) {
      for (const [kind, detail] of kinds) {
        if (!openKey.has(`${projectId}:${kind}`)) await this.db.insert(botAlerts).values({ projectId, kind, detail, openedAt: new Date(now), lastSeenAt: new Date(now) });
      }
    }
  }

  /** Sends open alerts not sent yet (unless it's quiet hours). */
  private async send(rows: Row[], now: number): Promise<void> {
    const pending = await this.db.select().from(botAlerts).where(and(isNull(botAlerts.closedAt), isNull(botAlerts.sentAt)));
    if (!pending.length) return;
    const byId = new Map(rows.map((r) => [r.id, r]));
    for (const a of pending) {
      const r = byId.get(a.projectId);
      if (!r) continue;
      if (!r.alertsEnabled) { await this.db.update(botAlerts).set({ sentAt: new Date(now), sentTo: "" }).where(eq(botAlerts.id, a.id)); continue; }
      const again = REPEAT_AFTER_MS[a.kind as AlertKind];
      if (again && await this.toldSince(a.projectId, a.kind, new Date(now - again))) continue; // stays pending: sent later if it lasts
      const text = alertText(a.kind as AlertKind, r.name, a.detail);
      const result = await this.message(r, text, now, a.kind === "down" || a.kind === "crash_loop");
      if (result === "wait") continue;
      await this.db.update(botAlerts).set({ sentAt: new Date(now), sentTo: result.sent.join(", ").slice(0, 100), error: result.error?.slice(0, 300) ?? null }).where(eq(botAlerts.id, a.id));
    }
  }

  /** Whether the owner was already told about this kind of problem of this bot since then. */
  private async toldSince(projectId: number, kind: string, since: Date): Promise<boolean> {
    const [told] = await this.db.select({ id: botAlerts.id }).from(botAlerts)
      .where(and(eq(botAlerts.projectId, projectId), eq(botAlerts.kind, kind), gte(botAlerts.sentAt, since))).limit(1);
    return !!told;
  }

  /** One message to the owner. "wait": quiet hours or the hourly cap; it's tried again next tick. */
  private async message(r: Row, text: { title: string; body: string }, now: number, siteToo = false): Promise<"wait" | { sent: string[]; error?: string | undefined }> {
    const [settingsRow] = await this.db.select().from(alertSettings).where(eq(alertSettings.userId, r.ownerId)).limit(1);
    const ch = channelsOf(settingsRow);
    const recent = (this.sentLog.get(r.ownerId) ?? []).filter((t) => now - t < 3_600_000);
    // Held messages are tried again next tick, so nothing is sent before these checks.
    if ((ch && inQuietHours(ch, new Date(now))) || recent.length >= MAX_PER_HOUR) return "wait";
    // The site's bell and the phone count too: they were the ones flooded.
    this.sentLog.set(r.ownerId, [...recent, now]);
    // The site's bell (which also reaches their phone if they turned that on), or just the phone.
    if (siteToo) void notifyUser(this.db, r.ownerId, "bot_offline", text.title, text.body.slice(0, 900), `/studio/p/${r.uuid}`);
    else void pushToUser(this.db, r.ownerId, { title: text.title, body: text.body, url: `/studio/p/${r.uuid}` });
    if (!ch) return { sent: [] };
    const [owner] = await this.db.select({ email: users.email }).from(users).where(eq(users.id, r.ownerId)).limit(1);
    const res = await deliverAlert(ch, { ...text, link: this.appUrl ? `${this.appUrl.replace(/\/$/, "")}/studio/p/${r.uuid}` : undefined }, owner?.email);
    if (res.failed.length) log.warn({ owner: r.ownerId, failed: res.failed }, "An alert couldn't be sent");
    return { sent: res.sent, error: res.failed.map((f) => f.error).join("; ") || undefined };
  }

  /** The weekly report, for owners who asked: sent 7 days after they switched it on, then weekly. */
  private async weekly(now: number): Promise<void> {
    const due = await this.db.select().from(alertSettings)
      .where(and(eq(alertSettings.weeklyReport, true), or(isNull(alertSettings.lastWeeklyAt), lt(alertSettings.lastWeeklyAt, new Date(now - WEEK)))));
    for (const s of due) {
      await this.db.update(alertSettings).set({ lastWeeklyAt: new Date(now) }).where(eq(alertSettings.userId, s.userId));
      if (!s.lastWeeklyAt) continue; // just switched on: the first report comes in a week
      try {
        const ch = channelsOf(s);
        if (!ch) continue;
        const bots = await weekOf(this.db, s.userId, now);
        if (!bots.length) continue;
        const [owner] = await this.db.select({ email: users.email }).from(users).where(eq(users.id, s.userId)).limit(1);
        await deliverAlert(ch, { ...weeklyText(bots), link: this.appUrl ? `${this.appUrl.replace(/\/$/, "")}/studio` : undefined }, owner?.email);
      } catch (err) {
        log.warn({ err, user: s.userId }, "The weekly report failed");
      }
    }
  }
}

/** Each of a user's bots over the last week: uptime from "down" alerts, top commands, problems and fixes. */
export async function weekOf(db: Database, userId: number, now = Date.now()): Promise<WeeklyBot[]> {
  const since = new Date(now - WEEK);
  const projects = await db.select({ id: botProjects.id, name: botProjects.name, desiredState: botProjects.desiredState }).from(botProjects).where(eq(botProjects.ownerId, userId));
  const out: WeeklyBot[] = [];
  for (const p of projects.slice(0, 25)) {
    const downs = await db.select({ openedAt: botAlerts.openedAt, closedAt: botAlerts.closedAt }).from(botAlerts)
      .where(and(eq(botAlerts.projectId, p.id), eq(botAlerts.kind, "down"), or(isNull(botAlerts.closedAt), gte(botAlerts.closedAt, since))));
    // Down alerts open a minute after the bot stops: that minute counts too.
    const downMs = downs.reduce((t, d) => t + Math.max(0, (d.closedAt?.getTime() ?? now) - Math.max(d.openedAt.getTime() - DOWN_AFTER_MS, since.getTime())), 0);
    const top = await db.select({ name: botActivity.actorName, uses: sql<number>`count(*)::int` }).from(botActivity)
      .where(and(eq(botActivity.source, "project"), eq(botActivity.sourceId, p.id), eq(botActivity.kind, "command"), gte(botActivity.createdAt, since)))
      .groupBy(botActivity.actorName).orderBy(desc(sql`count(*)`)).limit(3);
    const [inc] = await db.select({
      problems: sql<number>`count(*) filter (where ${botIncidents.firstSeenAt} >= ${since})::int`,
      fixed: sql<number>`count(*) filter (where ${botIncidents.state} = 'fixed' and ${botIncidents.updatedAt} >= ${since})::int`,
    }).from(botIncidents).where(eq(botIncidents.projectId, p.id));
    out.push({
      name: p.name,
      uptime: p.desiredState === "running" || downs.length ? Math.max(0, 100 - (downMs / WEEK) * 100) : null,
      topCommands: top.filter((t) => t.name).map((t) => ({ name: t.name!, uses: t.uses })),
      problems: inc?.problems ?? 0, fixed: inc?.fixed ?? 0,
    });
  }
  return out;
}

function minutes(ms: number): string {
  const m = Math.max(1, Math.round(ms / 60_000));
  return m < 120 ? `${m} minute${m === 1 ? "" : "s"}` : `${Math.round(m / 60)} hours`;
}
