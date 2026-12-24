/**
 * Sending email (Resend). Used by the API (codes), the worker (the email
 * queue) and the runner (bot alerts).
 * OWNERSHIP: packages/shared/src/email
 *
 * The key comes from .env (RESEND_API_KEY) or from the Status page, where the
 * server's owner can add one without touching the server: it's kept
 * encrypted in the database and every service picks it up within a minute.
 * .env wins when both are there.
 *
 * Without a domain of your own, Resend's free plan sends from
 * onboarding@resend.dev, and only to the address of the Resend account:
 * enough for the owner's own password reset and alerts.
 */
import { decryptApiKey, encryptApiKey } from "../crypto/index.js";

export const NO_DOMAIN_FROM = "KojyAI <onboarding@resend.dev>";
/** The app_keys row it's kept in. */
export const EMAIL_SETTINGS_KEY = "email";

export interface StoredEmail { /** Encrypted. */ key: string; from: string | null }

export const emailReady = (): boolean => !!process.env.RESEND_API_KEY?.trim();
export const emailFrom = (): string => process.env.EMAIL_FROM?.trim() || NO_DOMAIN_FROM;
const api = () => process.env.KOJY_RESEND_API ?? "https://api.resend.com/emails";

export interface Email { to: string; subject: string; text: string; html: string }

/** Sends one email. Never throws: says why it didn't work, in Resend's own words. */
export async function sendEmail(mail: Email, using: { key?: string; from?: string } = {}): Promise<{ ok: true; id: string | null } | { ok: false; error: string }> {
  const key = using.key ?? process.env.RESEND_API_KEY?.trim();
  if (!key) return { ok: false, error: "Email isn't set up on this server." };
  try {
    const res = await fetch(api(), {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify({ from: using.from ?? emailFrom(), to: [mail.to], subject: mail.subject.slice(0, 200), text: mail.text, html: mail.html }),
      signal: AbortSignal.timeout(15_000),
    });
    const body = await res.text().catch(() => "");
    let said: { id?: string; message?: string } = {};
    try { said = JSON.parse(body) as typeof said; } catch { /* not JSON */ }
    if (res.ok) return { ok: true, id: said.id ?? null };
    return { ok: false, error: `Resend answered ${res.status}: ${(said.message ?? body).slice(0, 300)}` };
  } catch (err) {
    return { ok: false, error: `Resend couldn't be reached: ${(err as Error).message}` };
  }
}

/** What .env says, remembered before anything from the database is applied. */
let env: { key: string | undefined; from: string | undefined } | null = null;
const envSettings = () => (env ??= { key: process.env.RESEND_API_KEY?.trim() || undefined, from: process.env.EMAIL_FROM?.trim() || undefined });

/** Where the key in use comes from. */
export function emailSource(): "env" | "site" | null {
  if (envSettings().key) return "env";
  return emailReady() ? "site" : null;
}

export const storeEmail = (key: string, from: string | null): string => JSON.stringify({ key: encryptApiKey(key), from } satisfies StoredEmail);

/** Uses the settings kept in the database (`raw`: the app_keys value; null = none kept). */
export function applyStoredEmail(raw: string | null): void {
  const own = envSettings();
  if (own.key) return;
  let key: string | undefined, from: string | null = null;
  try {
    const kept = raw ? JSON.parse(raw) as StoredEmail : null;
    if (kept) { key = decryptApiKey(kept.key); from = kept.from; }
  } catch { /* another ENCRYPTION_KEY, or damaged: as if there were none */ }
  const put = (name: string, value: string | undefined | null) => { if (value) process.env[name] = value; else delete process.env[name]; };
  put("RESEND_API_KEY", key);
  put("EMAIL_FROM", own.from ?? from);
}

/** Reads the kept settings now and every minute, so a change on the Status page reaches every service. */
export async function watchStoredEmail(read: () => Promise<string | null>, everyMs = 60_000): Promise<void> {
  const sync = async (): Promise<void> => { try { applyStoredEmail(await read()); } catch { /* database away: keep what there is */ } };
  await sync();
  setInterval(() => void sync(), everyMs).unref();
}
