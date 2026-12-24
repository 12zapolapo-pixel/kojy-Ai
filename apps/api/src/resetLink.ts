/**
 * The way back in when you forgot your password and the server can't send
 * email. Run on the server itself (so only whoever runs it can):
 *
 *   docker compose exec api node dist-cli/reset-link.js you@example.com
 *
 * Prints a link that sets a new password, good for one hour and one use.
 * OWNERSHIP: apps/api
 */
import "./env.js";
import { and, eq } from "drizzle-orm";
import { createDb } from "@kojyai/db";
import { otpCodes, users } from "@kojyai/db/schema";
import { randomInt } from "node:crypto";

async function main(): Promise<number> {
  const email = (process.argv[2] ?? "").trim().toLowerCase();
  if (!email.includes("@")) { console.error("Usage: node dist-cli/reset-link.js <the account's email>"); return 2; }
  if (!process.env.DATABASE_URL) { console.error("DATABASE_URL isn't set: run this inside the api container."); return 2; }
  const { db, pool } = await createDb({ url: process.env.DATABASE_URL, max: 1, log: { info: () => undefined, warn: () => undefined } });
  try {
    const [user] = await db.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1);
    if (!user) { console.error(`There's no account with the email ${email}.`); return 1; }
    await db.update(otpCodes).set({ used: true }).where(and(eq(otpCodes.userId, user.id), eq(otpCodes.purpose, "password_reset"), eq(otpCodes.used, false)));
    const code = randomInt(100_000, 1_000_000).toString();
    await db.insert(otpCodes).values({ userId: user.id, code, purpose: "password_reset", used: false, expiresAt: new Date(Date.now() + 3600_000) });
    const base = (process.env.APP_URL ?? process.env.FRONTEND_URL ?? "").replace(/\/$/, "");
    console.log(`Open this within an hour to choose a new password (it works once):\n\n  ${base}/auth/reset-password?email=${encodeURIComponent(email)}&code=${code}\n`);
    return 0;
  } finally { await pool.end(); }
}

main().then((code) => { process.exitCode = code; }, (err: unknown) => { console.error((err as Error).message); process.exitCode = 1; });
