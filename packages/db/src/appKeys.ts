/** Small server-wide values kept in the database (app_keys): one text per name. Secrets are encrypted by the caller. */
import { eq } from "drizzle-orm";
import type { Database } from "./client.js";
import { appKeys } from "./schema.js";

export async function readAppKey(db: Database, name: string): Promise<string | null> {
  const [row] = await db.select({ value: appKeys.value }).from(appKeys).where(eq(appKeys.name, name)).limit(1);
  return row?.value ?? null;
}

/** Null removes it. */
export async function writeAppKey(db: Database, name: string, value: string | null): Promise<void> {
  if (value === null) { await db.delete(appKeys).where(eq(appKeys.name, name)); return; }
  await db.insert(appKeys).values({ name, value }).onConflictDoUpdate({ target: appKeys.name, set: { value } });
}
