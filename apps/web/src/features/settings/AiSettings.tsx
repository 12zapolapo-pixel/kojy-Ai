/**
 * Settings → AI (admins): the AI models Kojy tries, in order, with today's use,
 * how often each hit its limit, and a Test button that sends each one a tiny
 * request. The keys stay server secrets: only the provider and model are shown.
 * OWNERSHIP: apps/web/src/features/settings
 */
import { useState } from "react";
import { trpc, type RouterOutputs } from "../../lib/trpc";
import { AiUsageList, type AiTestResult } from "../projects/AiUsage";

export function AiSettings() {
  const usage = trpc.projects.aiUsage.useQuery(undefined, { refetchInterval: 10_000 });
  const [tests, setTests] = useState<Record<string, AiTestResult>>();
  const test = trpc.projects.aiTest.useMutation({
    onSuccess: (d) => { setTests(Object.fromEntries(d.results.map((r) => [r.id, r]))); void usage.refetch(); },
  });
  const failed = tests ? Object.values(tests).filter((t) => !t.ok).length : 0;

  return (
    <section className="bg-white rounded-2xl border border-line shadow-card p-5 space-y-4" aria-label="AI models">
      <div className="flex flex-wrap items-start gap-3">
        <div className="flex-1 min-w-[14rem]">
          <h2 className="text-lg font-semibold text-ink">AI models</h2>
          <p className="text-sm text-ink-2">Kojy tries these from the top. When one is resting or out of quota, the next takes over and the chat says so. Keys are kept on the server and never shown.</p>
        </div>
        <button type="button" onClick={() => test.mutate()} disabled={test.isPending}
          className="px-3.5 py-2 rounded-lg bg-co text-white text-sm font-medium disabled:opacity-60">
          {test.isPending ? "Testing…" : "Test all"}
        </button>
      </div>
      {test.isError && <p className="text-sm text-red-700">{test.error.message}</p>}
      {tests && <p className="text-sm text-ink-2" role="status">{failed ? `${failed} of ${Object.keys(tests).length} didn't answer.` : `All ${Object.keys(tests).length} answered.`}</p>}
      {usage.isLoading && <p className="text-sm text-ink-3">Loading…</p>}
      {usage.isError && <p className="text-sm text-red-700">Couldn't load the AI models: {usage.error.message}</p>}
      {usage.data && <div className="text-sm"><AiUsageList data={usage.data} tests={tests} /></div>}
      {usage.data && usage.data.models.length > 1 && <JobOrders data={usage.data} onSaved={() => void usage.refetch()} />}
    </section>
  );
}

const JOB_TEXT: Record<string, { name: string; what: string }> = {
  think: { name: "Think", what: "Plans, hard bugs and the final review. Put your strongest model first. Small \"lite\", mini and nano models are skipped here while a stronger one is set up." },
  work: { name: "Work", what: "The many small steps: read, edit, test. Put your fastest strong model first. Small \"lite\", mini and nano models are skipped here while a stronger one is set up: they leave work half done." },
  quick: { name: "Quick", what: "Short answers like explaining an error. The models set for quick jobs only come first; they never write code." },
};

type Usage = RouterOutputs["projects"]["aiUsage"];

/** Step 19: each job's order of the models, changed with ↑ ↓ (saved at once; the runner uses it within 30s). */
function JobOrders({ data, onSaved }: { data: Usage; onSaved: () => void }) {
  const save = trpc.projects.aiJobOrder.useMutation({ onSuccess: onSaved });
  const model = (id: string) => data.models.find((x) => x.id === id);
  const name = (id: string) => { const m = model(id); return m ? `${m.model}${m.keyNo > 1 ? ` (key ${m.keyNo})` : ""}` : id; };
  const move = (job: string, order: string[], i: number, by: number) => {
    const next = [...order];
    const [id] = next.splice(i, 1);
    next.splice(i + by, 0, id!);
    save.mutate({ job, order: next });
  };
  return (
    <div className="space-y-2">
      <div>
        <h3 className="text-base font-semibold text-ink">Which AI does which job</h3>
        <p className="text-sm text-ink-2">Each job tries the models from the top; if one fails, the next takes over.</p>
      </div>
      {save.isError && <p className="text-sm text-red-700">{save.error.message}</p>}
      <div className="grid gap-3 xl:grid-cols-3">
        {data.jobs.map((j) => (
          <div key={j.job} className="rounded-xl border border-line p-3 text-sm" aria-label={`${JOB_TEXT[j.job]?.name ?? j.job} job`} role="group">
            <div className="flex items-center gap-2">
              <p className="font-medium text-ink">{JOB_TEXT[j.job]?.name ?? j.job}</p>
              {j.custom && (
                <button type="button" className="ml-auto text-xs text-co-ink hover:underline" disabled={save.isPending}
                  onClick={() => save.mutate({ job: j.job, order: null })}>Reset</button>
              )}
            </div>
            <p className="text-xs text-ink-3 mb-2">{JOB_TEXT[j.job]?.what}</p>
            <ol className="space-y-1">
              {j.order.map((id, i) => (
                <li key={id} className="flex items-center gap-1.5">
                  <span className="text-ink-3 w-4 text-right text-xs">{i + 1}</span>
                  <span className="truncate flex-1 text-ink-2" title={`${model(id)?.provider ?? ""} · ${name(id)}`}>{name(id)}</span>
                  <button type="button" aria-label={`Move ${name(id)} up`} disabled={i === 0 || save.isPending}
                    onClick={() => move(j.job, j.order, i, -1)} className="px-1 text-ink-3 hover:text-ink disabled:opacity-30">↑</button>
                  <button type="button" aria-label={`Move ${name(id)} down`} disabled={i === j.order.length - 1 || save.isPending}
                    onClick={() => move(j.job, j.order, i, 1)} className="px-1 text-ink-3 hover:text-ink disabled:opacity-30">↓</button>
                </li>
              ))}
            </ol>
          </div>
        ))}
      </div>
    </div>
  );
}
