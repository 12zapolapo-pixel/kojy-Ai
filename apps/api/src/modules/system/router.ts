/**
 * System Router — live server status for the Infrastructure page.
 * OWNERSHIP: apps/api/src/modules/system
 *
 * Everything here is measured, not estimated: database and Redis are pinged,
 * the worker and runner report heartbeats to Redis every 15s (a missing
 * heartbeat = that service is down), and the worker records the result of the
 * last backup and restore drill. Admins only (not audit-logged: the page polls).
 */

import { TRPCError } from "@trpc/server";
import { randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import { eq, sql, count } from "drizzle-orm";
import { z } from "zod";
import { router, protectedProc, superadminProc } from "../../trpc.js";
import { readAppKey, writeAppKey } from "@kojyai/db";
import { FULL_BACKUP_DOWNLOADED, findFullBackup, fullBackupProblem, fullBackupTokenKey } from "./fullBackup.js";
import { EMAIL_SETTINGS_KEY, NO_DOMAIN_FROM, applyStoredEmail, emailFrom, emailReady, emailSource, sendEmail, storeEmail } from "@kojyai/shared/email";
import { schema } from "../../db/client.js";
import { getRedis } from "../../utils/redis.js";
import { queueCounts } from "../../jobs/queues.js";
import { PACKAGE_SITE_RECHECK_KEY } from "@kojyai/shared/projects";

const keySet = (v: string | undefined) => !!v && !!v.trim() && !/placeholder|^your[_-]/i.test(v);

const adminOnly = protectedProc.use(({ ctx, next }) => {
  if (ctx.user.role !== "admin" && ctx.user.role !== "superadmin") throw new TRPCError({ code: "FORBIDDEN", message: "Administrator access required." });
  return next({ ctx });
});

async function timed<T>(fn: () => Promise<T>): Promise<{ ok: boolean; ms: number; value?: T; error?: string }> {
  const t = performance.now();
  try {
    const value = await fn();
    return { ok: true, ms: Math.round(performance.now() - t), value };
  } catch (err) {
    return { ok: false, ms: Math.round(performance.now() - t), error: (err as Error).message.slice(0, 200) };
  }
}

export interface Heartbeat { ts: number; [k: string]: unknown }

export const systemRouter = router({
  /**
   * Security plan S1: what everyone may see about the server, a bare up/down.
   * The details (hosts, disk, queues, runner ids, folders) stay admin-only.
   */
  health: protectedProc.query(async ({ ctx }) => {
    const redis = getRedis();
    const [db, beat] = await Promise.all([
      ctx.db.execute(sql`select 1`).then(() => true, () => false),
      redis ? redis.get("runner:heartbeat").then((v) => !!v, () => false) : Promise.resolve(false),
    ]);
    return { ok: db && !!redis && beat, website: true, bots: beat, checkedAt: Date.now() };
  }),

  status: adminOnly.query(async ({ ctx }) => {
    const redis = getRedis();
    const [dbCheck, redisCheck, beats, queues, jsBots, pyBots] = await Promise.all([
      timed(async () => {
        const r = await ctx.db.execute(sql`select pg_database_size(current_database()) as size`);
        return Math.round(Number((r.rows[0] as { size: string }).size) / 1048576);
      }),
      timed(async () => {
        if (!redis) throw new Error("not connected");
        const info = await redis.info("memory");
        return Math.round(Number(/used_memory:(\d+)/.exec(info)?.[1] ?? 0) / 1048576);
      }),
      redis ? redis.mget("worker:heartbeat", "runner:heartbeat", "backup:last", "backup:bots:last").catch(() => [null, null, null, null]) : Promise.resolve([null, null, null, null]),
      redis ? queueCounts().catch(() => []) : Promise.resolve([]),
      ctx.db.select({ status: schema.bots.status, n: count() }).from(schema.bots).groupBy(schema.bots.status),
      ctx.db.select({ status: schema.botProjects.status, n: count() }).from(schema.botProjects).groupBy(schema.botProjects.status),
    ]);
    // Runners waiting to take over if the active one stops (step 9: one runner at a time).
    const standbyKeys = redis ? await redis.keys("runner:standby:*").catch(() => [] as string[]) : [];
    const standby = standbyKeys.length && redis ? ((await redis.mget(...standbyKeys).catch(() => [])) as (string | null)[])
      .map((v) => { try { return v ? JSON.parse(v) as { id: string; host: string; pid: number; startedAt: number } : null; } catch { return null; } })
      .filter((v): v is { id: string; host: string; pid: number; startedAt: number } => !!v) : [];
    const parse = (v: string | null | undefined) => { try { return v ? JSON.parse(v) as Heartbeat : null; } catch { return null; } };
    const [worker, runner, backup, botBackup] = (beats as (string | null)[]).map(parse);
    const fresh = (h: Heartbeat | null | undefined) => !!h && Date.now() - h.ts < 45_000;
    const tally = (rows: { status: string; n: number }[]) => Object.fromEntries(rows.map((r) => [r.status, Number(r.n)]));

    return {
      checkedAt: Date.now(),
      api: { ok: true, uptimeS: Math.round(process.uptime()), rssMb: Math.round(process.memoryUsage().rss / 1048576), node: process.version },
      database: { ok: dbCheck.ok, latencyMs: dbCheck.ms, sizeMb: dbCheck.value ?? null, error: dbCheck.error ?? null },
      redis: { ok: redisCheck.ok, latencyMs: redisCheck.ms, usedMb: redisCheck.value ?? null, error: redisCheck.error ?? null },
      worker: { ok: fresh(worker), heartbeat: worker },
      runner: { ok: fresh(runner), heartbeat: runner, standby },
      backup,
      // Each bot's folder (code + data/ + bot.db), saved by the same nightly job (step 10).
      botBackup,
      queues,
      bots: { js: tally(jsBots), python: tally(pyBots) },
      ai: { groq: !!process.env.GROQ_API_KEY && !process.env.GROQ_API_KEY.includes("placeholder"), alertsWebhook: !!process.env.ALERT_WEBHOOK_URL },
      // Kojy's web_search tries these in order (apps/runner/src/agent/webSearch.ts).
      search: [
        ...(keySet(process.env.BRAVE_SEARCH_API_KEY) ? ["Brave Search"] : []),
        ...(keySet(process.env.TAVILY_API_KEY) ? ["Tavily"] : []),
        ...(keySet(process.env.SERPER_API_KEY) ? ["Serper"] : []),
        "the DuckDuckGo page",
      ],
    };
  }),

  /** Asks the runner to check right away whether bots can reach the package site (PyPI). */
  recheckPackageSite: adminOnly.mutation(async () => {
    const redis = getRedis();
    if (!redis) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Redis isn't connected, so the runner can't be asked." });
    await redis.set(PACKAGE_SITE_RECHECK_KEY, "1", "EX", 120);
    return { at: Date.now() };
  }),

  /** Whether this server can send email, and from which address. Never the key. */
  email: adminOnly.query(({ ctx }) => ({ source: emailSource(), from: emailFrom(), ownDomain: emailFrom() !== NO_DOMAIN_FROM, you: ctx.user.email })),

  /** Tries a Resend key by emailing the owner; it's kept (encrypted) only when that worked. */
  saveEmail: superadminProc
    .input(z.object({
      key: z.string().trim().regex(/^re_[A-Za-z0-9_-]{8,200}$/, "That isn't a Resend key (they start with re_)."),
      from: z.string().trim().max(200).regex(/^(?:[^<>\r\n"]{1,80} )?<?[^\s<>@"]+@[^\s<>@"]+\.[^\s<>@"]+>?$/, "Write it as name@yourdomain.com or KojyAI <name@yourdomain.com>.").nullable().optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      if (emailSource() === "env") throw new TRPCError({ code: "PRECONDITION_FAILED", message: "This server's email key is set in its .env file, so it can only be changed there." });
      const from = input.from || null;
      const tried = await sendEmail({
        to: ctx.user.email, subject: "KojyAI can send email now", text: "This is the test email. Password resets and bot alerts can reach you here from now on.",
        html: "<p>This is the test email. Password resets and bot alerts can reach you here from now on.</p>",
      }, { key: input.key, from: from ?? NO_DOMAIN_FROM });
      if (!tried.ok) {
        const hint = /own email address/i.test(tried.error) ? ` Without your own domain, Resend only sends to the address you signed up to Resend with. Your KojyAI address is ${ctx.user.email}.` : "";
        throw new TRPCError({ code: "BAD_REQUEST", message: `The test email wasn't sent. ${tried.error}${hint}` });
      }
      const value = storeEmail(input.key, from);
      await writeAppKey(ctx.db, EMAIL_SETTINGS_KEY, value);
      applyStoredEmail(value);
      return { sentTo: ctx.user.email };
    }),

  removeEmail: superadminProc.mutation(async ({ ctx }) => {
    await writeAppKey(ctx.db, EMAIL_SETTINGS_KEY, null);
    applyStoredEmail(null);
    return { ok: true };
  }),

  /** The server owner's own copy of everything: what's in it, and when they last took one. */
  fullBackup: superadminProc.query(async ({ ctx }) => {
    const bots = await ctx.db.select({ uuid: schema.botProjects.uuid }).from(schema.botProjects);
    const found = findFullBackup(new Set(bots.map((b) => b.uuid)));
    return {
      problem: fullBackupProblem(found), at: found.dump?.at ?? null, bots: found.bots.length, bytes: found.bytes,
      downloadedAt: Number(await readAppKey(ctx.db, FULL_BACKUP_DOWNLOADED)) || null,
    };
  }),

  /** A link to it, for the owner's password. It works once, within two minutes. */
  fullBackupLink: superadminProc.input(z.object({ password: z.string().min(1).max(200) })).mutation(async ({ ctx, input }) => {
    const redis = getRedis();
    if (!redis) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "The server isn't ready yet. Try again in a moment." });
    const tries = `full-backup-tries:${ctx.user.id}`;
    const n = await redis.incr(tries);
    if (n === 1) await redis.expire(tries, 900);
    if (n > 5) throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: "Too many tries. Wait 15 minutes." });
    const [me] = await ctx.db.select({ hash: schema.users.passwordHash }).from(schema.users).where(eq(schema.users.id, ctx.user.id)).limit(1);
    if (!me?.hash || !(await bcrypt.compare(input.password, me.hash))) throw new TRPCError({ code: "BAD_REQUEST", message: "That password isn't right." });
    await redis.del(tries);
    const problem = fullBackupProblem(findFullBackup());
    if (problem) throw new TRPCError({ code: "PRECONDITION_FAILED", message: problem });
    const token = randomBytes(32).toString("hex");
    await redis.set(fullBackupTokenKey(token), String(ctx.user.id), "EX", 120);
    return { path: `/full-backup/${token}` };
  }),

  /** What the website should show: billing/email are optional and off by default. */
  features: protectedProc.query(() => ({
    billing: process.env.BILLING_DISABLED !== "true" && !!process.env.STRIPE_SECRET_KEY,
    email: emailReady(),
    signupsOpen: process.env.SIGNUPS === "open",
  })),
});

