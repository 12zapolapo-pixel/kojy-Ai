/**
 * Sign-in and code-check limits that a stranger can't turn against the owner.
 * OWNERSHIP: apps/api/src/modules/auth
 *
 * Before: 5 wrong passwords from ANYWHERE locked the account for everyone,
 * and the same lock blocked password reset. Anyone who knew an email address
 * could keep its owner out indefinitely. Known and unknown emails also got
 * different answers, which told a stranger which emails had accounts.
 *
 * Now:
 * - Wrong passwords are counted per account AND per internet address. Five
 *   misses from one address slow that address down (15 min, doubling, at most
 *   a day). Every other address, the owner's included, can still sign in.
 * - Codes (email check, password reset) get their own limit: five tries per
 *   account per issued code. After that the outstanding codes are burned and
 *   the owner asks for a new one, which starts fresh. Nobody is locked out:
 *   the code is just used up, so guessing 6 digits stays hopeless.
 * - Asking for a reset email is limited per address (3 an hour) and in total
 *   (6 an hour, 20 a day). A stranger using up their own address's allowance
 *   does not use up the owner's, and each new code replaces the older ones,
 *   so the totals also cap how many guesses anyone gets: at most 100 a day
 *   against one code out of a million, while the owner gets every one of
 *   those emails.
 * - Unknown emails are counted and answered exactly like known ones.
 * - A successful password reset clears every sign-in slowdown on the account.
 */

import { createHash, randomBytes } from "crypto";

/** The few Redis commands this needs; ioredis has them all. */
export interface LockStore {
  incr(key: string): Promise<number>;
  pexpire(key: string, ms: number): Promise<unknown>;
  pttl(key: string): Promise<number>;
  get(key: string): Promise<string | null>;
  set(key: string, value: string, mode: "PX", ms: number): Promise<unknown>;
  del(...keys: string[]): Promise<unknown>;
}

export const SIGN_IN = {
  freeTries:   5,
  firstLockMs: 15 * 60_000,
  maxLockMs:   24 * 3_600_000,
  /** How long a run of misses is remembered after the last one. */
  memoryMs:    24 * 3_600_000,
  /** Misses on one account from all addresses that raise a high-severity event. */
  alertAt:     20,
} as const;

/** Tries are remembered for a day, the longest a code lives, so waiting an hour gives no new guesses. */
export const CODES = { tries: 5, windowMs: 24 * 3_600_000 } as const;

export const RESET_REQUESTS = { perAddress: 3, perHour: 6, perDay: 20 } as const;

/** Emails are hashed so Redis never holds them in clear text. */
function accountKey(email: string): string {
  return createHash("sha256").update(email.trim().toLowerCase()).digest("hex").slice(0, 32);
}

/** Increments a counter whose window starts at its first hit. */
async function bump(store: LockStore, key: string, windowMs: number): Promise<number> {
  const n = await store.incr(key);
  // Also covers a counter left without an expiry by a crash between the two calls.
  if (n === 1 || (await store.pttl(key)) < 0) await store.pexpire(key, windowMs);
  return n;
}

// ─── Sign-in ──────────────────────────────────────────────────────────────────

/** Changes after a password reset, which orphans every older slowdown. */
async function generation(store: LockStore, a: string): Promise<string> {
  return (await store.get(`auth:signin:${a}:gen`)) ?? "0";
}

async function signInKeys(store: LockStore, email: string, ip: string) {
  const a = accountKey(email);
  const base = `auth:signin:${a}:${await generation(store, a)}:${ip}`;
  return { count: `${base}:n`, lock: `${base}:lock`, all: `auth:signin:${a}:all` };
}

/** How long this address must still wait before trying this account again (0 = not slowed down). */
export async function signInWaitMs(store: LockStore, email: string, ip: string): Promise<number> {
  const k = await signInKeys(store, email, ip);
  return Math.max(0, await store.pttl(k.lock));
}

export interface SignInFailure {
  /** Misses from this address on this account. */
  fails: number;
  /** Misses on this account from every address in the last day. */
  accountFails: number;
  /** 0 until this address has used its free tries. */
  waitMs: number;
}

export async function recordSignInFailure(store: LockStore, email: string, ip: string): Promise<SignInFailure> {
  const k = await signInKeys(store, email, ip);
  const fails = await store.incr(k.count);
  await store.pexpire(k.count, SIGN_IN.memoryMs);
  const accountFails = await bump(store, k.all, SIGN_IN.memoryMs);
  let waitMs = 0;
  if (fails >= SIGN_IN.freeTries) {
    waitMs = Math.min(SIGN_IN.firstLockMs * 2 ** (fails - SIGN_IN.freeTries), SIGN_IN.maxLockMs);
    await store.set(k.lock, "1", "PX", waitMs);
  }
  return { fails, accountFails, waitMs };
}

/** A good password from this address forgets this address's misses. */
export async function clearSignIn(store: LockStore, email: string, ip: string): Promise<void> {
  const k = await signInKeys(store, email, ip);
  await store.del(k.count, k.lock);
}

/** After a password reset nobody stays slowed down on this account. */
export async function clearAllSignIn(store: LockStore, email: string): Promise<void> {
  const a = accountKey(email);
  // A fresh random generation, never reused, outliving every key it orphans.
  await store.set(`auth:signin:${a}:gen`, `${Date.now()}${randomBytes(4).toString("hex")}`, "PX", SIGN_IN.memoryMs * 2);
  await store.del(`auth:signin:${a}:all`);
}

export function waitMessage(waitMs: number): string {
  const minutes = Math.max(1, Math.ceil(waitMs / 60_000));
  return `Too many wrong passwords from this network. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}, or reset your password.`;
}

// ─── Codes ────────────────────────────────────────────────────────────────────

export const CODES_USED_UP = "Too many wrong codes. Ask for a new code.";

export interface CodeAttempt {
  /** False once the tries for the outstanding codes are used up. */
  allowed: boolean;
  /** True exactly once, on the first try past the limit: burn the outstanding codes then. */
  ranOut: boolean;
}

/**
 * Counts a code check BEFORE it happens, so concurrent guesses can't slip
 * past the limit. Call clearCodeAttempts when a check succeeds.
 */
export async function codeAttempt(store: LockStore, email: string, purpose: string): Promise<CodeAttempt> {
  const n = await bump(store, `auth:code:${accountKey(email)}:${purpose}`, CODES.windowMs);
  return { allowed: n <= CODES.tries, ranOut: n === CODES.tries + 1 };
}

/** On success, and whenever a new code is issued: the new code gets all its tries. */
export async function clearCodeAttempts(store: LockStore, email: string, purpose: string): Promise<void> {
  await store.del(`auth:code:${accountKey(email)}:${purpose}`);
}

// ─── Reset emails ─────────────────────────────────────────────────────────────

/**
 * May another reset email go to this address? A request over this address's
 * own allowance doesn't count against the total, so a stranger can't use up
 * the owner's.
 */
export async function resetRequestAllowed(store: LockStore, email: string, ip: string): Promise<boolean> {
  const a = accountKey(email);
  const here = await bump(store, `auth:resetreq:${a}:${ip}`, 3_600_000);
  if (here > RESET_REQUESTS.perAddress) return false;
  const hour = await bump(store, `auth:resetreq:${a}:hour`, 3_600_000);
  if (hour > RESET_REQUESTS.perHour) return false;
  const day = await bump(store, `auth:resetreq:${a}:day`, 24 * 3_600_000);
  return day <= RESET_REQUESTS.perDay;
}

// ─── In-memory store (tests, and a single process without Redis) ─────────────

export class MemoryLockStore implements LockStore {
  private readonly data = new Map<string, { value: string; expiresAt: number | null }>();
  constructor(private readonly now: () => number = Date.now) {}

  private live(key: string) {
    const e = this.data.get(key);
    if (e && e.expiresAt !== null && e.expiresAt <= this.now()) { this.data.delete(key); return undefined; }
    return e;
  }
  async incr(key: string) {
    const e = this.live(key);
    const value = String(Number(e?.value ?? 0) + 1);
    this.data.set(key, { value, expiresAt: e?.expiresAt ?? null });
    return Number(value);
  }
  async pexpire(key: string, ms: number) {
    const e = this.live(key);
    if (!e) return 0;
    e.expiresAt = this.now() + ms;
    return 1;
  }
  async pttl(key: string) {
    const e = this.live(key);
    if (!e) return -2;
    return e.expiresAt === null ? -1 : e.expiresAt - this.now();
  }
  async get(key: string) { return this.live(key)?.value ?? null; }
  async set(key: string, value: string, _mode: "PX", ms: number) {
    this.data.set(key, { value, expiresAt: this.now() + ms });
    return "OK";
  }
  async del(...keys: string[]) {
    let n = 0;
    for (const k of keys) if (this.data.delete(k)) n++;
    return n;
  }
}
