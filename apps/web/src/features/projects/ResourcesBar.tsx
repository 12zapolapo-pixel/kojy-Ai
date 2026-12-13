/**
 * Step 35: the bot's memory and CPU over the last 10 minutes, against its
 * memory limit ("using 480 MB of 512 MB"), and how big its folder is.
 */
import { trpc } from "../../lib/trpc";

function Spark({ values, max, color, label }: { values: number[]; max: number; color: string; label: string }) {
  const w = 120, h = 28;
  const pts = values.map((v, i) => `${values.length < 2 ? w : (i / (values.length - 1)) * w},${h - Math.min(1, v / Math.max(max, 1)) * (h - 2) - 1}`).join(" ");
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} role="img" aria-label={label} className="shrink-0">
      <rect x="0" y="0" width={w} height={h} rx="4" className="fill-ink/[0.03]" />
      {values.length > 0 && <polyline points={pts} fill="none" stroke={color} strokeWidth="1.5" strokeLinejoin="round" />}
    </svg>
  );
}

export function ResourcesBar({ projectId, running }: { projectId: string; running: boolean }) {
  const q = trpc.projects.resources.useQuery({ id: projectId }, { refetchInterval: running ? 5000 : 60_000, retry: false });
  const d = q.data;
  if (!d) return null;
  const last = d.samples.at(-1);
  const mb = d.samples.map((s) => s.mb);
  const cpu = d.samples.map((s) => s.cpu);
  const share = last ? last.mb / d.limitMb : 0;
  const tone = share >= 0.9 ? "text-red-700" : share >= 0.75 ? "text-amber-700" : "text-ink-2";
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ink-3">
      <span className="flex items-center gap-2">
        <Spark values={mb} max={d.limitMb} color={share >= 0.9 ? "#B42318" : "#3B5BFD"} label={`Memory over the last 10 minutes, out of ${d.limitMb} MB`} />
        <span className={tone}>{d.running && last ? `using ${last.mb} MB of ${d.limitMb} MB` : `memory limit ${d.limitMb} MB`}</span>
      </span>
      <span className="flex items-center gap-2">
        <Spark values={cpu} max={Math.max(100, ...cpu)} color="#0E9384" label="CPU over the last 10 minutes" />
        <span>{d.running && last ? `CPU ${last.cpu}%` : "CPU"}</span>
      </span>
      <span className={d.diskMb >= d.diskWarnMb ? "text-amber-700" : ""}>
        folder {d.diskMb} MB{d.diskMb >= d.diskWarnMb ? ` — large: clean up old data or logs (over ${d.diskWarnMb} MB)` : ""}
      </span>
    </div>
  );
}
