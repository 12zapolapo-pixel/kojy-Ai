/**
 * Step 34: runs bots' scheduled jobs. Every 20 seconds it looks for jobs
 * whose schedule matches the current minute in their time zone; each is
 * claimed in the database first (last_run_at set to this minute), so a
 * minute runs once even across restarts. Plus "Run now" from the website.
 * OWNERSHIP: apps/runner
 */
import type { Database } from "@kojyai/db";
import { botJobs } from "@kojyai/db/schema";
import { cronMatches, parseCron } from "@kojyai/shared/projects";
import { and, eq, isNull, lt, or } from "drizzle-orm";
import type { Supervisor } from "./supervisor.js";
import { createLogger } from "./logger.js";

const log = createLogger("jobs");

export async function jobsTick(db: Database, supervisor: Pick<Supervisor, "runJob">, now = new Date()): Promise<number> {
  const minute = new Date(Math.floor(now.getTime() / 60_000) * 60_000);
  const jobs = await db.select().from(botJobs).where(eq(botJobs.enabled, true));
  let started = 0;
  for (const job of jobs) {
    const cron = parseCron(job.schedule);
    if (typeof cron === "string" || !cronMatches(cron, minute, job.timezone)) continue;
    const claimed = await db.update(botJobs).set({ lastRunAt: minute, lastExit: null })
      .where(and(eq(botJobs.id, job.id), or(isNull(botJobs.lastRunAt), lt(botJobs.lastRunAt, minute)))).returning({ id: botJobs.id });
    if (!claimed.length) continue;
    started++;
    void supervisor.runJob(job).catch((err: unknown) => log.warn({ err, job: job.id }, "Job failed to run"));
  }
  return started;
}

export function startJobs(db: Database, supervisor: Pick<Supervisor, "runJob">): () => void {
  const timer = setInterval(() => { void jobsTick(db, supervisor).catch((err: unknown) => log.warn({ err }, "Couldn't check the jobs")); }, 20_000);
  timer.unref();
  return () => clearInterval(timer);
}

/** "Run now" from the website. */
export async function runJobNow(db: Database, supervisor: Pick<Supervisor, "runJob">, projectUuidOwner: number, jobId: number): Promise<{ ok: boolean; msg?: string }> {
  const [job] = await db.select().from(botJobs).where(and(eq(botJobs.id, jobId), eq(botJobs.projectId, projectUuidOwner))).limit(1);
  if (!job) return { ok: false, msg: "No such job." };
  await db.update(botJobs).set({ lastRunAt: new Date(), lastExit: null }).where(eq(botJobs.id, job.id));
  void supervisor.runJob(job);
  return { ok: true };
}
