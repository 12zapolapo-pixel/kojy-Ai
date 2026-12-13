/**
 * The report card (Checks tab, and the same card in the chat): packages,
 * code, Discord, secrets, every command, unfinished parts and health, each
 * ✅ / ⚠ / ❌. The runner makes it; "Test all" asks for a new one and
 * "Fix with Kojy" sends every red line to Kojy as one request.
 * OWNERSHIP: apps/web/src/features/projects
 */

import { useState } from "react";
import clsx from "clsx";
import { MARK_ICON, agoText, fixTask, sinceText, type BotReport, type ReportMark } from "@kojyai/shared/report";
import { trpc, trpcClient } from "../../lib/trpc";

const MARK_CLS: Record<ReportMark, string> = { ok: "text-emerald-700", warn: "text-amber-700", bad: "text-red-700", info: "text-ink-3" };

export function ReportCard({ report, projectId, compact = false, onFix }: {
  report: BotReport; projectId: string; compact?: boolean; onFix?: (() => void) | undefined;
}) {
  const [fixing, setFixing] = useState(false);
  const since = sinceText(report);
  const fix = async () => {
    setFixing(true);
    try { await trpcClient.projects.chatSend.mutate({ id: projectId, text: fixTask(report) }); onFix?.(); } finally { setFixing(false); }
  };
  return (
    <div className="border border-line rounded-lg p-3 text-xs space-y-2" role="region" aria-label="Report card">
      <div className="flex flex-wrap items-center gap-2">
        <span className={clsx("font-semibold text-sm", report.reds ? "text-red-700" : "text-emerald-700")}>
          {report.reds ? `${report.reds} ❌` : "All green ✅"}{report.warns ? ` · ${report.warns} ⚠` : ""}
        </span>
        <span className="text-ink-3">checked {agoText(Date.now() - report.at)}{since ? ` · ${since}` : ""}</span>
        {report.reds > 0 && (
          <button onClick={() => void fix()} disabled={fixing} className="ml-auto px-2.5 py-1 rounded-lg border border-co/40 text-co-ink hover:bg-co/10 disabled:opacity-50">
            {fixing ? "Sending…" : "Fix with Kojy"}
          </button>
        )}
      </div>
      <table className="w-full"><tbody>
        {report.sections.map((s) => {
          const shown = s.lines.filter((l) => l.mark === "bad" || l.mark === "warn" || (!compact && l.mark !== "ok"));
          return (
            <tr key={s.id} className="align-top border-t border-line first:border-t-0">
              <td className="py-1.5 pr-3 text-ink-2 whitespace-nowrap">{s.title}</td>
              <td className="py-1.5">
                <span className={MARK_CLS[s.mark]}>{MARK_ICON[s.mark]}</span> <span className="text-ink">{s.summary}</span>
                {shown.length > 0 && (
                  <ul className="mt-1 space-y-0.5">
                    {shown.slice(0, compact ? 5 : 40).map((l, i) => (
                      <li key={i} className={clsx("break-words", MARK_CLS[l.mark])}>
                        {MARK_ICON[l.mark]} {l.text}{l.where && <span className="text-ink-3 font-mono"> ({l.where})</span>}
                        {l.mark === "bad" && l.fixBy === "owner" && <span className="text-ink-3"> — needs you</span>}
                      </li>
                    ))}
                    {shown.length > (compact ? 5 : 40) && <li className="text-ink-3">…and {shown.length - (compact ? 5 : 40)} more (Checks tab)</li>}
                  </ul>
                )}
              </td>
            </tr>
          );
        })}
      </tbody></table>
    </div>
  );
}

export function ChecksTab({ projectId }: { projectId: string }) {
  const utils = trpc.useUtils();
  const q = trpc.projects.report.useQuery({ id: projectId }, { refetchInterval: (query) => (query.state.data?.running ? 3000 : false) });
  const run = trpc.projects.runReport.useMutation({ onSuccess: () => void utils.projects.report.invalidate({ id: projectId }) });
  const running = q.data?.running || run.isPending;
  const [updating, setUpdating] = useState<"idle" | "sending" | "sent">("idle");
  return (
    <div className="h-full overflow-auto p-4 space-y-3 max-w-3xl">
      <div className="flex items-center gap-3">
        <h2 className="text-sm font-semibold text-ink">Report card</h2>
        <button type="button" disabled={updating !== "idle"} title="Kojy tries the newest versions, tests every command before and after, and keeps them only if nothing broke"
          onClick={() => { setUpdating("sending"); void trpcClient.projects.chatSend.mutate({ id: projectId, text: "Update the bot's packages safely (update_packages) and tell me what changed." }).then(() => setUpdating("sent"), () => setUpdating("idle")); }}
          className="ml-auto px-3 py-1.5 rounded-lg border border-line-strong text-ink-2 text-sm hover:text-ink disabled:opacity-50">
          {updating === "sent" ? "Asked Kojy ✓ (see the chat)" : updating === "sending" ? "Sending…" : "Update packages"}
        </button>
        <button onClick={() => run.mutate({ id: projectId })} disabled={running}
          className="px-3 py-1.5 rounded-lg bg-co text-white text-sm disabled:opacity-50">
          {running ? "Checking… (about a minute)" : "Test all"}
        </button>
      </div>
      {run.error && <p className="text-sm text-red-700">{run.error.message}</p>}
      {q.data?.report ? <ReportCard report={q.data.report} projectId={projectId} />
        : !q.isLoading && <p className="text-sm text-ink-3">No report card yet. “Test all” checks the packages, the code, the secrets and tries every command in a copy of the bot (the real one isn't touched).</p>}
      {(q.data?.history.length ?? 0) > 1 && (
        <div className="text-xs text-ink-3">
          <p className="mb-1">Earlier cards</p>
          <ul className="space-y-0.5">
            {q.data!.history.slice(1).map((h) => (
              <li key={h.id}>{new Date(h.at).toLocaleString()} — {h.reds ? `${h.reds} ❌` : "all green"}{h.warns ? `, ${h.warns} ⚠` : ""} <span className="opacity-70">({h.trigger})</span></li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
