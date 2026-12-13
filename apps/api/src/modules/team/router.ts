/**
 * Team router (step 40): invite people by email as owner, editor or viewer,
 * change their role, remove them, and show who changed what.
 * OWNERSHIP: apps/api/src/modules/team
 *
 * A team is an organization. Everyone already has their own one; inviting
 * someone adds them to yours, and the org switcher moves between them.
 */
import { z } from "zod";
import { and, desc, eq, inArray, like, ne } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { notifyUser } from "@kojyai/db";
import { router, protectedProc } from "../../trpc.js";
import { schema } from "../../db/client.js";
import { resolveOrgId } from "../../utils/resolveOrgId.js";
import { emitAuditLog } from "../../events/audit.js";

const TEAM_ROLES = ["owner", "editor", "viewer"] as const;
type Ctx = Parameters<typeof resolveOrgId>[0];

async function myMembership(ctx: Ctx) {
  const orgId = await resolveOrgId(ctx);
  const [me] = await ctx.db.select().from(schema.orgMembers)
    .where(and(eq(schema.orgMembers.orgId, orgId), eq(schema.orgMembers.userId, ctx.user.id))).limit(1);
  return { orgId, teamRole: me?.teamRole ?? "viewer" };
}

async function ownerOnly(ctx: Ctx) {
  const m = await myMembership(ctx);
  if (m.teamRole !== "owner") throw new TRPCError({ code: "FORBIDDEN", message: "Only a team owner can change the team." });
  return m;
}

async function ownerCount(ctx: Ctx, orgId: number): Promise<number> {
  const rows = await ctx.db.select({ id: schema.orgMembers.id }).from(schema.orgMembers)
    .where(and(eq(schema.orgMembers.orgId, orgId), eq(schema.orgMembers.teamRole, "owner")));
  return rows.length;
}

export const teamRouter = router({
  /** Every team the caller is in, for the switcher. */
  mine: protectedProc.query(async ({ ctx }) => {
    const current = await resolveOrgId(ctx).catch(() => null);
    const rows = await ctx.db
      .select({ id: schema.organizations.id, name: schema.organizations.name, teamRole: schema.orgMembers.teamRole })
      .from(schema.orgMembers)
      .innerJoin(schema.organizations, eq(schema.organizations.id, schema.orgMembers.orgId))
      .where(eq(schema.orgMembers.userId, ctx.user.id))
      .orderBy(schema.orgMembers.joinedAt);
    return { current, teams: rows };
  }),

  /** The current team: name, members, waiting invites, the caller's role. */
  get: protectedProc.query(async ({ ctx }) => {
    const { orgId, teamRole } = await myMembership(ctx);
    const [org] = await ctx.db.select({ name: schema.organizations.name }).from(schema.organizations)
      .where(eq(schema.organizations.id, orgId)).limit(1);
    const members = await ctx.db
      .select({
        userId: schema.users.id, username: schema.users.username, displayName: schema.users.displayName,
        email: schema.users.email, teamRole: schema.orgMembers.teamRole, joinedAt: schema.orgMembers.joinedAt,
      })
      .from(schema.orgMembers)
      .innerJoin(schema.users, eq(schema.users.id, schema.orgMembers.userId))
      .where(eq(schema.orgMembers.orgId, orgId))
      .orderBy(schema.orgMembers.joinedAt);
    const invites = await ctx.db.select({ id: schema.teamInvites.id, email: schema.teamInvites.email, teamRole: schema.teamInvites.teamRole, createdAt: schema.teamInvites.createdAt })
      .from(schema.teamInvites).where(eq(schema.teamInvites.orgId, orgId));
    // Only owners see other people's email addresses.
    const showEmail = teamRole === "owner";
    return {
      orgId, name: org?.name ?? "My team", myRole: teamRole, me: ctx.user.id,
      members: members.map((m) => ({ ...m, email: showEmail || m.userId === ctx.user.id ? m.email : null })),
      invites: showEmail ? invites : [],
    };
  }),

  rename: protectedProc
    .input(z.object({ name: z.string().trim().min(1).max(100) }))
    .mutation(async ({ ctx, input }) => {
      const { orgId } = await ownerOnly(ctx);
      await ctx.db.update(schema.organizations).set({ name: input.name }).where(eq(schema.organizations.id, orgId));
      return { ok: true };
    }),

  invite: protectedProc
    .input(z.object({ email: z.string().trim().toLowerCase().email().max(255), teamRole: z.enum(TEAM_ROLES).default("editor") }))
    .mutation(async ({ ctx, input }) => {
      const { orgId } = await ownerOnly(ctx);
      const [org] = await ctx.db.select({ name: schema.organizations.name }).from(schema.organizations)
        .where(eq(schema.organizations.id, orgId)).limit(1);
      const [user] = await ctx.db.select({ id: schema.users.id }).from(schema.users)
        .where(eq(schema.users.email, input.email)).limit(1);
      if (user) {
        const added = await ctx.db.insert(schema.orgMembers)
          .values({ orgId, userId: user.id, role: "user", teamRole: input.teamRole, invitedBy: ctx.user.id })
          .onConflictDoNothing().returning({ id: schema.orgMembers.id });
        if (!added.length) return { status: "already" as const };
        await notifyUser(ctx.db, user.id, "new_member", `You joined ${org?.name ?? "a team"}`,
          `You were added as ${input.teamRole}. Switch to the team from the menu at the top.`, "/settings?tab=team");
        await emitAuditLog(ctx.db, { orgId, actorId: ctx.user.id, actorType: "user", action: "team.member_added", resourceType: "user", resourceId: String(user.id), afterState: { teamRole: input.teamRole } });
        return { status: "added" as const };
      }
      await ctx.db.insert(schema.teamInvites)
        .values({ orgId, email: input.email, teamRole: input.teamRole, invitedBy: ctx.user.id })
        .onConflictDoUpdate({ target: [schema.teamInvites.orgId, schema.teamInvites.email], set: { teamRole: input.teamRole } });
      await emitAuditLog(ctx.db, { orgId, actorId: ctx.user.id, actorType: "user", action: "team.invited", resourceType: "invite", resourceId: input.email, afterState: { teamRole: input.teamRole } });
      return { status: "invited" as const };
    }),

  cancelInvite: protectedProc
    .input(z.object({ id: z.number().int() }))
    .mutation(async ({ ctx, input }) => {
      const { orgId } = await ownerOnly(ctx);
      await ctx.db.delete(schema.teamInvites).where(and(eq(schema.teamInvites.id, input.id), eq(schema.teamInvites.orgId, orgId)));
      return { ok: true };
    }),

  setRole: protectedProc
    .input(z.object({ userId: z.number().int(), teamRole: z.enum(TEAM_ROLES) }))
    .mutation(async ({ ctx, input }) => {
      const { orgId } = await ownerOnly(ctx);
      if (input.teamRole !== "owner" && input.userId === ctx.user.id && (await ownerCount(ctx, orgId)) < 2) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "A team needs at least one owner. Make someone else owner first." });
      }
      await ctx.db.update(schema.orgMembers).set({ teamRole: input.teamRole })
        .where(and(eq(schema.orgMembers.orgId, orgId), eq(schema.orgMembers.userId, input.userId)));
      await emitAuditLog(ctx.db, { orgId, actorId: ctx.user.id, actorType: "user", action: "team.role_changed", resourceType: "user", resourceId: String(input.userId), afterState: { teamRole: input.teamRole } });
      return { ok: true };
    }),

  remove: protectedProc
    .input(z.object({ userId: z.number().int() }))
    .mutation(async ({ ctx, input }) => {
      const { orgId } = await ownerOnly(ctx);
      const [org] = await ctx.db.select({ ownerId: schema.organizations.ownerId }).from(schema.organizations)
        .where(eq(schema.organizations.id, orgId)).limit(1);
      if (org?.ownerId === input.userId) throw new TRPCError({ code: "BAD_REQUEST", message: "The person who made the team can't be removed from it." });
      if (input.userId === ctx.user.id) throw new TRPCError({ code: "BAD_REQUEST", message: "Use Leave team to leave." });
      await ctx.db.delete(schema.orgMembers).where(and(eq(schema.orgMembers.orgId, orgId), eq(schema.orgMembers.userId, input.userId)));
      await emitAuditLog(ctx.db, { orgId, actorId: ctx.user.id, actorType: "user", action: "team.member_removed", resourceType: "user", resourceId: String(input.userId) });
      return { ok: true };
    }),

  leave: protectedProc.mutation(async ({ ctx }) => {
    const { orgId } = await myMembership(ctx);
    const [org] = await ctx.db.select({ ownerId: schema.organizations.ownerId }).from(schema.organizations)
      .where(eq(schema.organizations.id, orgId)).limit(1);
    if (org?.ownerId === ctx.user.id) throw new TRPCError({ code: "BAD_REQUEST", message: "This is your own team, so you can't leave it." });
    await ctx.db.delete(schema.orgMembers).where(and(eq(schema.orgMembers.orgId, orgId), eq(schema.orgMembers.userId, ctx.user.id)));
    await ctx.db.update(schema.sessions).set({ activeOrgId: null }).where(eq(schema.sessions.userId, ctx.user.id));
    await emitAuditLog(ctx.db, { orgId, actorId: ctx.user.id, actorType: "user", action: "team.left", resourceType: "user", resourceId: String(ctx.user.id) });
    return { ok: true };
  }),

  /** Who changed what in this team, newest first. */
  activity: protectedProc
    .input(z.object({ limit: z.number().int().min(1).max(100).default(40) }).default({}))
    .query(async ({ ctx, input }) => {
      const { orgId } = await myMembership(ctx);
      const rows = await ctx.db
        .select({ id: schema.auditLogs.id, action: schema.auditLogs.action, actorId: schema.auditLogs.actorId, resourceId: schema.auditLogs.resourceId, createdAt: schema.auditLogs.createdAt })
        .from(schema.auditLogs)
        .where(and(eq(schema.auditLogs.orgId, orgId), like(schema.auditLogs.action, "team.%"), ne(schema.auditLogs.actorType, "system")))
        .orderBy(desc(schema.auditLogs.createdAt))
        .limit(input.limit);
      const ids = [...new Set(rows.map((r) => r.actorId).filter((x): x is number => typeof x === "number"))];
      const people = ids.length
        ? await ctx.db.select({ id: schema.users.id, name: schema.users.username }).from(schema.users).where(inArray(schema.users.id, ids))
        : [];
      const nameOf = new Map(people.map((p) => [p.id, p.name]));
      const uuids = [...new Set(rows.map((r) => r.resourceId).filter((x) => /^[0-9a-f-]{36}$/.test(x)))];
      const bots = uuids.length
        ? await ctx.db.select({ uuid: schema.botProjects.uuid, name: schema.botProjects.name }).from(schema.botProjects)
          .where(and(eq(schema.botProjects.orgId, orgId), inArray(schema.botProjects.uuid, uuids)))
        : [];
      const botOf = new Map(bots.map((b) => [b.uuid, b.name]));
      return rows.map((r) => ({
        id: r.id, createdAt: r.createdAt,
        who: (r.actorId !== null && nameOf.get(r.actorId)) || "someone",
        what: describe(r.action),
        bot: botOf.get(r.resourceId) ?? null,
        botId: botOf.has(r.resourceId) ? r.resourceId : null,
      }));
    }),
});

const WORDS: Record<string, string> = {
  "team.invited": "invited someone",
  "team.member_added": "added a member",
  "team.member_removed": "removed a member",
  "team.role_changed": "changed a role",
  "team.left": "left the team",
};

/** "team.projects.saveFile" → "projects: save file". */
export function describe(action: string): string {
  if (WORDS[action]) return WORDS[action];
  const parts = action.replace(/^team\./, "").split(".");
  const verb = (parts.pop() ?? "").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
  return parts.length ? `${parts.join(" ")}: ${verb}` : verb;
}
