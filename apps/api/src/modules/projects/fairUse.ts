/**
 * Step 41: fair-use limits, so one account can't take the whole server or the
 * whole AI budget. The server's owner and admins aren't limited. Each limit
 * can be changed (or switched off with 0) in the environment.
 * OWNERSHIP: apps/api/src/modules/projects
 *
 *   KOJY_DAILY_MESSAGES   messages to Kojy per person per day (UTC)   default 300
 *   KOJY_MESSAGES_PER_MIN messages to Kojy per person per minute       default 12
 *   KOJY_MAX_RUNNING_BOTS bots running at once per team                default 10
 */
import { TRPCError } from "@trpc/server";
import { getRedis } from "../../utils/redis.js";

const num = (name: string, fallback: number): number => {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v >= 0 ? v : fallback;
};

export const fairUseLimits = () => ({
  dailyMessages: num("KOJY_DAILY_MESSAGES", 300),
  perMinute:     num("KOJY_MESSAGES_PER_MIN", 12),
  runningBots:   num("KOJY_MAX_RUNNING_BOTS", 10),
});

const exempt = (role: string): boolean => role === "admin" || role === "superadmin";

/** Counts one message to Kojy; throws when today's or this minute's share is used up. */
export async function countKojyMessage(user: { id: number; role: string }): Promise<void> {
  if (exempt(user.role)) return;
  const redis = getRedis();
  if (!redis) return;
  const { dailyMessages, perMinute } = fairUseLimits();
  const day = new Date().toISOString().slice(0, 10);
  const minute = Math.floor(Date.now() / 60_000);
  const [d, m] = await Promise.all([
    dailyMessages ? redis.incr(`fair:msg:${user.id}:${day}`) : Promise.resolve(0),
    perMinute ? redis.incr(`fair:msgm:${user.id}:${minute}`) : Promise.resolve(0),
  ]).catch(() => [0, 0]);
  if (d === 1) void redis.expire(`fair:msg:${user.id}:${day}`, 2 * 86_400).catch(() => undefined);
  if (m === 1) void redis.expire(`fair:msgm:${user.id}:${minute}`, 120).catch(() => undefined);
  if (perMinute && m > perMinute) {
    throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: "That's a lot of messages in a minute. Give Kojy a moment, then send it again." });
  }
  if (dailyMessages && d > dailyMessages) {
    throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: `You've sent Kojy ${dailyMessages} messages today, the daily fair-use limit. It starts again at 00:00 UTC. Your bots keep running.` });
  }
}

/** Throws when the team already has as many bots running as it may. */
export function checkRunningBots(user: { role: string }, runningNow: number): void {
  if (exempt(user.role)) return;
  const { runningBots } = fairUseLimits();
  if (runningBots && runningNow >= runningBots) {
    throw new TRPCError({ code: "FORBIDDEN", message: `Your team has ${runningNow} bots running, the most this server allows at once (${runningBots}). Stop one to start this one.` });
  }
}
