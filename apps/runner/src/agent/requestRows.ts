/**
 * A chat's newest messages together with the request they belong to. A long
 * request makes hundreds of messages (every step is two), so the owner's
 * words fall out of the newest few hundred: Kojy then forgot what it was
 * working on, a restart left the request lying, and the work log stopped
 * (2026-12-19). When that happens the request is fetched by itself.
 * OWNERSHIP: apps/runner/src/agent
 */
import { and, desc, eq, gt, lt, notInArray } from "drizzle-orm";
import type { Database } from "@kojyai/db";
import { projectMessages } from "@kojyai/db/schema";
import { APP_NOTE_KINDS, requestIndex } from "./taskMemory.js";

export type MessageRow = typeof projectMessages.$inferSelect;

/** How many of the owner's messages are looked through for the one that isn't just "continue". */
const LOOK_BACK = 40;

/**
 * The newest `limit` messages, oldest first. When the owner's current request
 * is older than those, it comes first, followed by its checklist when that's
 * older too (`outOfView` is then true: steps in between are missing).
 */
export async function rowsWithRequest(db: Database, thread: string, limit: number): Promise<{ rows: MessageRow[]; outOfView: boolean }> {
  const rows = (await db.select().from(projectMessages).where(eq(projectMessages.thread, thread)).orderBy(desc(projectMessages.id)).limit(limit)).reverse();
  if (rows.length < limit || requestIndex(rows) >= 0) return { rows, outOfView: false };
  const oldest = rows[0]!.id;
  const asked = (await db.select().from(projectMessages)
    .where(and(eq(projectMessages.thread, thread), eq(projectMessages.role, "user"), notInArray(projectMessages.kind, [...APP_NOTE_KINDS]), lt(projectMessages.id, oldest)))
    .orderBy(desc(projectMessages.id)).limit(LOOK_BACK)).reverse();
  const request = asked[requestIndex(asked)];
  if (!request) return { rows, outOfView: false };
  const older: MessageRow[] = [request];
  if (!rows.some((r) => r.kind === "todo")) {
    const [todo] = await db.select().from(projectMessages)
      .where(and(eq(projectMessages.thread, thread), eq(projectMessages.kind, "todo"), gt(projectMessages.id, request.id), lt(projectMessages.id, oldest)))
      .orderBy(desc(projectMessages.id)).limit(1);
    if (todo) older.push(todo);
  }
  return { rows: [...older, ...rows], outOfView: true };
}
