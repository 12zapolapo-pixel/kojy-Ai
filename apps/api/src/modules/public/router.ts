/**
 * Public router (step 40): what anyone may see about a bot whose owner made
 * it public — at /bot/<slug>. Name, about, commands, live status, invite link.
 * No code, logs, secrets or owner details ever leave here.
 * OWNERSHIP: apps/api/src/modules/public
 */
import { z } from "zod";
import { and, eq, gte } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { botCommands, listFiles, readProjectFile } from "@kojyai/shared/projects";
import { router, publicProc } from "../../trpc.js";
import { schema } from "../../db/client.js";

/** The commands, read once per bot every 10 minutes at most. */
const commandCache = new Map<string, { at: number; value: ReturnType<typeof botCommands> }>();
function commandsOf(uuid: string): ReturnType<typeof botCommands> {
  const hit = commandCache.get(uuid);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.value;
  let value: ReturnType<typeof botCommands> = { platform: null, commands: [] };
  try {
    const files: Record<string, string> = {};
    for (const f of listFiles(uuid).filter((x) => !x.isDir && x.size < 256 * 1024 && /\.(py|js)$/.test(x.path) && !x.path.startsWith("node_modules/")).slice(0, 200)) {
      files[f.path] = readProjectFile(uuid, f.path).content;
    }
    value = botCommands(files);
  } catch { /* an empty list */ }
  commandCache.set(uuid, { at: Date.now(), value });
  return value;
}

export const publicRouter = router({
  bot: publicProc
    .input(z.object({ slug: z.string().trim().toLowerCase().min(1).max(60) }))
    .query(async ({ ctx, input }) => {
      const [p] = await ctx.db.select().from(schema.botProjects).where(eq(schema.botProjects.publicSlug, input.slug)).limit(1);
      if (!p) throw new TRPCError({ code: "NOT_FOUND", message: "There's no public bot at this address." });
      const since = new Date(Date.now() - 30 * 24 * 3600_000);
      const downs = await ctx.db.select({ openedAt: schema.botAlerts.openedAt, closedAt: schema.botAlerts.closedAt })
        .from(schema.botAlerts)
        .where(and(eq(schema.botAlerts.projectId, p.id), eq(schema.botAlerts.kind, "down"), gte(schema.botAlerts.lastSeenAt, since)));
      const span = Date.now() - Math.max(since.getTime(), p.createdAt.getTime());
      const downMs = downs.reduce((sum, d) => sum + Math.max(0, (d.closedAt ?? new Date()).getTime() - Math.max(d.openedAt.getTime(), since.getTime())), 0);
      const { platform, commands } = commandsOf(p.uuid);
      return {
        name: p.name,
        about: p.publicAbout ?? "",
        invite: p.publicInvite ?? null,
        platform,
        commands,
        online: p.status === "running",
        status: p.status === "running" ? "Online" : p.desiredState === "running" ? "Starting up" : "Offline",
        uptime30d: span > 0 ? Math.max(0, Math.min(1, 1 - downMs / span)) : null,
        since: p.createdAt,
      };
    }),
});
