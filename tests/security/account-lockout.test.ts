/**
 * Step 7: a stranger who knows your email can't lock you out, and you can
 * always reset your password. Runs on the in-memory store always, and on a
 * real Redis too when RATE_LIMIT_TEST_REDIS_URL or REDIS_URL is set.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Redis } from "ioredis";
import {
  MemoryLockStore, type LockStore, SIGN_IN, CODES, RESET_REQUESTS, CODES_USED_UP,
  signInWaitMs, recordSignInFailure, clearSignIn, clearAllSignIn, waitMessage,
  codeAttempt, clearCodeAttempts, resetRequestAllowed,
} from "../../apps/api/src/modules/auth/lockout.js";

const OWNER = "203.0.113.7";
const STRANGER = "198.51.100.9";
const OTHER = "192.0.2.44";
let run = 0;
/** A fresh email per test, so a shared Redis never carries state between them. */
const fresh = () => `owner-${Date.now()}-${run++}@example.test`;

async function missTimes(store: LockStore, email: string, ip: string, n: number) {
  let last = { fails: 0, accountFails: 0, waitMs: 0 };
  for (let i = 0; i < n; i++) last = await recordSignInFailure(store, email, ip);
  return last;
}

function scenarios(name: string, makeStore: () => LockStore) {
  describe(`account lockout rules (${name})`, () => {
    it("a stranger's misses slow down only the stranger's address", async () => {
      const store = makeStore();
      const email = fresh();
      const r = await missTimes(store, email, STRANGER, 10);
      expect(r.waitMs).toBeGreaterThan(0);
      expect(await signInWaitMs(store, email, STRANGER)).toBeGreaterThan(0);
      // The owner, somewhere else, is not slowed down at all...
      expect(await signInWaitMs(store, email, OWNER)).toBe(0);
      // ...and still gets every free try.
      const owner = await missTimes(store, email, OWNER, SIGN_IN.freeTries - 1);
      expect(owner.waitMs).toBe(0);
      expect(await signInWaitMs(store, email, OWNER)).toBe(0);
      // Both runs count toward the account-wide total that raises an alert.
      expect(owner.accountFails).toBe(10 + SIGN_IN.freeTries - 1);
    });

    it("the first four misses are free; the fifth makes that address wait", async () => {
      const store = makeStore();
      const email = fresh();
      expect((await missTimes(store, email, STRANGER, 4)).waitMs).toBe(0);
      expect(await signInWaitMs(store, email, STRANGER)).toBe(0);
      expect((await recordSignInFailure(store, email, STRANGER)).waitMs).toBe(SIGN_IN.firstLockMs);
      const left = await signInWaitMs(store, email, STRANGER);
      expect(left).toBeGreaterThan(SIGN_IN.firstLockMs - 5_000);
      expect(waitMessage(left)).toBe("Too many wrong passwords from this network. Try again in 15 minutes, or reset your password.");
    });

    it("unknown emails are counted and answered exactly like real ones", async () => {
      // The rules never look the account up, so a real and a made-up email
      // give the same results, try for try.
      const store = makeStore();
      const real = fresh();
      const unknown = `nobody-${Date.now()}@example.test`;
      for (let i = 0; i < 7; i++) {
        const a = await recordSignInFailure(store, real, STRANGER);
        const b = await recordSignInFailure(store, unknown, STRANGER);
        expect({ fails: b.fails, accountFails: b.accountFails, waitMs: b.waitMs })
          .toEqual({ fails: a.fails, accountFails: a.accountFails, waitMs: a.waitMs });
      }
    });

    it("a good password forgets that address's misses", async () => {
      const store = makeStore();
      const email = fresh();
      await missTimes(store, email, OWNER, 5);
      expect(await signInWaitMs(store, email, OWNER)).toBeGreaterThan(0);
      await clearSignIn(store, email, OWNER);
      expect(await signInWaitMs(store, email, OWNER)).toBe(0);
    });

    it("a password reset clears every address's slowdown on the account", async () => {
      const store = makeStore();
      const email = fresh();
      await missTimes(store, email, OWNER, 6);
      await missTimes(store, email, STRANGER, 6);
      await clearAllSignIn(store, email);
      expect(await signInWaitMs(store, email, OWNER)).toBe(0);
      expect(await signInWaitMs(store, email, STRANGER)).toBe(0);
      // The count starts again from zero, too.
      expect((await recordSignInFailure(store, email, STRANGER)).fails).toBe(1);
    });

    it("wrong passwords never use up the tries for a reset code", async () => {
      const store = makeStore();
      const email = fresh();
      await missTimes(store, email, STRANGER, 12);
      expect((await codeAttempt(store, email, "password_reset")).allowed).toBe(true);
    });

    it("a code gets five tries; the sixth uses the codes up once; a new code starts fresh", async () => {
      const store = makeStore();
      const email = fresh();
      for (let i = 0; i < CODES.tries; i++) {
        expect(await codeAttempt(store, email, "password_reset")).toEqual({ allowed: true, ranOut: false });
      }
      expect(await codeAttempt(store, email, "password_reset")).toEqual({ allowed: false, ranOut: true });
      expect(await codeAttempt(store, email, "password_reset")).toEqual({ allowed: false, ranOut: false });
      // Email checks are a separate count.
      expect((await codeAttempt(store, email, "verify_email")).allowed).toBe(true);
      // The owner asks for a new code: it gets all its tries.
      await clearCodeAttempts(store, email, "password_reset");
      expect((await codeAttempt(store, email, "password_reset")).allowed).toBe(true);
      expect(CODES_USED_UP).toMatch(/Ask for a new code/);
    });

    it("a stranger asking for resets can't use up the owner's", async () => {
      const store = makeStore();
      const email = fresh();
      const stranger = [];
      for (let i = 0; i < 6; i++) stranger.push(await resetRequestAllowed(store, email, STRANGER));
      expect(stranger).toEqual([true, true, true, false, false, false]);
      // The stranger's refused requests didn't count: the owner still gets theirs.
      expect(await resetRequestAllowed(store, email, OWNER)).toBe(true);
    });

    it("reset emails to one account are capped per hour across addresses", async () => {
      const store = makeStore();
      const email = fresh();
      const results = [];
      for (const ip of [STRANGER, OTHER, OWNER]) {
        for (let i = 0; i < RESET_REQUESTS.perAddress; i++) results.push(await resetRequestAllowed(store, email, ip));
      }
      expect(results.filter(Boolean)).toHaveLength(RESET_REQUESTS.perHour);
    });
  });
}

scenarios("in memory", () => new MemoryLockStore());

describe("account lockout rules over time (in memory)", () => {
  function clock() {
    let t = 1_700_000_000_000;
    return { now: () => t, advance: (ms: number) => { t += ms; } };
  }

  it("the wait doubles with each further miss and never passes a day", async () => {
    const c = clock();
    const store = new MemoryLockStore(c.now);
    const email = fresh();
    const waits = [];
    for (let i = 0; i < 14; i++) waits.push((await recordSignInFailure(store, email, STRANGER)).waitMs);
    const m = 60_000;
    expect(waits.slice(0, 7)).toEqual([0, 0, 0, 0, 15 * m, 30 * m, 60 * m]);
    expect(Math.max(...waits)).toBe(SIGN_IN.maxLockMs);
  });

  it("when the wait is over, that address can try again", async () => {
    const c = clock();
    const store = new MemoryLockStore(c.now);
    const email = fresh();
    await missTimes(store, email, STRANGER, 5);
    c.advance(SIGN_IN.firstLockMs - 1_000);
    expect(await signInWaitMs(store, email, STRANGER)).toBe(1_000);
    c.advance(1_000);
    expect(await signInWaitMs(store, email, STRANGER)).toBe(0);
    // The run of misses is still remembered: the next miss waits longer.
    expect((await recordSignInFailure(store, email, STRANGER)).waitMs).toBe(2 * SIGN_IN.firstLockMs);
  });

  it("misses are forgotten a day after the last one", async () => {
    const c = clock();
    const store = new MemoryLockStore(c.now);
    const email = fresh();
    await missTimes(store, email, STRANGER, 3);
    c.advance(SIGN_IN.memoryMs);
    expect((await recordSignInFailure(store, email, STRANGER)).fails).toBe(1);
  });

  it("waiting an hour gives no new guesses at the same code", async () => {
    const c = clock();
    const store = new MemoryLockStore(c.now);
    const email = fresh();
    for (let i = 0; i < CODES.tries; i++) await codeAttempt(store, email, "verify_email");
    c.advance(3_600_000);
    expect((await codeAttempt(store, email, "verify_email")).allowed).toBe(false);
  });

  it("the per-address reset allowance comes back after an hour", async () => {
    const c = clock();
    const store = new MemoryLockStore(c.now);
    const email = fresh();
    for (let i = 0; i < 3; i++) await resetRequestAllowed(store, email, OWNER);
    expect(await resetRequestAllowed(store, email, OWNER)).toBe(false);
    c.advance(3_600_000);
    expect(await resetRequestAllowed(store, email, OWNER)).toBe(true);
  });
});

const URL = process.env.RATE_LIMIT_TEST_REDIS_URL ?? process.env.REDIS_URL ?? "";
let redis: Redis | undefined;
beforeAll(() => {
  if (URL) redis = new Redis(URL);
  else if (process.env.REQUIRE_REDIS_TESTS === "true") throw new Error("REQUIRE_REDIS_TESTS is set but no REDIS_URL was given");
});
afterAll(async () => { await redis?.quit(); });

if (URL) scenarios("Redis", () => redis!);
