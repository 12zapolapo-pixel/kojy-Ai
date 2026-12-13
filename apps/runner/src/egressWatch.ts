/**
 * Security plan S0/S4: notice bots that keep trying to reach what the egress
 * firewall blocks (the database, Redis, the API, cloud metadata, private
 * ranges, mail port 25). Each minute the per-bot REJECT counters are read;
 * a bot whose count went up gets an audit-log entry (at most every 10 minutes)
 * and the admins get one alert per bot per runner start.
 */
import { inArray } from "drizzle-orm";
import { sendAlert, type Database } from "@kojyai/db";
import { auditLogs, botProjects } from "@kojyai/db/schema";
import { refusedCounts } from "./egress.js";
import { sandboxUid } from "./sandbox.js";
import { createLogger } from "./logger.js";

const log = createLogger("egress-watch");
const AUDIT_EVERY_MS = 10 * 60_000;

/** New refusals since the last reading, per uid (counters can reset when a bot restarts). */
export function refusalIncreases(before: Map<number, number>, now: Map<number, number>): Map<number, number> {
  const out = new Map<number, number>();
  for (const [uid, n] of now) {
    const prev = before.get(uid) ?? 0;
    const added = n >= prev ? n - prev : n;
    if (added > 0) out.set(uid, added);
  }
  return out;
}

/** The project id a sandbox uid belongs to, or null for a uid that isn't a bot's. */
export function projectOfUid(uid: number): number | null {
  const base = sandboxUid(1) - 1;
  const id = uid - base;
  return Number.isInteger(id) && id > 0 ? id : null;
}

export function startEgressWatch(db: Database): () => void {
  let last = new Map<number, number>();
  const audited = new Map<number, number>();
  const alerted = new Set<number>();
  const tick = async () => {
    const now = refusedCounts();
    const added = refusalIncreases(last, now);
    last = now;
    if (!added.size) return;
    const ids = [...added.keys()].map(projectOfUid).filter((x): x is number => x !== null);
    if (!ids.length) return;
    const rows = await db.select({ id: botProjects.id, uuid: botProjects.uuid, orgId: botProjects.orgId, ownerId: botProjects.ownerId, name: botProjects.name })
      .from(botProjects).where(inArray(botProjects.id, ids));
    for (const p of rows) {
      const count = added.get(sandboxUid(p.id)) ?? 0;
      const t = Date.now();
      if (t - (audited.get(p.id) ?? 0) >= AUDIT_EVERY_MS) {
        audited.set(p.id, t);
        await db.insert(auditLogs).values({
          orgId: p.orgId, actorId: p.ownerId, actorType: "bot", action: "egress.blocked",
          resourceType: "project", resourceId: p.uuid, afterState: { refused: count },
        }).catch((err: unknown) => log.warn({ err }, "Couldn't write the audit entry"));
      }
      if (!alerted.has(p.id)) {
        alerted.add(p.id);
        log.warn({ projectId: p.id, count }, "Bot tried to reach a blocked address");
        void sendAlert(`🧱 Bot "${p.name}" (#${p.id}) tried ${count} time(s) to reach an address bots may not use (database, Redis, the API, cloud metadata or a private network). Its connections were refused. Check the bot's code if this keeps happening.`);
      }
    }
  };
  const timer = setInterval(() => void tick().catch((err: unknown) => log.warn({ err }, "Egress check failed")), 60_000);
  timer.unref();
  return () => clearInterval(timer);
}
