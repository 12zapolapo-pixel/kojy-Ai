/**
 * Notifications Router
 * OWNERSHIP: apps/api/src/modules/notifications
 */

import { z }         from "zod";
import { eq, and, desc, isNull, sql } from "drizzle-orm";
import { router, protectedProc } from "../../trpc.js";
import { vapidKeys, pushToUser } from "@kojyai/db";
import { schema }    from "../../db/client.js"; // FIX-2: schema re-exported from client.ts

export const notificationsRouter = router({

  list: protectedProc
    .input(z.object({ limit: z.number().min(1).max(100).default(50), unreadOnly: z.boolean().default(false) }))
    .query(async ({ input, ctx }) => {
      const conditions: any[] = [eq(schema.notifications.userId, ctx.user.id)];
      if (input.unreadOnly) conditions.push(isNull(schema.notifications.readAt));

      const notifications = await ctx.db
        .select()
        .from(schema.notifications)
        .where(and(...conditions))
        .orderBy(desc(schema.notifications.createdAt))
        .limit(input.limit);

      // L-20: the count used to be derived from the (limit-capped, possibly
      // unreadOnly-filtered) page above, so it topped out at `limit` and read 0
      // whenever the newest N were all read. Count the real total in SQL.
      const [{ unread }] = await ctx.db
        .select({ unread: sql<number>`COUNT(*)`.mapWith(Number) })
        .from(schema.notifications)
        .where(and(eq(schema.notifications.userId, ctx.user.id), isNull(schema.notifications.readAt))) as [{ unread: number }];

      return { notifications, unreadCount: Number(unread) };
    }),

  markRead: protectedProc
    // L-21: parseInt("12abc") === 12 and parseInt("abc") === NaN (-> a query on
    // NaN). Accept a number or a digits-only string and reject everything else.
    .input(z.object({ id: z.union([z.number().int().positive(), z.string().regex(/^\d{1,10}$/)]).transform(Number).pipe(z.number().int().positive().max(2_147_483_647)) }))
    .mutation(async ({ input, ctx }) => {
      await ctx.db.update(schema.notifications)
        .set({ readAt: new Date() })
        .where(and(eq(schema.notifications.userId, ctx.user.id), eq(schema.notifications.id, input.id)));
      return { success: true };
    }),

  markAllRead: protectedProc
    .mutation(async ({ ctx }) => {
      await ctx.db.update(schema.notifications)
        .set({ readAt: new Date() })
        .where(and(eq(schema.notifications.userId, ctx.user.id), isNull(schema.notifications.readAt)));
      return { success: true };
    }),

  // ── Step 40: notifications on this phone / browser (Web Push) ──────────────
  pushKey: protectedProc.query(async ({ ctx }) => {
    const keys = await vapidKeys(ctx.db);
    const devices = await ctx.db.select({ id: schema.pushSubscriptions.id }).from(schema.pushSubscriptions)
      .where(eq(schema.pushSubscriptions.userId, ctx.user.id));
    return { publicKey: keys.publicKey, devices: devices.length };
  }),

  pushSubscribe: protectedProc
    .input(z.object({ endpoint: z.string().url().startsWith("https://").max(1000), p256dh: z.string().min(10).max(200), auth: z.string().min(8).max(100) }))
    .mutation(async ({ ctx, input }) => {
      await ctx.db.insert(schema.pushSubscriptions).values({ userId: ctx.user.id, ...input })
        .onConflictDoUpdate({ target: schema.pushSubscriptions.endpoint, set: { userId: ctx.user.id, p256dh: input.p256dh, auth: input.auth } });
      return { success: true };
    }),

  pushUnsubscribe: protectedProc
    .input(z.object({ endpoint: z.string().max(1000) }))
    .mutation(async ({ ctx, input }) => {
      await ctx.db.delete(schema.pushSubscriptions)
        .where(and(eq(schema.pushSubscriptions.userId, ctx.user.id), eq(schema.pushSubscriptions.endpoint, input.endpoint)));
      return { success: true };
    }),

  pushTest: protectedProc.mutation(async ({ ctx }) => {
    const sent = await pushToUser(ctx.db, ctx.user.id, { title: "KojyAI test", body: "Alerts about your bots will show up like this.", url: "/settings" });
    return { sent };
  }),
});
