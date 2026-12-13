/**
 * Admin Router — Superadmin only
 * OWNERSHIP: apps/api/src/modules/admin
 */
import { z }            from "zod";
import { eq, desc, sql, count } from "drizzle-orm";
import { TRPCError }    from "@trpc/server";
import { router, superadminProc } from "../../trpc.js";
import { schema }       from "../../db/client.js"; // FIX-2: schema re-exported from client.ts
import { getGatewayStats } from "../../websocket/gateway.js";
import { emitAuditLog } from "../../events/audit.js";
import { getRedisPublisher } from "../../utils/redis.js";
import { signBotControlMessage } from "@kojyai/shared/crypto";
import { notifyUser } from "@kojyai/db";

/** Security S4: stops bots now (the runner gets a signed stop) and keeps them stopped. */
async function stopProjects(db: any, where: ReturnType<typeof sql>): Promise<number> {
  const rows = await db.update(schema.botProjects).set({ desiredState: "stopped" }).where(where).returning({ uuid: schema.botProjects.uuid }) as { uuid: string }[];
  const redis = getRedisPublisher();
  for (const r of rows) await redis?.publish(`project_control:${r.uuid}`, signBotControlMessage(r.uuid, "stop")).catch(() => undefined);
  return rows.length;
}

export const adminRouter = router({

  platformStats: superadminProc
    .query(async ({ ctx }) => {
      const [[userCount], [orgCount], [botCount], [simCount], [projectCount], running] = await Promise.all([
        ctx.db.select({ total: count() }).from(schema.users),
        ctx.db.select({ total: count() }).from(schema.organizations),
        ctx.db.select({ total: count() }).from(schema.bots),
        ctx.db.select({ total: count() }).from(schema.simulations),
        // Python bots (Bot Studio) live in bot_projects: "bots: 0" used to
        // hide every one of them.
        ctx.db.select({ total: count() }).from(schema.botProjects),
        ctx.db.select({ status: schema.botProjects.status, total: count() }).from(schema.botProjects).groupBy(schema.botProjects.status),
      ]);
      const pythonBotsRunning = running.filter((r: { status: string }) => r.status === "running").reduce((a: number, r: { total: number }) => a + Number(r.total), 0);

      const wsStats = getGatewayStats();

      return {
        users:       Number(userCount?.total ?? 0),
        orgs:        Number(orgCount?.total  ?? 0),
        bots:        Number(botCount?.total  ?? 0) + Number(projectCount?.total ?? 0),
        pythonBots:  Number(projectCount?.total ?? 0),
        pythonBotsRunning,
        simulations: Number(simCount?.total  ?? 0),
        wsClients:   wsStats.totalClients,
        wsAuthed:    wsStats.authenticatedClients,
        wsUniqueUsers: wsStats.uniqueUsers,
      };
    }),

  listUsers: superadminProc
    .input(z.object({ limit: z.number().min(1).max(100).default(50), cursor: z.number().optional(), search: z.string().optional() }))
    .query(async ({ input, ctx }) => {
      const users = await ctx.db
        .select({ id: schema.users.id, uuid: schema.users.uuid, email: schema.users.email, username: schema.users.username, role: schema.users.role, tier: schema.users.tier, status: schema.users.status, createdAt: schema.users.createdAt })
        .from(schema.users)
        .orderBy(desc(schema.users.createdAt))
        .limit(input.limit + 1)
        .offset(input.cursor ?? 0);

      return { users: users.slice(0, input.limit), hasMore: users.length > input.limit };
    }),

  updateUserTier: superadminProc
    .input(z.object({ userId: z.number().int().positive(), tier: z.enum(["free","starter","pro","elite","enterprise","dev"]), confirmed: z.boolean().optional() }))
    .mutation(async ({ input, ctx }) => {
      const [target] = await ctx.db
        .select({ id: schema.users.id, role: schema.users.role, tier: schema.users.tier, email: schema.users.email })
        .from(schema.users).where(eq(schema.users.id, input.userId)).limit(1);
      if (!target) throw new TRPCError({ code: "NOT_FOUND" });

      // SECURITY FIX (H-15): acting on another superadmin's account requires
      // an additional, distinctly-logged confirmation step — see this
      // finding's own rationale: a single compromised superadmin credential
      // should not be able to silently affect other superadmin accounts.
      const targetsAnotherSuperadmin = target.role === "superadmin" && target.id !== ctx.user.id;
      if (targetsAnotherSuperadmin && !input.confirmed) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Changing another superadmin's tier requires explicit confirmation. Retry with confirmed: true.",
        });
      }

      await ctx.db.update(schema.users).set({ tier: input.tier }).where(eq(schema.users.id, input.userId));

      // SECURITY FIX (H-15): this procedure previously called no audit
      // logging function at all — one of the most consequential single
      // actions on the platform had zero forensic trail.
      await emitAuditLog(ctx.db, {
        orgId:        null,
        actorId:      ctx.user.id,
        actorType:    "user",
        action:       targetsAnotherSuperadmin ? "admin.update_user_tier.superadmin_target_confirmed" : "admin.update_user_tier",
        resourceType: "user",
        resourceId:   String(target.id),
        beforeState:  { tier: target.tier },
        afterState:   { tier: input.tier, targetEmail: target.email },
        ip:           ctx.ip ?? null,
        userAgent:    ctx.req.headers.get("user-agent") ?? null,
      });

      return { success: true };
    }),

  updateUserStatus: superadminProc
    .input(z.object({ userId: z.number().int().positive(), status: z.enum(["active","suspended","deleted"]), confirmed: z.boolean().optional() }))
    .mutation(async ({ input, ctx }) => {
      const [target] = await ctx.db
        .select({ id: schema.users.id, role: schema.users.role, status: schema.users.status, email: schema.users.email })
        .from(schema.users).where(eq(schema.users.id, input.userId)).limit(1);
      if (!target) throw new TRPCError({ code: "NOT_FOUND" });

      const isDeactivating = input.status === "suspended" || input.status === "deleted";

      // SECURITY FIX (H-15): structurally refuse to let the platform reach
      // a state with zero active superadmin accounts — a compromised or
      // malicious superadmin credential should not be able to lock out
      // every legitimate operator, including itself, in one call sequence.
      if (isDeactivating && target.role === "superadmin" && target.status === "active") {
        const [superadminCount] = await ctx.db
          .select({ activeSuperadmins: sql<number>`COUNT(*)`.mapWith(Number) })
          .from(schema.users)
          .where(sql`${schema.users.role} = 'superadmin' AND ${schema.users.status} = 'active'`);

        // COUNT(*) always returns a row, but fail closed (treat as "last
        // superadmin") rather than assume it if the driver ever returns none.
        if (Number(superadminCount?.activeSuperadmins ?? 0) <= 1) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Cannot suspend or delete the last active superadmin account — the platform would be left with zero active superadmins.",
          });
        }
      }

      // SECURITY FIX (H-15): same confirmation requirement as updateUserTier
      // above, for acting on another superadmin's status specifically.
      const targetsAnotherSuperadmin = target.role === "superadmin" && target.id !== ctx.user.id;
      if (targetsAnotherSuperadmin && !input.confirmed) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Changing another superadmin's status requires explicit confirmation. Retry with confirmed: true.",
        });
      }

      await ctx.db.update(schema.users).set({ status: input.status }).where(eq(schema.users.id, input.userId));
      // Security S4: a suspended or deleted account's bots stop too (they kept running before).
      if (isDeactivating) {
        await stopProjects(ctx.db, sql`${schema.botProjects.orgId} in (select id from organizations where owner_id = ${target.id})`);
        await ctx.db.delete(schema.sessions).where(eq(schema.sessions.userId, target.id));
      }

      await emitAuditLog(ctx.db, {
        orgId:        null,
        actorId:      ctx.user.id,
        actorType:    "user",
        action:       targetsAnotherSuperadmin ? "admin.update_user_status.superadmin_target_confirmed" : "admin.update_user_status",
        resourceType: "user",
        resourceId:   String(target.id),
        beforeState:  { status: target.status },
        afterState:   { status: input.status, targetEmail: target.email },
        ip:           ctx.ip ?? null,
        userAgent:    ctx.req.headers.get("user-agent") ?? null,
      });

      return { success: true };
    }),

  /**
   * Security S4: take one bot down (miner, spam, abuse). It stops now and can't
   * start again (the runner refuses) until restoreBot. The owner is told why.
   */
  takeDownBot: superadminProc
    .input(z.object({ id: z.string().uuid(), reason: z.string().trim().min(3).max(300) }))
    .mutation(async ({ input, ctx }) => {
      const [p] = await ctx.db.select({ id: schema.botProjects.id, name: schema.botProjects.name, ownerId: schema.botProjects.ownerId, orgId: schema.botProjects.orgId })
        .from(schema.botProjects).where(eq(schema.botProjects.uuid, input.id)).limit(1);
      if (!p) throw new TRPCError({ code: "NOT_FOUND", message: "No bot with that id." });
      await ctx.db.update(schema.botProjects).set({ takenDownAt: new Date(), takenDownReason: input.reason, statusMessage: `Taken down: ${input.reason}` }).where(eq(schema.botProjects.id, p.id));
      await stopProjects(ctx.db, sql`${schema.botProjects.id} = ${p.id}`);
      await notifyUser(ctx.db, p.ownerId, "system", `"${p.name}" was taken down`, `An administrator stopped this bot: ${input.reason}. Contact support if you think this is a mistake.`);
      await emitAuditLog(ctx.db, { orgId: p.orgId, actorId: ctx.user.id, actorType: "user", action: "admin.take_down_bot", resourceType: "project", resourceId: input.id, afterState: { reason: input.reason } });
      return { success: true };
    }),

  restoreBot: superadminProc
    .input(z.object({ id: z.string().uuid() }))
    .mutation(async ({ input, ctx }) => {
      const [p] = await ctx.db.update(schema.botProjects).set({ takenDownAt: null, takenDownReason: null, statusMessage: "Restored by an administrator" })
        .where(eq(schema.botProjects.uuid, input.id)).returning({ orgId: schema.botProjects.orgId });
      if (!p) throw new TRPCError({ code: "NOT_FOUND", message: "No bot with that id." });
      await emitAuditLog(ctx.db, { orgId: p.orgId, actorId: ctx.user.id, actorType: "user", action: "admin.restore_bot", resourceType: "project", resourceId: input.id });
      return { success: true };
    }),

  /** Recent security events across the platform, for the admins (S4.4): blocked egress, miners, auth failures, takedowns. */
  securityLog: superadminProc
    .input(z.object({ limit: z.number().int().min(1).max(200).default(50) }).optional())
    .query(async ({ input, ctx }) => {
      const limit = input?.limit ?? 50;
      const [audit, events] = await Promise.all([
        ctx.db.select({ action: schema.auditLogs.action, resourceType: schema.auditLogs.resourceType, resourceId: schema.auditLogs.resourceId, afterState: schema.auditLogs.afterState, createdAt: schema.auditLogs.createdAt })
          .from(schema.auditLogs)
          .where(sql`${schema.auditLogs.action} like 'egress.%' or ${schema.auditLogs.action} like 'abuse.%' or ${schema.auditLogs.action} in ('admin.take_down_bot', 'admin.restore_bot')`)
          .orderBy(desc(schema.auditLogs.createdAt)).limit(limit),
        // Sign-in attacks and other serious security events.
        ctx.db.select({ severity: schema.securityEvents.severity, category: schema.securityEvents.category, actorId: schema.securityEvents.actorId, ip: schema.securityEvents.ip, payload: schema.securityEvents.payload, createdAt: schema.securityEvents.createdAt })
          .from(schema.securityEvents)
          .where(sql`${schema.securityEvents.severity} in ('high', 'critical')`)
          .orderBy(desc(schema.securityEvents.createdAt)).limit(limit),
      ]);
      const fromEvents = events.map((e) => {
        const p = (e.payload ?? {}) as { reason?: string };
        return { action: `${e.category}.${p.reason ?? e.severity}`, resourceType: "user", resourceId: e.actorId ? String(e.actorId) : "", afterState: { severity: e.severity, ip: e.ip }, createdAt: e.createdAt };
      });
      return [...audit, ...fromEvents].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()).slice(0, limit);
    }),

  listOrgs: superadminProc
    .input(z.object({ limit: z.number().default(50), cursor: z.number().optional() }))
    .query(async ({ input, ctx }) => {
      const orgs = await ctx.db.select().from(schema.organizations)
        .orderBy(desc(schema.organizations.createdAt))
        .limit(input.limit + 1).offset(input.cursor ?? 0);
      return { orgs: orgs.slice(0, input.limit), hasMore: orgs.length > input.limit };
    }),

  createFeatureFlag: superadminProc
    .input(z.object({ key: z.string().min(1).max(100), enabled: z.boolean().default(false), description: z.string().optional() }))
    .mutation(async ({ input, ctx }) => {
      await ctx.db.insert(schema.featureFlags).values({ key: input.key, enabled: input.enabled, rolloutPercentage: 0, audience: {}, description: input.description ?? null });
      return { success: true };
    }),
});
