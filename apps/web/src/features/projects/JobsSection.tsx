/**
 * Step 34: a bot's scheduled jobs ("run report.py every day at 09:00"), in
 * the owner's time zone, with the last run's result, Run now and a switch.
 */
import { useState } from "react";
import { trpc } from "../../lib/trpc";

const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** The schedule in words, for the common shapes; the cron text otherwise. */
function inWords(cron: string): string {
  const [mi, h, d, mo, wd] = cron.split(" ");
  const at = /^\d+$/.test(h ?? "") && /^\d+$/.test(mi ?? "") ? `${h!.padStart(2, "0")}:${mi!.padStart(2, "0")}` : null;
  if (d === "*" && mo === "*") {
    if (h === "*" && /^\d+$/.test(mi ?? "")) return `every hour at :${mi!.padStart(2, "0")}`;
    if (/^\*\/\d+$/.test(mi ?? "") && h === "*") return `every ${mi!.slice(2)} minutes`;
    if (at && wd === "*") return `every day at ${at}`;
    if (at && wd === "1-5") return `weekdays at ${at}`;
    if (at && /^[0-7]$/.test(wd ?? "")) return `every ${WEEKDAYS[Number(wd) % 7]} at ${at}`;
  }
  return cron;
}

export function JobsSection({ projectId }: { projectId: string }) {
  const utils = trpc.useUtils();
  const jobs = trpc.projects.jobs.useQuery({ id: projectId }, { refetchInterval: 30_000 });
  const done = { onSuccess: () => void utils.projects.jobs.invalidate({ id: projectId }) };
  const add = trpc.projects.jobAdd.useMutation({ ...done, onSuccess: () => { setCommand(""); void utils.projects.jobs.invalidate({ id: projectId }); } });
  const set = trpc.projects.jobSet.useMutation(done);
  const del = trpc.projects.jobDelete.useMutation(done);
  const run = trpc.projects.jobRun.useMutation(done);
  const [command, setCommand] = useState("");
  const [kind, setKind] = useState<"daily" | "weekdays" | "weekly" | "hourly" | "custom">("daily");
  const [time, setTime] = useState("09:00");
  const [weekday, setWeekday] = useState("1");
  const [custom, setCustom] = useState("0 9 * * *");
  const [hh, mm] = time.split(":").map((x) => String(Number(x)));
  const schedule = kind === "hourly" ? `${mm} * * * *` : kind === "daily" ? `${mm} ${hh} * * *` : kind === "weekdays" ? `${mm} ${hh} * * 1-5` : kind === "weekly" ? `${mm} ${hh} * * ${weekday}` : custom;
  const field = "px-3 py-1.5 rounded-lg border border-line-strong bg-transparent text-sm";

  return (
    <section className="space-y-2">
      <h2 className="text-sm font-medium text-ink">Scheduled jobs</h2>
      <p className="text-xs text-ink-3">Commands that run on a schedule in the bot's folder, with its packages and secrets (e.g. <span className="font-mono">python report.py</span>). Their output goes to the console; you're told when one fails.</p>
      <ul className="space-y-2">
        {jobs.data?.map((j) => (
          <li key={j.id} className="border border-line rounded-lg p-2 text-sm space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-ink">{j.command}</span>
              <span className="text-ink-3">{inWords(j.schedule)} ({j.timezone})</span>
              <span className="flex-1" />
              <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={j.enabled} onChange={(e) => set.mutate({ id: projectId, jobId: j.id, enabled: e.target.checked })} /> on</label>
              <button type="button" onClick={() => run.mutate({ id: projectId, jobId: j.id })} className="px-2 py-1 rounded border border-line-strong text-xs">Run now</button>
              <button type="button" onClick={() => { if (window.confirm("Delete this job?")) del.mutate({ id: projectId, jobId: j.id }); }} className="px-2 py-1 rounded border border-line-strong text-xs text-red-700">Delete</button>
            </div>
            <p className="text-xs text-ink-3">
              {j.lastRunAt ? <>Last run {new Date(j.lastRunAt).toLocaleString()}: {j.lastExit === null ? "running…" : j.lastExit === 0 ? <span className="text-green-800">ok</span> : <span className="text-red-700">failed (exit {j.lastExit})</span>}</> : "Not run yet."}
              {j.nextRunAt && <> · next {new Date(j.nextRunAt).toLocaleString()}</>}
            </p>
            {j.lastExit !== null && j.lastExit !== 0 && j.lastOutput && <pre className="text-xs bg-ink/[0.03] rounded p-2 max-h-32 overflow-auto whitespace-pre-wrap">{j.lastOutput.split("\n").slice(-8).join("\n")}</pre>}
          </li>
        ))}
      </ul>
      <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); add.mutate({ id: projectId, command: command.trim(), schedule, timezone: TZ }); }}>
        <input value={command} onChange={(e) => setCommand(e.target.value)} placeholder="python report.py" aria-label="Command" className={`${field} font-mono flex-1 min-w-[180px]`} />
        <select value={kind} onChange={(e) => setKind(e.target.value as typeof kind)} aria-label="How often" className={field}>
          <option value="daily">Every day</option><option value="weekdays">Weekdays</option><option value="weekly">Every week</option>
          <option value="hourly">Every hour</option><option value="custom">Custom (cron)</option>
        </select>
        {kind === "weekly" && <select value={weekday} onChange={(e) => setWeekday(e.target.value)} aria-label="Day" className={field}>{WEEKDAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}</select>}
        {kind !== "custom" && <input type="time" value={time} onChange={(e) => setTime(e.target.value)} aria-label="At" className={field} />}
        {kind === "custom" && <input value={custom} onChange={(e) => setCustom(e.target.value)} aria-label="Cron schedule" className={`${field} font-mono w-36`} />}
        <button disabled={!command.trim() || add.isPending} className="px-3 py-1.5 rounded-lg bg-co text-white text-sm disabled:opacity-50">Add job</button>
      </form>
      <p className="text-xs text-ink-3">Times are in {TZ}.</p>
      {[add, set, del, run].map((m, i) => m.error && <p key={i} className="text-xs text-red-700">{m.error.message}</p>)}
    </section>
  );
}
