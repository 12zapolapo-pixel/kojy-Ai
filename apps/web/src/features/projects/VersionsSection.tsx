/**
 * Step 39: every saved version of the bot's code — Kojy's changes, yours,
 * uploads and GitHub — newest first. Compare any two, or one with the code
 * now, and restore any one (the bot's data is never touched).
 */
import { useState } from "react";
import { trpc } from "../../lib/trpc";
import { DiffView } from "./ChatTab";

/** Who made the change that came after this version (from what the version was saved before). */
export function versionOrigin(reason: string): "Kojy" | "You" | "Upload" | "GitHub" | "KojyAI" {
  if (/^Before (Kojy(?!AI)|the coder AI|a big restructure|undoing an automatic fix)/.test(reason)) return "Kojy";
  if (/your edits|you /i.test(reason)) return "You";
  if (/upload/i.test(reason)) return "Upload";
  if (/git|pull|commit|branch/i.test(reason)) return "GitHub";
  return "KojyAI";
}

const TAG: Record<ReturnType<typeof versionOrigin>, string> = {
  Kojy: "bg-co-tint text-co-ink", You: "bg-green-100 text-green-900", Upload: "bg-amber-100 text-amber-900", GitHub: "bg-ink/[0.07] text-ink", KojyAI: "bg-ink/[0.05] text-ink-2",
};

export function VersionsSection({ projectId }: { projectId: string }) {
  const utils = trpc.useUtils();
  const list = trpc.projects.snapshots.useQuery({ id: projectId });
  const [picked, setPicked] = useState<string[]>([]);
  // Older first: compare the older version against the newer one (or the code now).
  const ordered = [...picked].sort((a, b) => Number(a) - Number(b));
  const diff = trpc.projects.snapshotDiff.useQuery(
    { id: projectId, snapshotId: ordered[0] ?? "0", ...(ordered[1] ? { against: ordered[1] } : {}) },
    { enabled: ordered.length > 0 },
  );
  const restore = trpc.projects.restoreSnapshot.useMutation({ onSuccess: () => { setPicked([]); void utils.projects.invalidate(); } });
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p.slice(-1), id]));
  const when = (id: string) => new Date(list.data?.find((s) => s.id === id)?.createdAt ?? 0).toLocaleString();

  return (
    <section className="space-y-2" data-testid="versions">
      <h2 className="text-sm font-medium text-ink">Versions</h2>
      <p className="text-xs text-ink-3">A copy of the code is kept before every change. Tick one to compare it with the code now, or two to compare them.</p>
      {list.data?.length === 0 && <p className="text-xs text-ink-3">No saved versions yet.</p>}
      <ul className="max-h-72 overflow-y-auto text-sm divide-y divide-line border border-line rounded-lg">
        {list.data?.map((s) => {
          const origin = versionOrigin(s.reason);
          return (
            <li key={s.id} className="flex items-center gap-2 px-2 py-1.5">
              <input type="checkbox" checked={picked.includes(s.id)} onChange={() => toggle(s.id)} aria-label={`Compare the version from ${new Date(s.createdAt).toLocaleString()}`} />
              <span className={`px-1.5 py-0.5 rounded text-[11px] font-semibold ${TAG[origin]}`}>{origin}</span>
              <span className="flex-1 truncate text-ink-2">{s.reason || "Saved version"}</span>
              <span className="text-xs text-ink-3 shrink-0">{new Date(s.createdAt).toLocaleString()}</span>
              <button type="button" className="text-xs px-2 py-0.5 rounded border border-line-strong" disabled={restore.isPending}
                onClick={() => { if (window.confirm(`Restore the code from ${new Date(s.createdAt).toLocaleString()}? The code now is kept as a version too.`)) restore.mutate({ id: projectId, snapshotId: s.id }); }}>Restore</button>
            </li>
          );
        })}
      </ul>
      {ordered.length > 0 && (
        <div className="border border-line rounded-lg p-2 text-xs space-y-1">
          <p className="font-medium text-ink">{ordered[1] ? `From ${when(ordered[0]!)} to ${when(ordered[1])}` : `From ${when(ordered[0]!)} to the code now`}</p>
          {diff.isLoading && <p className="text-ink-3">Comparing…</p>}
          {diff.isError && <p className="text-red-700">{diff.error.message}</p>}
          {diff.data?.files.length === 0 && <p className="text-ink-3">No differences.</p>}
          {diff.data?.files.map((f) => (
            <details key={f.path}>
              <summary className="cursor-pointer font-mono">
                {f.change === "added" ? "✕ removed later: " : f.change === "removed" ? "＋ added later: " : "✎ "}{f.path}
              </summary>
              {f.diff && <div className="mt-1"><DiffView diff={f.diff} /></div>}
            </details>
          ))}
          {!!diff.data?.more && <p className="text-ink-3">…and {diff.data.more} more files</p>}
        </div>
      )}
      {restore.isError && <p className="text-xs text-red-700">{restore.error.message}</p>}
    </section>
  );
}
