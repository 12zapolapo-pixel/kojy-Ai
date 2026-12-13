/**
 * Alerts that reach the owner outside the website (step 36): a Discord
 * message (a channel webhook), a Telegram message (their own bot and chat),
 * or an email. One message per problem, quiet hours, and a weekly report.
 * OWNERSHIP: packages/shared/projects
 *
 * Pure parts (checks, quiet hours, message text) are tested on their own;
 * deliverAlert() does the sending and never throws.
 */

import { isTimeZone, zonedParts } from "./cron.js";

/** What goes wrong with a bot, as one open alert each. */
export const ALERT_KINDS = ["down", "crash_loop", "out_of_memory", "secret", "report_red"] as const;
export type AlertKind = typeof ALERT_KINDS[number];

/** How long a one-time problem (a red report line) stays one alert: the same problem again within this is not sent again. */
export const ONE_SHOT_ALERT_MS = 24 * 3_600_000;
/** A bot that should run and doesn't, for this long, is "down". With the watcher's 20 s tick, it's reported within 2 minutes. */
export const DOWN_AFTER_MS = 60_000;

export interface AlertChannels {
  email: boolean;
  /** A Discord channel webhook: https://discord.com/api/webhooks/... */
  discordWebhook: string | null;
  /** The owner's own Telegram bot (its token, decrypted) and the chat it messages. */
  telegramToken: string | null;
  telegramChatId: string | null;
  /** Hours (0-23) in timeZone: messages wait from quietStart until quietEnd. Equal or null = no quiet hours. */
  quietStart: number | null;
  quietEnd: number | null;
  timeZone: string;
}

const DISCORD_WEBHOOK = /^https:\/\/(?:(?:canary|ptb)\.)?discord(?:app)?\.com\/api\/webhooks\/\d{5,30}\/[\w-]{20,120}$/;
const TELEGRAM_TOKEN = /^\d{5,15}:[\w-]{30,60}$/;
const TELEGRAM_CHAT = /^(?:-?\d{3,20}|@[A-Za-z]\w{4,31})$/;

/** Why a value can't be saved (null when it can). */
export function discordWebhookProblem(url: string): string | null {
  return DISCORD_WEBHOOK.test(url.trim()) ? null
    : "That isn't a Discord webhook address. In Discord: channel settings → Integrations → Webhooks → New Webhook → Copy Webhook URL.";
}
export function telegramProblem(token: string, chat: string): string | null {
  if (!TELEGRAM_TOKEN.test(token.trim())) return "That isn't a Telegram bot token (it looks like 123456789:AA…). Get one from @BotFather.";
  if (!TELEGRAM_CHAT.test(chat.trim())) return "The chat is a number (your user id or a group's id, like -1001234567890) or a channel's @name.";
  return null;
}
export function timeZoneProblem(tz: string): string | null {
  return isTimeZone(tz) ? null : `"${tz}" isn't a time zone. Use a name like Europe/London or America/New_York.`;
}

/** True while messages should wait. A window may cross midnight (22 → 7). */
export function inQuietHours(ch: Pick<AlertChannels, "quietStart" | "quietEnd" | "timeZone">, at = new Date()): boolean {
  const { quietStart: s, quietEnd: e } = ch;
  if (s == null || e == null || s === e) return false;
  const hour = zonedParts(at, isTimeZone(ch.timeZone) ? ch.timeZone : "UTC")[1]!;
  return s < e ? hour >= s && hour < e : hour >= s || hour < e;
}

export function hasChannel(ch: AlertChannels, ownerEmail?: string | null): boolean {
  return Boolean((ch.email && ownerEmail && process.env.RESEND_API_KEY) || ch.discordWebhook || (ch.telegramToken && ch.telegramChatId));
}

export interface AlertMessage {
  title: string;
  body: string;
  /** A full link to the bot's page. */
  link?: string | undefined;
}

/** The text one alert says, per kind. */
export function alertText(kind: AlertKind, botName: string, detail: string): { title: string; body: string } {
  const d = detail.trim().slice(0, 600);
  switch (kind) {
    case "down": return { title: `${botName} is down`, body: d || "It should be running but isn't. KojyAI keeps trying to start it." };
    case "crash_loop": return { title: `${botName} keeps crashing`, body: d || "It crashed several times in a few minutes." };
    case "out_of_memory": return { title: `${botName} ran out of memory`, body: d || "It used more memory than its limit and was stopped." };
    case "secret": return { title: `${botName}: a secret stopped working`, body: d || "A token or key the bot uses was refused. Update it in the bot's Secrets." };
    case "report_red": return { title: `${botName}: the daily check found a problem`, body: d || "A line on its report card went from green to red." };
  }
}

export interface DeliveryResult { sent: string[]; failed: { channel: string; error: string }[] }

/** Sends to every channel that's set. Never throws; says what worked. */
export async function deliverAlert(ch: AlertChannels, msg: AlertMessage, ownerEmail?: string | null): Promise<DeliveryResult> {
  const out: DeliveryResult = { sent: [], failed: [] };
  const text = `${msg.title}\n${msg.body}${msg.link ? `\n${msg.link}` : ""}`;
  const go = async (channel: string, f: () => Promise<Response>): Promise<void> => {
    try {
      const r = await f();
      if (r.ok) out.sent.push(channel);
      else out.failed.push({ channel, error: `${channel} answered ${r.status}: ${(await r.text().catch(() => "")).slice(0, 200)}` });
    } catch (err) {
      out.failed.push({ channel, error: `${channel} couldn't be reached: ${(err as Error).message}` });
    }
  };
  const json = (body: unknown): RequestInit => ({
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000),
  });
  const jobs: Promise<void>[] = [];
  if (ch.discordWebhook) {
    jobs.push(go("Discord", () => fetch(ch.discordWebhook!, json({
      username: "KojyAI", allowed_mentions: { parse: [] },
      embeds: [{ title: msg.title.slice(0, 250), description: msg.body.slice(0, 3800), url: msg.link, color: 0xe5484d }],
    }))));
  }
  if (ch.telegramToken && ch.telegramChatId) {
    const base = process.env.KOJY_TELEGRAM_API ?? "https://api.telegram.org";
    jobs.push(go("Telegram", () => fetch(`${base}/bot${ch.telegramToken}/sendMessage`, json({
      chat_id: ch.telegramChatId, text: text.slice(0, 4000), disable_web_page_preview: true,
    }))));
  }
  if (ch.email && ownerEmail && process.env.RESEND_API_KEY) {
    const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
    jobs.push(go("Email", () => fetch(process.env.KOJY_RESEND_API ?? "https://api.resend.com/emails", {
      ...json({
        from: process.env.EMAIL_FROM ?? "KojyAI <alerts@kojyai.com>", to: [ownerEmail], subject: msg.title.slice(0, 200), text,
        html: `<p><strong>${esc(msg.title)}</strong></p><p>${esc(msg.body).replace(/\n/g, "<br>")}</p>${msg.link ? `<p><a href="${esc(msg.link)}">Open the bot</a></p>` : ""}`,
      }),
      headers: { "content-type": "application/json", authorization: `Bearer ${process.env.RESEND_API_KEY}` },
    })));
  }
  await Promise.all(jobs);
  return out;
}

export interface WeeklyBot {
  name: string;
  /** 0-100, or null when it wasn't meant to run. */
  uptime: number | null;
  topCommands: { name: string; uses: number }[];
  fixed: number;
  problems: number;
}

/** The weekly report's text: each bot's week, and one idea. */
export function weeklyText(bots: WeeklyBot[]): { title: string; body: string } {
  const lines = bots.map((b) => {
    const parts = [b.uptime == null ? "not running" : `up ${b.uptime.toFixed(b.uptime >= 99.95 || b.uptime < 10 ? 0 : 1)}%`];
    if (b.topCommands.length) parts.push(`top: ${b.topCommands.slice(0, 3).map((c) => `${c.name} (${c.uses})`).join(", ")}`);
    if (b.problems) parts.push(`${b.problems} problem${b.problems === 1 ? "" : "s"}`);
    if (b.fixed) parts.push(`Kojy fixed ${b.fixed}`);
    return `• ${b.name}: ${parts.join(" · ")}`;
  });
  const shaky = bots.find((b) => b.uptime != null && b.uptime < 99);
  const quiet = bots.find((b) => b.uptime != null && !b.topCommands.length);
  const idea = shaky ? `Idea: ask Kojy why ${shaky.name} was down — its Problems tab has the details.`
    : quiet ? `Idea: nobody used ${quiet.name}'s commands this week. Ask Kojy for a welcome message that lists them.`
    : "Idea: switch on the daily check for each bot, so a problem is found before your users find it.";
  return { title: "Your bots this week", body: [...lines, "", idea].join("\n") };
}
