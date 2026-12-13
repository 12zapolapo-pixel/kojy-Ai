/**
 * Settings → AI (admins): the AI models Kojy tries, in order, with today's use,
 * how often each hit its limit, and a Test button that sends each one a tiny
 * request. The keys stay server secrets: only the provider and model are shown.
 * OWNERSHIP: apps/web/src/features/settings
 */
import { useState } from "react";
import { trpc } from "../../lib/trpc";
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
    </section>
  );
}
