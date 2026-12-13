/**
 * Step 34: a bot's web address. A bot started with a command gets PORT; when
 * its web address is on, KojyAI forwards /b/<uuid>/… to that port.
 */
import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

/** The port a bot listens on (one per bot; given to it as PORT). */
export function botWebPort(projectId: number): number {
  return 20_000 + (projectId % 40_000);
}

/** The path its address starts with. */
export const botWebPath = (uuid: string) => `/b/${uuid}/`;

export function hashWebPassword(password: string): string {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString("base64")}$${scryptSync(password, salt, 32).toString("base64")}`;
}

export function checkWebPassword(password: string, stored: string): boolean {
  const [kind, salt, hash] = stored.split("$");
  if (kind !== "scrypt" || !salt || !hash) return false;
  const want = Buffer.from(hash, "base64");
  const got = scryptSync(password, Buffer.from(salt, "base64"), want.length);
  return got.length === want.length && timingSafeEqual(got, want);
}
