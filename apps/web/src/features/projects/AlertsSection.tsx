/**
 * Step 36: alerts that reach the owner outside the website. Where they go
 * (Discord, Telegram, email) is the owner's, for all their bots; whether this
 * bot sends them, and its recent alerts, are the bot's.
 */
import { useEffect, useState } from "react";
import { pushOnHere, pushSupported, turnPushOff, turnPushOn } from "../../lib/push";
import { trpc } from "../../lib/trpc";

const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
const HOURS = Array.from({ length: 24 }, (_, h) => h);

interface Props { project: { id: string; alertsEnabled: boolean } }

export function AlertsSection({ project }: Props) {
  const utils = trpc.useUtils();
  const settings = trpc.projects.alertSettings.useQuery();
  const recent = trpc.projects.alerts.useQuery({ id: project.id }, { refetchInterval: 30_000 });
  const save = trpc.projects.setAlertSettings.useMutation({ onSuccess: () => { void utils.projects.alertSettings.invalidate(); setDiscord(""); setTgToken(""); } });
  const test = trpc.projects.testAlert.useMutation();
  const update = trpc.projects.update.useMutation({ onSuccess: () => void utils.projects.get.invalidate({ id: project.id }) });
  const [discord, setDiscord] = useState("");
  const [tgToken, setTgToken] = useState("");
  const [tgChat, setTgChat] = useState("");
  const s = settings.data;
  const field = "px-3 py-1.5 rounded-lg border border-line-strong bg-transparent text-sm";
  const btn = "px-2 py-1 rounded border border-line-strong text-xs";

  return (
    <section className="space-y-2" data-testid="alerts-section">
      <h2 className="text-sm font-medium text-ink">Alerts</h2>
      <p className="text-xs text-ink-3">Hear about a problem without having the site open: when the bot is down for a minute, keeps crashing, runs out of memory, has a secret refused, or the daily check finds a new problem. One message per problem, and one when it's running again.</p>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={project.alertsEnabled} onChange={(e) => update.mutate({ id: project.id, alertsEnabled: e.target.checked })} />
        Send alerts about this bot
      </label>

      {s && (
        <div className="border border-line rounded-lg p-3 space-y-3 text-sm">
          <p className="text-xs text-ink-3">Where alerts go (for all your bots):</p>

          <div className="space-y-1">
            <div className="font-medium">Discord {s.discord && <span className="text-xs text-green-800">connected ({s.discord})</span>}</div>
            <div className="flex flex-wrap gap-2">
              <input className={`${field} flex-1 min-w-[16rem]`} placeholder="https://discord.com/api/webhooks/…" value={discord} onChange={(e) => setDiscord(e.target.value)} aria-label="Discord webhook" />
              <button type="button" className={btn} disabled={!discord.trim()} onClick={() => save.mutate({ discordWebhook: discord.trim() })}>Save</button>
              {s.discord && <button type="button" className={btn} onClick={() => save.mutate({ discordWebhook: null })}>Remove</button>}
            </div>
            <p className="text-xs text-ink-3">In Discord: channel settings → Integrations → Webhooks → New Webhook → Copy Webhook URL.</p>
          </div>

          <div className="space-y-1">
            <div className="font-medium">Telegram {s.telegram && <span className="text-xs text-green-800">connected (chat {s.telegram.chatId})</span>}</div>
            <div className="flex flex-wrap gap-2">
              <input className={`${field} flex-1 min-w-[12rem]`} placeholder="Bot token from @BotFather" value={tgToken} onChange={(e) => setTgToken(e.target.value)} aria-label="Telegram bot token" type="password" autoComplete="off" />
              <input className={`${field} w-44`} placeholder="Chat id" value={tgChat} onChange={(e) => setTgChat(e.target.value)} aria-label="Telegram chat id" />
              <button type="button" className={btn} disabled={!tgToken.trim() || !tgChat.trim()} onClick={() => save.mutate({ telegram: { token: tgToken.trim(), chatId: tgChat.trim() } })}>Save</button>
              {s.telegram && <button type="button" className={btn} onClick={() => save.mutate({ telegram: null })}>Remove</button>}
            </div>
            <p className="text-xs text-ink-3">Send your bot a message first. Your chat id: message @userinfobot.</p>
          </div>

          <PhoneToggle />

          <label className="flex items-center gap-2">
            <input type="checkbox" checked={s.email} disabled={!s.emailAvailable} onChange={(e) => save.mutate({ email: e.target.checked })} />
            Email me {!s.emailAvailable && <span className="text-xs text-ink-3">(this server can't send email)</span>}
          </label>

          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={s.quietStart !== null} onChange={(e) => save.mutate(e.target.checked ? { quiet: { start: 23, end: 7 }, timeZone: s.timeZone === "UTC" ? TZ : s.timeZone } : { quiet: null })} />
              Quiet hours
            </label>
            {s.quietStart !== null && s.quietEnd !== null && (
              <>
                <select className={field} value={s.quietStart} aria-label="Quiet from" onChange={(e) => save.mutate({ quiet: { start: Number(e.target.value), end: s.quietEnd! } })}>
                  {HOURS.map((h) => <option key={h} value={h}>{String(h).padStart(2, "0")}:00</option>)}
                </select>
                to
                <select className={field} value={s.quietEnd} aria-label="Quiet until" onChange={(e) => save.mutate({ quiet: { start: s.quietStart!, end: Number(e.target.value) } })}>
                  {HOURS.map((h) => <option key={h} value={h}>{String(h).padStart(2, "0")}:00</option>)}
                </select>
                <span className="text-xs text-ink-3">({s.timeZone}) — problems found then are sent when they end, if they're still there.</span>
              </>
            )}
          </div>

          <label className="flex items-center gap-2">
            <input type="checkbox" checked={s.weeklyReport} onChange={(e) => save.mutate({ weeklyReport: e.target.checked, ...(s.timeZone === "UTC" && { timeZone: TZ }) })} />
            Weekly report: each bot's uptime, top commands, problems and fixes
          </label>

          <div className="flex items-center gap-2">
            <button type="button" className={btn} disabled={test.isPending} onClick={() => test.mutate()}>{test.isPending ? "Sending…" : "Send a test"}</button>
            {test.data && <span className="text-xs">{test.data.sent.length ? <span className="text-green-800">Sent to {test.data.sent.join(", ")}.</span> : null} {test.data.failed.map((f) => <span key={f.channel} className="text-red-700">{f.error} </span>)}</span>}
            {test.isError && <span className="text-xs text-red-700">{test.error.message}</span>}
          </div>
          {save.isError && <p className="text-xs text-red-700">{save.error.message}</p>}
        </div>
      )}

      {!!recent.data?.length && (
        <ul className="text-xs space-y-1" aria-label="Recent alerts">
          {recent.data.map((a) => (
            <li key={a.id} className="flex flex-wrap gap-2">
              <span className={a.closedAt ? "text-ink-3" : "text-red-700"}>{a.closedAt ? "✓" : "●"} {a.title}</span>
              <span className="text-ink-3">{new Date(a.openedAt).toLocaleString()}{a.closedAt && ` – ${new Date(a.closedAt).toLocaleTimeString()}`}</span>
              <span className="text-ink-3">{a.sentAt ? (a.sentTo ? `sent to ${a.sentTo}` : "not sent (no channel)") : a.closedAt ? "" : "not sent again yet (quiet hours, or you were told recently)"}</span>
              {a.error && <span className="text-red-700">{a.error}</span>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Step 40: notifications on this phone or browser (works when the site is closed). */
function PhoneToggle() {
  const [on, setOn] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const test = trpc.notifications.pushTest.useMutation();
  useEffect(() => { void pushOnHere().then(setOn).catch(() => setOn(false)); }, []);
  const flip = async (want: boolean) => {
    setBusy(true); setProblem(null);
    try {
      if (want) { const why = await turnPushOn(); if (why) setProblem(why); else setOn(true); }
      else { await turnPushOff(); setOn(false); }
    } catch (err) { setProblem((err as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="space-y-1">
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={!!on} disabled={busy || on === null || !pushSupported()} onChange={(e) => void flip(e.target.checked)} />
        Notifications on this device {!pushSupported() && <span className="text-xs text-ink-3">(not available in this browser)</span>}
        {on && <button type="button" className="px-2 py-0.5 rounded border border-line-strong text-xs" onClick={() => test.mutate()}>Test</button>}
      </label>
      {test.data && <p className="text-xs text-ink-3">{test.data.sent ? "Sent. It should pop up in a few seconds." : "Nothing was sent. Turn it off and on again."}</p>}
      {problem && <p className="text-xs text-red-700">{problem}</p>}
    </div>
  );
}
