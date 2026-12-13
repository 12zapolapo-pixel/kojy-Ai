/**
 * Step 27: Watch this branch. Every few minutes, bots that watch their GitHub
 * branch pull new commits — and keep them only if the report card doesn't get
 * worse; otherwise the code goes back and that commit is skipped until the
 * branch moves again.
 * OWNERSHIP: apps/runner/src
 */
import type { Redis } from "ioredis";
import { GIT_WATCH_KEY, type GitWatch } from "@kojyai/shared/projects";
import { createLogger } from "./logger.js";
import type { GitService } from "./git.js";

const log = createLogger("git-watch");
export const WATCH_EVERY_MS = Number(process.env.KOJY_GIT_WATCH_MS) || 5 * 60_000;

export interface WatchDeps {
  redis: Pick<Redis, "hgetall" | "hget" | "hset">;
  git: Pick<GitService, "watchStep" | "resetTo">;
  check: (uuid: string, branch: string, message: string) => Promise<{ ok: boolean; reds: number; before: number }>;
}

/** One bot: pull if GitHub moved, check, keep or go back. Returns what happened (also saved for the Git tab). */
export async function watchOnce(deps: WatchDeps, uuid: string, w: GitWatch): Promise<GitWatch> {
  const now = Date.now();
  let next: GitWatch;
  try {
    const step = await deps.git.watchStep(uuid, w.branch ?? undefined, w.skip ?? null);
    if (!step.after || step.after === step.before) {
      next = { ...w, checkedAt: now, last: w.last ?? "Watching: no new commits yet." };
    } else {
      const verdict = await deps.check(uuid, w.branch ?? "branch", step.message);
      if (verdict.ok) {
        next = { ...w, checkedAt: now, skip: null, last: `Took ${step.after.slice(0, 7)}: report card ${verdict.reds ? `${verdict.reds} to fix` : "green"}.` };
      } else {
        if (step.before) await deps.git.resetTo(uuid, step.before);
        next = { ...w, checkedAt: now, skip: step.remote, last: `Skipped ${step.after.slice(0, 7)}: report card went from ${verdict.before} to ${verdict.reds} to fix.` };
      }
    }
  } catch (err) {
    next = { ...w, checkedAt: now, last: `Couldn't check: ${err instanceof Error ? err.message : String(err)}`.slice(0, 300) };
  }
  // Only if still watched (the owner may have turned it off meanwhile).
  if (await deps.redis.hget(GIT_WATCH_KEY, uuid)) await deps.redis.hset(GIT_WATCH_KEY, uuid, JSON.stringify(next));
  return next;
}

/** Only the active runner gets here (one runner per projects folder). */
export function startGitWatch(deps: WatchDeps): NodeJS.Timeout {
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      const all = await deps.redis.hgetall(GIT_WATCH_KEY);
      for (const [uuid, raw] of Object.entries(all)) {
        let w: GitWatch;
        try { w = JSON.parse(raw) as GitWatch; } catch { continue; }
        if (w.checkedAt && Date.now() - w.checkedAt < WATCH_EVERY_MS - 5_000) continue;
        await watchOnce(deps, uuid, w);
      }
    } catch (err) {
      log.warn({ err }, "Branch watch failed");
    } finally { busy = false; }
  };
  return setInterval(() => void tick(), Math.min(WATCH_EVERY_MS, 60_000)).unref();
}
