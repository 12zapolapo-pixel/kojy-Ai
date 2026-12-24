/** GET /full-backup/<one-time token>: the zip itself (see fullBackup.ts). */
import { Readable } from "node:stream";
import { Hono } from "hono";
import { eq } from "drizzle-orm";
import { writeAppKey } from "@kojyai/db";
import { db, schema } from "../../db/client.js";
import { getRedis } from "../../utils/redis.js";
import { createLogger } from "../../utils/logger.js";
import { FULL_BACKUP_DOWNLOADED, findFullBackup, fullBackupProblem, fullBackupTokenKey, fullBackupZip } from "./fullBackup.js";

const log = createLogger("full-backup");
export const fullBackupRoutes = new Hono();

fullBackupRoutes.get("/:token", async (c) => {
  const token = c.req.param("token");
  const redis = getRedis();
  const userId = /^[0-9a-f]{64}$/.test(token) && redis ? Number(await redis.getdel(fullBackupTokenKey(token))) : 0;
  // Still the owner, and still active: the link was made up to two minutes ago.
  const [user] = userId ? await db.select({ role: schema.users.role, status: schema.users.status }).from(schema.users).where(eq(schema.users.id, userId)).limit(1) : [];
  if (user?.role !== "superadmin" || user.status !== "active") return c.text("This download link was used already or has expired. Make a new one on the Status page.", 404);
  const bots = new Map((await db.select({ uuid: schema.botProjects.uuid, name: schema.botProjects.name }).from(schema.botProjects)).map((b) => [b.uuid, b.name]));
  const found = findFullBackup(new Set(bots.keys()));
  const problem = fullBackupProblem(found);
  if (problem) return c.text(problem, 409);
  log.info({ userId, bots: found.bots.length, bytes: found.bytes }, "Full backup being downloaded");
  const zip = Readable.from(fullBackupZip(found, bots, () => writeAppKey(db, FULL_BACKUP_DOWNLOADED, String(Date.now()))), { objectMode: false });
  return new Response(Readable.toWeb(zip) as ReadableStream, {
    headers: {
      "content-type": "application/zip",
      "content-disposition": `attachment; filename="kojyai-everything-${new Date(found.dump!.at).toISOString().slice(0, 10)}.zip"`,
      "cache-control": "no-store",
    },
  });
});
