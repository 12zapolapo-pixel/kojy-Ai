/**
 * What the coder AI used today: one row per model (and key), in the order the
 * runner tries them. The runner writes the counts and each model's state to
 * Redis (apps/runner/src/agent/groq.ts); this only reads and shapes them for
 * the chat's "AI models" circle. No API keys are stored or returned.
 * OWNERSHIP: apps/api/src/modules/projects
 */

export type AiModelState = "ready" | "rate_limited" | "out_of_quota" | "refused" | "unavailable" | "error";

export interface AiModelUsage {
  id: string;
  order: number;
  provider: string;
  model: string;
  /** Which key of that provider (1, 2, 3…); for display only. */
  keyNo: number;
  requests: number;
  tokensIn: number;
  tokensOut: number;
  failures: number;
  /** Times it hit a rate limit or ran out of quota today. */
  limitHits: number;
  lastUsedAt: number | null;
  state: AiModelState;
  /** When not ready: seconds until it is tried again. */
  restSeconds: number;
  reason: string;
}

export type AiJob = "think" | "work" | "quick";
export const AI_JOBS: AiJob[] = ["think", "work", "quick"];

export interface AiUsageResult {
  /** UTC day the counts are for; they start again at 00:00 UTC. */
  date: string;
  models: AiModelUsage[];
  /** Step 19: the order each job tries the models in (model ids), and whether it was set on the AI page. */
  jobs: { job: AiJob; order: string[]; custom: boolean }[];
}

/** The one Redis command this needs. */
export interface HashReader { hgetall(key: string): Promise<Record<string, string>> }

const KINDS = new Set(["rate_limited", "out_of_quota", "refused", "unavailable", "error"]);
const num = (v: string | undefined) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

export async function readAiUsage(redis: HashReader | null, now = Date.now()): Promise<AiUsageResult> {
  const date = new Date(now).toISOString().slice(0, 10);
  if (!redis) return { date, models: [], jobs: [] };
  const [lanes, day, orders, saved] = await Promise.all([redis.hgetall("ai_lanes"), redis.hgetall(`ai_usage:${date}`), redis.hgetall("ai_job_orders"), redis.hgetall("ai_jobs")]);

  const models: AiModelUsage[] = [];
  for (const [id, raw] of Object.entries(lanes)) {
    let s: { order?: number; provider?: string; model?: string; keyNo?: number; coolUntil?: number; kind?: string | null; reason?: string };
    try { s = JSON.parse(raw); } catch { continue; }
    const resting = (s.coolUntil ?? 0) > now && !!s.kind && KINDS.has(s.kind);
    models.push({
      id,
      order: s.order ?? 0,
      provider: s.provider ?? id.split(":")[0] ?? "",
      model: s.model ?? "",
      keyNo: s.keyNo ?? 1,
      requests: num(day[`${id}|req`]),
      tokensIn: num(day[`${id}|in`]),
      tokensOut: num(day[`${id}|out`]),
      failures: num(day[`${id}|fail`]),
      limitHits: num(day[`${id}|limit`]),
      lastUsedAt: day[`${id}|last`] ? num(day[`${id}|last`]) : null,
      state: resting ? (s.kind as AiModelState) : "ready",
      restSeconds: resting ? Math.ceil(((s.coolUntil ?? 0) - now) / 1000) : 0,
      reason: resting ? (s.reason ?? "") : "",
    });
  }
  models.sort((a, b) => a.order - b.order);
  const known = new Set(models.map((m) => m.id));
  const jobs = AI_JOBS.map((job) => {
    const order = (orders[job] ?? "").split(",").filter((id) => known.has(id));
    // The runner hasn't published this job yet: the main order.
    return { job, order: order.length ? order : models.map((m) => m.id), custom: !!saved[job] };
  });
  return { date, models, jobs };
}
