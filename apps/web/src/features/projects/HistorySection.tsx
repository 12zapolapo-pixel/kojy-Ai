/**
 * Step 37: a bot's last 30 days — uptime (one bar per day) and a timeline of
 * its problems, fixes and alerts.
 */
import { trpc } from "../../lib/trpc";

const ICON = { problem: "●", fix: "✓", alert: "⚑" } as const;
const COLOR = { problem: "text-red-700", fix: "text-green-800", alert: "text-amber-700" } as const;

export function HistorySection({ projectId }: { projectId: string }) {
  const h = trpc.projects.history.useQuery({ id: projectId }, { refetchInterval: 60_000 });
  if (!h.data) return null;
  const { uptime30, days, events } = h.data;
  return (
    <section className="space-y-3 mb-6" data-testid="history">
      <div className="flex items-baseline gap-3">
        <h2 className="text-sm font-medium text-ink">Last 30 days</h2>
        {uptime30 !== null && <span className="text-sm"><strong>{uptime30.toFixed(uptime30 >= 99.995 ? 0 : 2)}%</strong> <span className="text-ink-3">uptime</span></span>}
      </div>
      <div className="flex gap-0.5 h-8 items-end" aria-label="Uptime per day">
        {days.map((d) => (
          <div key={d.day} title={d.uptime === null ? `${d.day}: before the bot existed` : `${d.day}: ${d.uptime}% up`}
            className={`flex-1 rounded-sm ${d.uptime === null ? "bg-ink/[0.05] h-2" : d.uptime >= 99.9 ? "bg-green-500 h-8" : d.uptime >= 95 ? "bg-amber-400 h-8" : "bg-red-400 h-8"}`} />
        ))}
      </div>
      <p className="text-xs text-ink-3">Time it should have been running but wasn't. Stopping it yourself doesn't count.</p>
      {events.length > 0 && (
        <ul className="text-xs space-y-1 max-h-64 overflow-y-auto">
          {events.map((e, i) => (
            <li key={i} className="flex gap-2">
              <span className="text-ink-3 shrink-0 w-36">{new Date(e.at).toLocaleString()}</span>
              <span className={COLOR[e.kind]}>{ICON[e.kind]}</span>
              <span className="text-ink-2">{e.text}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
