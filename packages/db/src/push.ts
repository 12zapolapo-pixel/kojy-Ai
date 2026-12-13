/**
 * Web Push (step 40): alerts as phone / browser notifications.
 * OWNERSHIP: packages/db
 *
 * The key pair comes from VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY, or is made
 * once and kept in app_keys so the API (which hands out the public key) and
 * the runner (which sends) use the same one.
 */
import webpush from "web-push";
import { eq, inArray } from "drizzle-orm";
import { appKeys, pushSubscriptions } from "./schema.js";
import type { Database } from "./client.js";

export interface VapidKeys { publicKey: string; privateKey: string }

let cached: VapidKeys | null = null;

export async function vapidKeys(db: Database): Promise<VapidKeys> {
  if (cached) return cached;
  const fromEnv = { publicKey: process.env.VAPID_PUBLIC_KEY?.trim() ?? "", privateKey: process.env.VAPID_PRIVATE_KEY?.trim() ?? "" };
  if (fromEnv.publicKey && fromEnv.privateKey) return (cached = fromEnv);
  const made = webpush.generateVAPIDKeys();
  await db.insert(appKeys).values({ name: "vapid", value: JSON.stringify(made) }).onConflictDoNothing();
  const [row] = await db.select().from(appKeys).where(eq(appKeys.name, "vapid")).limit(1);
  return (cached = row ? JSON.parse(row.value) as VapidKeys : made);
}

export interface PushMessage { title: string; body: string; url?: string | null }

/** Sends to every device the user turned notifications on for. Never throws; returns how many got it. */
export async function pushToUser(db: Database, userId: number, msg: PushMessage): Promise<number> {
  try {
    const subs = await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, userId));
    if (!subs.length) return 0;
    const keys = await vapidKeys(db);
    const subject = process.env.VAPID_SUBJECT || (process.env.APP_URL ? process.env.APP_URL : "mailto:alerts@kojyai.local");
    const payload = JSON.stringify({ title: msg.title.slice(0, 120), body: msg.body.slice(0, 400), url: msg.url ?? "/studio" });
    const gone: number[] = [];
    let sent = 0;
    await Promise.all(subs.map(async (s) => {
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, {
          vapidDetails: { subject, publicKey: keys.publicKey, privateKey: keys.privateKey }, TTL: 6 * 3600, timeout: 10_000,
        });
        sent++;
      } catch (err) {
        // 404 / 410: the browser dropped this subscription; forget it.
        const code = (err as { statusCode?: number }).statusCode;
        if (code === 404 || code === 410) gone.push(s.id);
      }
    }));
    if (gone.length) await db.delete(pushSubscriptions).where(inArray(pushSubscriptions.id, gone));
    return sent;
  } catch {
    return 0;
  }
}
