/**
 * Step 35: limits for each bot. Every few seconds: each running bot's memory
 * (RSS of the bot and its child processes) and CPU, kept for 10 minutes for
 * the bot page's graph. Bots run at a lower CPU priority (nice 10), so they
 * share the CPU fairly and can't starve the server. Past 90% of its memory
 * limit the bot's console says so; over the limit three samples in a row, it
 * is stopped, and that run counts as "out of memory" (a problem Kojy explains).
 * OWNERSHIP: apps/runner
 */
import { getPriority, setPriority } from "node:os";
import { readdirSync, readFileSync, statSync, type Dirent } from "node:fs";
import { processTree, rssOf } from "./agent/perfTools.js";

export interface Sample { at: number; mb: number; cpu: number }
export interface Watched { uuid: string; pid: number; limitMb: number; dir?: string }

/** Security plan S0: a bot's folder may not grow past this (it's stopped). 0 = no limit. */
export const DISK_MAX_MB = Number(process.env.RUNNER_BOT_MAX_DISK_MB ?? 4096);
/** S4: a bot using this much CPU on average for 10 minutes is reported to the admins (a miner's signature). */
export const HOT_CPU = Number(process.env.RUNNER_HOT_CPU_PERCENT ?? 90);
const DISK_EVERY = 60; // ticks: every 5 minutes

const KEEP = 120;          // 10 minutes of samples, 5 s apart
const OVER_SAMPLES = 3;    // over the limit this many samples in a row: stopped
const BOT_NICE = 10;
const TICKS_PER_S = 100;

function cpuTicks(pids: number[]): number {
  let t = 0;
  for (const pid of pids) {
    try { const f = readFileSync(`/proc/${pid}/stat`, "utf8"); const x = f.slice(f.lastIndexOf(")") + 2).split(" "); t += Number(x[11]) + Number(x[12]); } catch { /* gone */ }
  }
  return t;
}

export class ResourceWatch {
  private samples = new Map<string, Sample[]>();
  private last = new Map<string, { ticks: number; at: number }>();
  private over = new Map<string, number>();
  private warned = new Set<string>();

  constructor(private deps: {
    running: () => Watched[];
    warn: (uuid: string, mb: number, limitMb: number) => void;
    stop: (uuid: string, mb: number, limitMb: number) => void;
    diskFull?: (uuid: string, mb: number, limitMb: number) => void;
    hotCpu?: (uuid: string, avgCpu: number) => void;
  }) {}
  private ticks = 0;
  private hot = new Set<string>();

  start(everyMs = 5000): () => void {
    const timer = setInterval(() => { try { this.tick(); } catch { /* /proc gone mid-read */ } }, everyMs);
    timer.unref();
    return () => clearInterval(timer);
  }

  tick(now = Date.now()): void {
    const seen = new Set<string>();
    const diskTurn = this.ticks++ % DISK_EVERY === DISK_EVERY - 1;
    for (const w of this.deps.running()) {
      seen.add(w.uuid);
      const pids = processTree(w.pid);
      for (const pid of pids) {
        try { if (getPriority(pid) < BOT_NICE) setPriority(pid, BOT_NICE); } catch { /* gone, or not ours */ }
      }
      const mb = Math.round(rssOf(pids) / 1048576);
      const ticks = cpuTicks(pids);
      const prev = this.last.get(w.uuid);
      const cpu = prev && now > prev.at ? Math.max(0, Math.round(((ticks - prev.ticks) / TICKS_PER_S) / ((now - prev.at) / 1000) * 100)) : 0;
      this.last.set(w.uuid, { ticks, at: now });
      const list = this.samples.get(w.uuid) ?? [];
      list.push({ at: now, mb, cpu });
      if (list.length > KEEP) list.splice(0, list.length - KEEP);
      this.samples.set(w.uuid, list);

      if (mb >= w.limitMb * 0.9 && !this.warned.has(w.uuid)) { this.warned.add(w.uuid); this.deps.warn(w.uuid, mb, w.limitMb); }
      const over = mb > w.limitMb ? (this.over.get(w.uuid) ?? 0) + 1 : 0;
      this.over.set(w.uuid, over);
      if (over >= OVER_SAMPLES) { this.over.set(w.uuid, 0); this.deps.stop(w.uuid, mb, w.limitMb); }
      if (list.length >= KEEP && !this.hot.has(w.uuid)) {
        const avg = list.reduce((n, x) => n + x.cpu, 0) / list.length;
        if (avg >= HOT_CPU) { this.hot.add(w.uuid); this.deps.hotCpu?.(w.uuid, Math.round(avg)); }
      }
      if (diskTurn && w.dir && DISK_MAX_MB > 0) {
        const used = folderMb(w.dir);
        if (used > DISK_MAX_MB) this.deps.diskFull?.(w.uuid, used, DISK_MAX_MB);
      }
    }
    for (const uuid of this.last.keys()) if (!seen.has(uuid)) { this.last.delete(uuid); this.over.delete(uuid); this.warned.delete(uuid); this.hot.delete(uuid); }
  }

  /** The last 10 minutes (kept after the bot stops, until it starts again). */
  history(uuid: string): Sample[] {
    return [...(this.samples.get(uuid) ?? [])];
  }

  /** A new run: a fresh graph and warning. */
  reset(uuid: string): void {
    this.samples.delete(uuid); this.last.delete(uuid); this.over.delete(uuid); this.warned.delete(uuid);
  }
}

/** A folder's size in MB (node_modules and the bot's data included: all of it is on the disk). */
export function folderMb(dir: string): number {
  let bytes = 0;
  const walk = (d: string, depth: number) => {
    if (depth > 12) return;
    let names: Dirent[];
    try { names = readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const n of names) {
      const p = `${d}/${n.name}`;
      if (n.isDirectory()) walk(p, depth + 1);
      else if (n.isFile()) { try { bytes += statSync(p).size; } catch { /* gone */ } }
    }
  };
  walk(dir, 0);
  return Math.round(bytes / 1048576);
}

/** Past this, the bot page warns about the folder's size. */
export const DISK_WARN_MB = Number(process.env.KOJY_DISK_WARN_MB ?? 1024);
