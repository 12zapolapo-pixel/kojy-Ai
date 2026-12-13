/**
 * Step 32: the Discord panel — invite button with exactly the permissions the
 * code uses, the special settings to turn on in Discord's Developer Portal,
 * where the commands are synced (and "Update on my test server now"), and
 * stats: servers, members, commands used per day, errors and slowest commands.
 */
import { useState } from "react";
import clsx from "clsx";
import { trpc } from "../../lib/trpc";

/** True when the bot's code is a Discord bot (from the commands it has). */
export function useIsDiscord(projectId: string): boolean {
  const commands = trpc.projects.commands.useQuery({ id: projectId }, { staleTime: 60_000, retry: false });
  return commands.data?.platform === "discord";
}

const ago = (at: number) => {
  const s = Math.round((Date.now() - at) / 1000);
  return s < 60 ? "just now" : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86_400 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86_400)} days ago`;
};

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="border border-line rounded-xl bg-white">
      <header className="px-3 py-2 border-b border-line text-sm font-semibold text-ink">{title}</header>
      <div className="p-3 space-y-2 text-sm text-ink-2">{children}</div>
    </section>
  );
}

export function DiscordTab({ projectId, running }: { projectId: string; running: boolean }) {
  const [days, setDays] = useState(7);
  const q = trpc.projects.discord.useQuery({ id: projectId, days }, { refetchInterval: running ? 30_000 : false });
  const sync = trpc.projects.discordSync.useMutation({ onSuccess: () => void q.refetch() });
  if (q.isLoading) return <p className="p-4 text-sm text-ink-3">Loading…</p>;
  if (q.error) return <p className="p-4 text-sm text-red-700">{q.error.message}</p>;
  const d = q.data!;
  const lastSync = d.live?.syncs[0];
  const maxDay = Math.max(1, ...d.stats.perDay.map((x) => x.uses));
  const slowest = [...d.stats.commands].sort((a, b) => b.maxMs - a.maxMs).slice(0, 5);

  return (
    <div className="h-full overflow-y-auto p-4 grid gap-4 lg:grid-cols-2 max-w-5xl">
      <Card title="Add the bot to a server">
        {d.invite ? (
          <>
            <a href={d.invite.url} target="_blank" rel="noreferrer" className="inline-flex h-9 items-center px-4 rounded-lg bg-[#5865F2] text-white font-semibold">Invite to a server</a>
            <p>It asks only for what the code uses: {d.invite.permissions.join(", ")}.</p>
          </>
        ) : <p>Save the bot's token as <span className="font-mono">DISCORD_TOKEN</span> in Secrets to get its invite link.</p>}
        {d.portal.length > 0 && (
          <div className="rounded-lg bg-amber-50 border border-amber-200 p-2 text-amber-900">
            Turn these on in the Discord Developer Portal → your app → Bot → Privileged Gateway Intents:
            <ul className="list-disc ml-5 mt-1">{d.portal.map((x) => <li key={x}>{x}</li>)}</ul>
          </div>
        )}
      </Card>

      <Card title="Slash commands">
        {lastSync
          ? <p>Last updated {ago(lastSync.at)}: {lastSync.commands} commands {lastSync.scope === "global" ? "everywhere (can take up to an hour to show)" : "on one server (shows at once)"}.</p>
          : <p>{running ? "Not updated since the bot started." : "Start the bot to see where its commands are."}</p>}
        {d.testServer
          ? <button onClick={() => sync.mutate({ id: projectId })} disabled={!running || sync.isPending}
              className="h-9 px-4 rounded-lg bg-co text-white font-semibold disabled:opacity-50">{sync.isPending ? "Updating…" : "Update on my test server now"}</button>
          : <p className="text-ink-3">Save your test server's id as <span className="font-mono">DISCORD_GUILD_ID</span> in Secrets to update commands there instantly.</p>}
        {sync.data?.msg && <p className="text-green-800">{sync.data.msg}</p>}
        {sync.error && <p className="text-red-700">{sync.error.message}</p>}
      </Card>

      <Card title="Reach">
        {d.live?.servers != null
          ? <p><b className="text-ink text-lg">{d.live.servers}</b> servers · <b className="text-ink text-lg">{d.live.members ?? 0}</b> members{d.live.seenAt ? ` (as of ${ago(d.live.seenAt)})` : ""}</p>
          : <p>{running ? "Waiting for the bot to connect to Discord…" : "Start the bot to see its servers."}</p>}
      </Card>

      <Card title="Commands used">
        <div className="flex gap-1.5">
          {[1, 7, 30].map((n) => (
            <button key={n} onClick={() => setDays(n)} className={clsx("px-3 py-1 rounded-lg border text-xs", days === n ? "bg-co/15 border-co/30 text-co-ink" : "border-line text-ink-3")}>{n === 1 ? "Today" : `${n} days`}</button>
          ))}
        </div>
        {d.stats.commands.length === 0 ? <p className="text-ink-3">No commands used in this period yet.</p> : (
          <>
            <div className="flex items-end gap-1 h-16" aria-label="Commands per day">
              {d.stats.perDay.map((x) => <div key={x.day} title={`${x.day}: ${x.uses}`} className="flex-1 bg-co/70 rounded-t" style={{ height: `${Math.max(6, (x.uses / maxDay) * 100)}%` }} />)}
            </div>
            <table className="w-full text-xs">
              <thead><tr className="text-left text-ink-3"><th>Command</th><th className="text-right">Used</th><th className="text-right">Errors</th><th className="text-right">Avg</th></tr></thead>
              <tbody>
                {d.stats.commands.map((c) => (
                  <tr key={c.name ?? "?"} className="border-t border-line">
                    <td className="font-mono py-1">{c.name}</td><td className="text-right">{c.uses}</td>
                    <td className={clsx("text-right", c.errors > 0 && "text-red-700 font-semibold")}>{c.errors}</td><td className="text-right">{c.avgMs} ms</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {slowest[0] && slowest[0].maxMs >= 1000 && <p className="text-ink-3">Slowest: {slowest.filter((c) => c.maxMs >= 1000).map((c) => `${c.name} (${(c.maxMs / 1000).toFixed(1)} s)`).join(", ")}. Discord gives up after 3 s unless the command defers.</p>}
          </>
        )}
      </Card>
    </div>
  );
}
