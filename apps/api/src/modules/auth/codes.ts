/**
 * One-time codes (email verification, password reset) and their delivery.
 * OWNERSHIP: apps/api/src/modules/auth
 *
 * Email needs a Resend key (the Status page, or RESEND_API_KEY in .env).
 * Without one, a password-reset code goes to the person's own Telegram chat
 * when they get their bot alerts there; and whoever runs the server can make
 * a reset link on it (see ../../resetLink.ts).
 */

import { randomInt } from "crypto";
import { schema } from "../../db/client.js";
import { enqueue, QUEUE_NAMES } from "../../jobs/queues.js";
import { createLogger } from "../../utils/logger.js";
import { eq } from "drizzle-orm";
import type { Database } from "@kojyai/db";
import { emailReady } from "@kojyai/shared/email";
import { decryptApiKey } from "@kojyai/shared/crypto";
import { deliverAlert } from "@kojyai/shared/projects";

const log = createLogger("auth-codes");

export type CodePurpose = "verify_email" | "password_reset";

const TTL_MS: Record<CodePurpose, number> = {
  verify_email:   24 * 60 * 60_000,
  password_reset: 60 * 60_000,
};

/** Stores a fresh 6-digit code for the user and returns it. */
export async function issueCode(db: Database, userId: number, purpose: CodePurpose): Promise<string> {
  // randomInt is cryptographically secure; Math.random() must never be used here.
  const code = randomInt(100_000, 1_000_000).toString();
  await db.insert(schema.otpCodes).values({
    userId, code, purpose, used: false, expiresAt: new Date(Date.now() + TTL_MS[purpose]),
  });
  return code;
}

/** Codes go to the log only in development or with LOG_EMAIL_CODES=true. */
export function codesMayBeLogged(): boolean {
  return process.env.NODE_ENV !== "production" || process.env.LOG_EMAIL_CODES === "true";
}

/**
 * Sends a password-reset code to the person's own Telegram chat, the one
 * their bot alerts go to. Private chats only (a positive id): in a group,
 * everyone could read it and take the account over. For the same reason
 * never to a Discord webhook. False when there's no such chat, or it failed.
 */
async function sendByTelegram(to: { db: Database; userId: number }, code: string, link: string): Promise<boolean> {
  const [row] = await to.db.select({ token: schema.alertSettings.telegramToken, chat: schema.alertSettings.telegramChatId })
    .from(schema.alertSettings).where(eq(schema.alertSettings.userId, to.userId)).limit(1);
  if (!row?.token || !/^\d+$/.test(row.chat ?? "")) return false;
  const res = await deliverAlert(
    { email: false, discordWebhook: null, telegramToken: decryptApiKey(row.token), telegramChatId: row.chat, quietStart: null, quietEnd: null, timeZone: "UTC" },
    { title: `Your KojyAI password reset code: ${code}`, body: "It works once, for an hour. If you didn't ask for it, ignore this: nothing has changed.", link },
  );
  return res.sent.length > 0;
}

/**
 * Emails the code; without email, see above, or logs it when that's allowed. Never throws: callers
 * return a generic response either way, so failures must not reveal whether
 * an address is registered.
 */
export async function deliverCode(purpose: CodePurpose, email: string, code: string, to?: { db: Database; userId: number }): Promise<void> {
  const base = process.env.APP_URL ?? process.env.FRONTEND_URL ?? "";
  const link = purpose === "password_reset"
    ? `${base}/auth/reset-password?email=${encodeURIComponent(email)}&code=${code}`
    : `${base}/login?verify=${encodeURIComponent(email)}`;

  if (!emailReady()) {
    if (purpose === "password_reset" && to) {
      try { if (await sendByTelegram(to, code, link)) return; } catch (err) { log.warn({ err }, "Couldn't send a reset code by Telegram"); }
    }
    // SECURITY FIX (V-08): this used to write every live code — including
    // password-reset codes — into the log text (where key-based redaction
    // can't see it) in production too, so anyone who could read the logs
    // could take over any account. Now only in development, or when the
    // operator explicitly opts in for a server without email.
    if (codesMayBeLogged()) {
      log.warn({ purpose, email }, `Email is not configured (RESEND_API_KEY) — ${purpose} code for ${email}: ${code}`);
    } else {
      log.error({ purpose, email }, `A ${purpose} code was issued but email is not configured, so it was NOT sent. Add a Resend key on the Status page (or, temporarily and only if you alone can read the logs, LOG_EMAIL_CODES=true).`);
    }
    return;
  }
  try {
    await enqueue(QUEUE_NAMES.EMAIL_SEND, { type: purpose, email, data: { code, link } });
  } catch (err) {
    log.error({ err, purpose }, "Code email could not be queued");
  }
}
