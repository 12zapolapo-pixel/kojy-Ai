/**
 * Infrastructure Page — live status of the server and every KojyAI service.
 * OWNERSHIP: apps/web/src/features/infrastructure
 *
 * Reads system.status (measured: pings, heartbeats, the last backup and
 * restore drill, job queues). Refreshes every 15s.
 */

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { getQueryKey } from "@trpc/react-query";
import clsx from "clsx";
import { trpc, trpcClient } from "../../lib/trpc";
import { PageLoader } from "../../components/PageLoader";
import { useWsStore } from "../../state/wsStore";
import { useAuthStore } from "../../state/authStore";

const ago = (ts: number) => {
  const s = Math.round((Date.now() - ts) / 1000);
  return s < 90 ? `${s}s ago` : s < 5400 ? `${Math.round(s / 60)} min ago` : s < 172800 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} days ago`;
};
const dur = (s: number) => (s < 3600 ? `${Math.round(s / 60)} min` : s < 172800 ? `${Math.round(s / 3600)} h` : `${Math.round(s / 86400)} days`);

interface RunnerId { id: string; host: string; pid: number; startedAt: number }

function Service({ name, ok, detail, hint }: { name: string; ok: boolean; detail: string; hint?: string | undefined }) {
  return (
    <div className={clsx("rounded-xl border p-4", ok ? "border-line bg-ink/[0.03]" : "border-red-500/30 bg-red-500/5")}>
      <div className="flex items-center gap-2">
        <span className={clsx("w-2 h-2 rounded-full", ok ? "bg-co" : "bg-red-400")} />
        <span className="text-sm text-ink">{name}</span>
        <span className={clsx("ml-auto text-[11px]", ok ? "text-co-ink" : "text-red-700")}>{ok ? "OK" : "DOWN"}</span>
      </div>
      <p className="text-xs text-ink-3 mt-2">{detail}</p>
      {!ok && hint && <p className="text-[11px] text-red-700 mt-1">{hint}</p>}
    </div>
  );
}

interface PackageSite { ok: boolean; checkedAt: number; index: string; problem: string | null; python?: string | null; pythonProblem?: string | null }

/** Step 11: can bots install packages? The runner tries the package site with the bots' proxy and certificate settings. */
function PackageSiteCard({ site, checking }: { site: PackageSite | null | undefined; checking: boolean }) {
  const recheck = trpc.system.recheckPackageSite.useMutation();
  const waiting = checking || (recheck.isSuccess && (!site || site.checkedAt < recheck.data.at));
  const name = site?.index === "PyPI" || !site ? "PyPI" : site.index;
  const ok = !!site?.ok;
  return (
    <div className={clsx("rounded-xl border p-4", !site || ok ? "border-line bg-ink/[0.03]" : "border-red-500/30 bg-red-500/5")}>
      <div className="flex items-center gap-2">
        <span className={clsx("w-2 h-2 rounded-full", !site ? "bg-ink/20" : ok ? "bg-co" : "bg-red-400")} />
        <span className="text-sm text-ink">Package site ({name})</span>
        <span className={clsx("ml-auto text-[11px]", !site ? "text-ink-3" : ok ? "text-co-ink" : "text-red-700")}>{!site ? "NOT CHECKED" : ok ? "REACHABLE" : "CAN'T REACH"}</span>
      </div>
      <p className={clsx("text-xs mt-2", ok || !site ? "text-ink-3" : "text-red-700")}>
        {!site ? "The runner checks when it starts and every 10 minutes."
          : ok ? `Bots can install packages${site.python ? ` (Python ${site.python})` : ""}. Checked ${ago(site.checkedAt)}.`
            : `${site.problem ?? "Bots can't install packages."} (checked ${ago(site.checkedAt)})`}
      </p>
      {site?.pythonProblem && <p className="text-xs mt-2 text-amber-700" role="alert">{site.pythonProblem}</p>}
      <button type="button" className="mt-2 text-[11px] text-ink-2 underline disabled:opacity-50 disabled:no-underline" disabled={waiting || recheck.isPending}
        onClick={() => recheck.mutate()}>{waiting ? "Checking…" : "Check again"}</button>
      {recheck.isError && <p className="text-[11px] text-red-700 mt-1">{recheck.error.message}</p>}
    </div>
  );
}

function Meter({ label, used, total, unit }: { label: string; used: number; total: number; unit: string }) {
  const pct = total ? Math.min(100, Math.round((used / total) * 100)) : 0;
  return (
    <div>
      <div className="flex justify-between text-xs text-ink-3"><span>{label}</span><span>{used.toLocaleString()} / {total.toLocaleString()} {unit} ({pct}%)</span></div>
      <div className="h-1.5 bg-ink/[0.04] rounded mt-1"><div className={clsx("h-full rounded", pct > 90 ? "bg-red-400" : pct > 75 ? "bg-amber-400" : "bg-co")} style={{ width: `${pct}%` }} /></div>
    </div>
  );
}

/** Security plan S1: people who aren't admins see only whether things work. */
function BareStatus() {
  const { data, isLoading } = trpc.system.health.useQuery(undefined, { refetchInterval: 30_000 });
  if (isLoading) return <PageLoader message="Checking the server…" />;
  const row = (label: string, up: boolean | undefined) => (
    <li className="flex items-center justify-between px-4 py-3">
      <span className="text-sm text-ink">{label}</span>
      <span className={clsx("text-xs font-semibold", up ? "text-emerald-700" : "text-red-700")}>{up ? "Working" : "Down"}</span>
    </li>
  );
  return (
    <div className="h-full overflow-y-auto">
      <div className="px-6 py-4 border-b border-line bg-canvas">
        <h1 className="text-lg font-semibold text-ink">Server status</h1>
        <p className="text-xs text-ink-3 mt-0.5">{data?.ok ? "Everything is working." : "Something isn't working right now. Please try again in a few minutes."}</p>
      </div>
      <ul className="m-6 max-w-md divide-y divide-line rounded-lg border border-line bg-white" aria-label="Status">
        {row("Website", data?.website)}
        {row("Running bots", data?.bots)}
      </ul>
    </div>
  );
}

export default function InfraPage() {
  const role = useAuthStore((s) => s.user?.role);
  if (role !== "admin" && role !== "superadmin") return <BareStatus />;
  return <FullStatus />;
}

const API_BASE = (import.meta.env.VITE_API_URL as string | undefined) ?? "/api";
const smallInput = "h-8 px-2 rounded-lg border border-line-strong bg-transparent text-xs text-ink min-w-0";
const smallBtn = "h-8 px-3 rounded-lg bg-co text-white text-xs font-semibold disabled:opacity-50";
const quietBtn = "h-8 px-3 rounded-lg border border-line text-xs text-ink-2 disabled:opacity-50";

/** The owner's own copy of everything, to keep off this server. */
function DownloadEverything() {
  const { data } = trpc.system.fullBackup.useQuery();
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const link = trpc.system.fullBackupLink.useMutation({
    onSuccess: (r) => { setOpen(false); setPassword(""); window.location.assign(`${API_BASE}${r.path}`); },
  });
  if (!data) return null;
  const old = !data.downloadedAt || Date.now() - data.downloadedAt > 30 * 86_400_000;
  return (
    <div className="pt-2 border-t border-line space-y-2">
      <p className={clsx("text-xs", old ? "text-amber-700" : "text-ink-3")}>
        {data.downloadedAt ? `You downloaded a copy ${ago(data.downloadedAt)}.` : "You haven't downloaded a copy yet."}
        {old && " These backups are on this server's own disk, so keep one on your computer too."}
      </p>
      {data.problem ? <p className="text-xs text-ink-3">{data.problem}</p> : !open ? (
        <button type="button" className={quietBtn} onClick={() => setOpen(true)}>Download everything ({Math.max(1, Math.round(data.bytes / 1048576))} MB)</button>
      ) : (
        <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); link.mutate({ password }); }}>
          <input className={`${smallInput} flex-1`} type="password" autoComplete="current-password" autoFocus value={password}
            onChange={(e) => setPassword(e.target.value)} placeholder="Your password" aria-label="Your password" />
          <button className={smallBtn} disabled={!password || link.isPending}>{link.isPending ? "Checking…" : "Download"}</button>
          <button type="button" className={quietBtn} onClick={() => { setOpen(false); setPassword(""); link.reset(); }}>Cancel</button>
        </form>
      )}
      {link.error && <p className="text-xs text-red-700" role="alert">{link.error.message}</p>}
      {open && <p className="text-xs text-ink-3">One zip with the database and all {data.bots} bots. Keep it private. The server's encryption key isn't in it, and the notes inside explain how to put it back.</p>}
    </div>
  );
}

/** Email for password resets and alerts: a free Resend key, added here instead of on the server. */
function EmailCard() {
  const utils = trpc.useUtils();
  const { data } = trpc.system.email.useQuery();
  const [key, setKey] = useState("");
  const [from, setFrom] = useState("");
  const done = () => { setKey(""); setFrom(""); void utils.system.email.invalidate(); };
  const save = trpc.system.saveEmail.useMutation({ onSuccess: done });
  const remove = trpc.system.removeEmail.useMutation({ onSuccess: () => { save.reset(); done(); } });
  if (!data) return null;
  return (
    <section className="bg-ink/[0.02] border border-line rounded-xl p-4 space-y-2">
      <h2 className="text-sm text-ink-2">Email</h2>
      {data.source ? (
        <>
          <p className="text-xs text-ink-2">On, sent from {data.from}.{data.source === "env" ? " Set in the server's .env file." : ""}</p>
          {!data.ownDomain && <p className="text-xs text-ink-3">Without your own domain, it only reaches the address you signed up to Resend with. That's enough for your own password resets and alerts.</p>}
          {save.isSuccess && <p className="text-xs text-co-ink" role="status">Test email sent to {save.data.sentTo}.</p>}
          {data.source === "site" && <button type="button" className={quietBtn} disabled={remove.isPending} onClick={() => remove.mutate()}>Turn off</button>}
        </>
      ) : (
        <>
          <p className="text-xs text-ink-3">Off, so a forgotten password can't be reset by email. It's free: sign up at <a className="text-co-ink hover:underline" href="https://resend.com/signup" target="_blank" rel="noreferrer">resend.com</a> with {data.you}, make an API key and paste it here.</p>
          <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); save.mutate({ key: key.trim(), from: from.trim() || null }); }}>
            <input className={`${smallInput} w-full`} type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder="re_…" aria-label="Resend API key" />
            <input className={`${smallInput} w-full`} value={from} onChange={(e) => setFrom(e.target.value)} placeholder="Sender (only with your own domain): kojy@yourdomain.com" aria-label="Sender address, only with your own domain" />
            <button className={smallBtn} disabled={!key.trim() || save.isPending}>{save.isPending ? "Sending a test…" : "Save and send me a test"}</button>
          </form>
        </>
      )}
      {(save.error ?? remove.error) && <p className="text-xs text-red-700" role="alert">{(save.error ?? remove.error)!.message}</p>}
    </section>
  );
}

function FullStatus() {
  const role = useAuthStore((s) => s.user?.role);
  const ws = useWsStore((s) => ({ connected: s.connected, latency: s.latencyMs }));
  const { data, isLoading, isError, error } = useQuery({
    queryKey: getQueryKey(trpc.system.status, undefined, "query"),
    queryFn: () => trpcClient.system.status.query(),
    refetchInterval: 15_000,
  });
  if (isLoading) return <PageLoader message="Checking the server…" />;
  if (isError || !data) return <p className="p-6 text-sm text-red-700">{error?.message ?? "Couldn't load status"}</p>;

  const runner = data.runner.heartbeat as null | { bots: number; rssMb: number; load: number[]; cpus: number; memTotalMb: number; memFreeMb: number; hostUptimeS: number; uptimeS: number; disk: { totalGb: number; freeGb: number; usedShare?: number; warn?: boolean } | null; tidy?: { at: number; removed: number; freedMb: number } | null;
    sandbox?: { enabled: boolean; mode: string; reason: string; commandsAllowed: boolean };
    egress?: { enabled: boolean; mode: string; reason: string };
    runner?: RunnerId; projectsDir?: string; folderProblem?: string | null; packageSite?: PackageSite | null; checkingPackageSite?: boolean };
  const standby = ((data.runner as { standby?: RunnerId[] }).standby ?? []);
  const worker = data.worker.heartbeat as null | { rssMb: number; uptimeS: number };
  const backup = data.backup as null | { ok: boolean; file?: string; size?: number; at: number; entries?: number; error?: string; drill?: Record<string, number> | null; drillAt?: number | null };
  const py = data.bots.python as Record<string, number>;
  const js = data.bots.js as Record<string, number>;
  const sum = (o: Record<string, number>) => Object.values(o).reduce((a, b) => a + b, 0);
  const backupStale = backup?.ok && Date.now() - backup.at > 36 * 3600_000;
  const botBackup = data.botBackup as null | { ok: boolean; at: number; night?: string; bots?: number; saved?: number; bytes?: number; empty?: number; unsteady?: string[]; unreadable?: string[]; copiedToCloud?: boolean; error?: string };

  return (
    <div className="h-full overflow-y-auto">
      <div className="px-6 py-4 border-b border-line bg-canvas">
        <h1 className="text-lg font-semibold text-ink">Server status</h1>
        <p className="text-xs text-ink-3 mt-0.5">Checked {ago(data.checkedAt)} · refreshes every 15 seconds</p>
      </div>
      <div className="p-6 space-y-6 max-w-6xl">
        {runner?.sandbox && !runner.sandbox.enabled && (
          <div role="alert" className="rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-800">
            <p className="font-semibold">The bot sandbox is off: bots run as the server's own user and can read its secrets and other bots' files.</p>
            <p className="mt-1">
              {runner.sandbox.mode === "off"
                ? "RUNNER_SANDBOX=off was set on purpose, so the Shell and Kojy's commands are allowed too."
                : `It isn't working here (${runner.sandbox.reason}), so the Shell and Kojy's commands are refused.`}{" "}
              Run KojyAI from its Docker image (it includes the sandbox), or see docs/SECURITY_RUNNER.md.
            </p>
          </div>
        )}
        {runner?.sandbox?.enabled && runner.egress && !runner.egress.enabled && (
          <div role="alert" className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            <p className="font-semibold">The bots' network firewall is off: bots can reach the database, Redis, the API and the cloud metadata address.</p>
            <p className="mt-1">{runner.egress.reason}. Give the runner the NET_ADMIN capability, or see docs/SECURITY_RUNNER.md.</p>
          </div>
        )}
        {runner?.folderProblem && (
          <div role="alert" className="rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-800">
            <p className="font-semibold">The runner and the website use different folders for bot files.</p>
            <p className="mt-1">{runner.folderProblem}</p>
          </div>
        )}
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <Service name="API" ok detail={`Up ${dur(data.api.uptimeS)} · ${data.api.rssMb} MB · Node ${data.api.node}`} />
          <Service name="Database (Postgres)" ok={data.database.ok} detail={data.database.ok ? `${data.database.latencyMs} ms · ${data.database.sizeMb} MB` : data.database.error ?? ""} hint="docker compose logs postgres" />
          <Service name="Redis" ok={data.redis.ok} detail={data.redis.ok ? `${data.redis.latencyMs} ms · ${data.redis.usedMb} MB used` : data.redis.error ?? ""} hint="docker compose logs redis" />
          <Service name="Python bot runner" ok={data.runner.ok && !runner?.folderProblem}
            detail={runner ? `${runner.bots} bots running · ${runner.rssMb} MB · up ${dur(runner.uptimeS)}${runner.runner ? ` · active: ${runner.runner.id} on ${runner.runner.host}` : ""}${standby.length ? ` · ${standby.length} waiting to take over (${standby.map((r) => `${r.id} on ${r.host}`).join(", ")})` : ""}` : standby.length ? `No active runner yet; ${standby.length} waiting` : "No heartbeat"}
            hint="Python bots are not running: docker compose logs runner" />
          <Service name="Background worker" ok={data.worker.ok} detail={worker ? `${worker.rssMb} MB · up ${dur(worker.uptimeS)}` : "No heartbeat"} hint="Backups, emails and JS bot start/stop need it: docker compose logs worker" />
          <Service name="Live updates (WebSocket)" ok={ws.connected} detail={ws.connected ? `${ws.latency ?? "?"} ms` : "Not connected from this browser"} />
          {runner && <PackageSiteCard site={runner.packageSite} checking={!!runner.checkingPackageSite} />}
        </div>

        {runner && (
          <section className="bg-ink/[0.02] border border-line rounded-xl p-4 space-y-3">
            <h2 className="text-sm text-ink-2">Server</h2>
            <Meter label="Memory" used={runner.memTotalMb - runner.memFreeMb} total={runner.memTotalMb} unit="MB" />
            {runner.disk && <Meter label="Disk (bots volume)" used={+(runner.disk.totalGb - runner.disk.freeGb).toFixed(1)} total={runner.disk.totalGb} unit="GB" />}
            {runner.disk?.warn && <p className="text-xs text-red-700" role="alert">The bots' disk is {Math.round((runner.disk.usedShare ?? 0) * 100)}% full. Bots that write files fail when it's full: free space (old backups, large bot folders) or give the server a bigger disk.</p>}
            {runner.tidy && runner.tidy.removed > 0 && <p className="text-xs text-ink-3">Removed {runner.tidy.removed} package folder{runner.tidy.removed === 1 ? "" : "s"} of deleted bots ({runner.tidy.freedMb} MB) on {new Date(runner.tidy.at).toLocaleDateString()}.</p>}
            <p className="text-xs text-ink-3">CPU load {runner.load.join(" / ")} (1/5/15 min) on {runner.cpus} cores · server up {dur(runner.hostUptimeS)}</p>
          </section>
        )}

        <div className="grid gap-6 lg:grid-cols-2">
          <section className="bg-ink/[0.02] border border-line rounded-xl p-4 space-y-2">
            <h2 className="text-sm text-ink-2">Bots</h2>
            <p className="text-xs text-ink-2">🐍 Python: {sum(py)} total · {py.running ?? 0} running{py.crashed ? ` · ${py.crashed} crashed` : ""}{py.error ? ` · ${py.error} error` : ""}</p>
            <p className="text-xs text-ink-2">JS: {sum(js)} total · {js.online ?? 0} online{js.error ? ` · ${js.error} error` : ""}{js.suspended ? ` · ${js.suspended} suspended` : ""}</p>
            <p className="text-xs text-ink-3 pt-2">Coder AI: {data.ai.groq ? "Groq key set" : "no Groq key — set GROQ_API_KEY in .env"} · Alerts: {data.ai.alertsWebhook ? "webhook on" : "set ALERT_WEBHOOK_URL in .env to get alerts in Discord"}</p>
            <p className="text-xs text-ink-3">Kojy's web search: {data.search.join(", then ")}{data.search.length === 1 ? " (set BRAVE_SEARCH_API_KEY, TAVILY_API_KEY or SERPER_API_KEY in .env for a steadier search service)" : ""}</p>
          </section>

          <section className={clsx("border rounded-xl p-4 space-y-2", backup && !backup.ok ? "border-red-500/30 bg-red-500/5" : backupStale ? "border-amber-500/30 bg-amber-500/5" : "border-line bg-ink/[0.02]")}>
            <h2 className="text-sm text-ink-2">Backups</h2>
            {!backup && <p className="text-xs text-ink-3">No backup has run since the worker started. They run daily.</p>}
            {backup?.ok && (
              <>
                <p className="text-xs text-ink-2">Last backup {ago(backup.at)} · {((backup.size ?? 0) / 1048576).toFixed(1)} MB · {backup.entries} items, archive checked OK</p>
                <p className="text-xs text-ink-3">{backup.drill
                  ? `Restore drill passed ${ago(backup.drillAt!)}: ${backup.drill.users} users, ${backup.drill.bots} JS bots, ${backup.drill.projects} Python bots restored into a test database.`
                  : "A full restore drill runs every Sunday."}</p>
                {backupStale && <p className="text-xs text-amber-700">The last backup is over a day and a half old — check the worker.</p>}
              </>
            )}
            {backup && !backup.ok && <p className="text-xs text-red-700">Last backup FAILED {ago(backup.at)}: {backup.error}</p>}
            {botBackup?.ok && (
              <p className="text-xs text-ink-2">
                Bot files {ago(botBackup.at)}: {botBackup.saved ?? 0} of {botBackup.bots ?? 0} bots saved (code + saved data) · {((botBackup.bytes ?? 0) / 1048576).toFixed(1)} MB
                {botBackup.empty ? ` · ${botBackup.empty} with no files yet` : ""}{botBackup.copiedToCloud ? " · copied to cloud storage" : ""}
              </p>
            )}
            {botBackup?.ok && !!botBackup.unsteady?.length && (
              <p className="text-xs text-amber-700">Kept changing while copied (saved anyway): {botBackup.unsteady.slice(0, 5).join(", ")}{botBackup.unsteady.length > 5 ? "…" : ""}</p>
            )}
            {botBackup?.ok && !!botBackup.unreadable?.length && (
              <p className="text-xs text-amber-700">Private to the bot, so not in its copy: {botBackup.unreadable.slice(0, 5).join(", ")}{botBackup.unreadable.length > 5 ? "…" : ""}</p>
            )}
            {botBackup && !botBackup.ok && <p className="text-xs text-red-700">Bot backup FAILED {ago(botBackup.at)}: {botBackup.error}</p>}
            {role === "superadmin" && <DownloadEverything />}
          </section>
          {role === "superadmin" && <EmailCard />}
        </div>

        <section className="bg-ink/[0.02] border border-line rounded-xl p-4 overflow-x-auto">
          <h2 className="text-sm text-ink-2 mb-3">Job queues</h2>
          <table className="w-full text-xs">
            <thead className="text-ink-3 text-left"><tr><th className="py-1">Queue</th><th>Waiting</th><th>Running</th><th>Delayed</th><th>Failed</th><th>Done</th></tr></thead>
            <tbody className="text-ink-2">
              {data.queues.map((q) => (
                <tr key={q.name} className="border-t border-line">
                  <td className="py-1 font-mono">{q.name}</td><td>{q.waiting}</td><td>{q.active}</td><td>{q.delayed}</td>
                  <td className={clsx(q.failed > 0 && "text-amber-700")}>{q.failed}</td><td className="text-ink-3">{q.completed}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      </div>
    </div>
  );
}
