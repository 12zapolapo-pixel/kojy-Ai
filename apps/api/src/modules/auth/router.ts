/**
 * Auth Module Router
 *
 * OWNERSHIP: apps/api/src/modules/auth
 * LAYER: API — authentication and session management
 *
 * PROCEDURES:
 * - auth.register   — creates user + org, sends verification email
 * - auth.login      — validates credentials, creates session, returns sessionId in response body
 * - auth.logout     — destroys session
 * - auth.me         — returns current user context
 * - auth.refresh    — extends session expiry
 * - auth.changePass — requires current password, rotates session
 * - auth.verifyOtp  — verifies email OTP, activates account
 *
 * SECURITY:
 * - Passwords hashed with bcrypt (12 rounds)
 * - Failed logins increment failedLoginCount (a statistic; it locks nothing)
 * - 5 wrong passwords from one address slow down THAT address only (lockout.ts)
 * - All failures emit SecurityEvent (category: "auth")
 * - Session ID is cryptographically random (not derived from user data)
 * - SESSION MODEL (current, as implemented): the session ID is returned as a
 *   plain string in the JSON response body (see `login` below) and the
 *   client is expected to send it back via `Authorization: Bearer <sessionId>`.
 *   There is NO HttpOnly cookie set anywhere in this file today — an earlier
 *   version of this doc described a cookie-based model that was never
 *   actually implemented here (it exists as a separate, still-unwired
 *   capability elsewhere). Do not assume cookie semantics (browser-managed
 *   attachment, XSS opacity, etc.) apply to this session token — it is
 *   handled exactly like any other bearer credential a client must store
 *   and attach itself. If/when an HttpOnly cookie is implemented for this
 *   flow, an Origin check must land on the WebSocket gateway in the same
 *   change (see docs/bugs — WS Origin validation), or a cross-site
 *   WebSocket hijacking hole opens up the moment the cookie exists.
 *
 * BRUTE FORCE PROTECTION:
 * - Per-IP rate limit: 10 attempts/min via RATE_LIMITS.AUTH_LOGIN, layered on
 *   top of (not a replacement for) per-account lockout (enforced directly in
 *   the `login` procedure below, not in shared middleware)
 * - Per account + address: 5 failures → that address waits 15min, doubling.
 *   Other addresses (the owner's) are unaffected, so a stranger who knows
 *   your email can't lock you out. Unknown emails are counted and answered
 *   exactly the same way.
 * - Codes have their own limit: 5 tries per code, then it's used up and a new
 *   one is needed. Sign-in slowdowns never block a password reset, and a
 *   reset clears them.
 */

import { z }           from "zod";
import { eq, and, ne, gt, sql } from "drizzle-orm";
import { createHash } from "node:crypto";
import { encryptApiKey, decryptApiKey } from "@kojyai/shared/crypto";
import { checkTotp, hashRecovery, isRecoveryShape, newRecoveryCodes, newTotpSecret, otpauthUrl } from "./totp.js";
import bcrypt          from "bcryptjs";
import { nanoid }      from "nanoid";
import { TRPCError }   from "@trpc/server";
import { router, publicProc, protectedProc } from "../../trpc.js";
import { PASSWORD_MAX, passwordProblem } from "./passwordPolicy.js";
import { schema }      from "../../db/client.js"; // FIX-2: schema re-exported from client.ts
import { createLogger } from "../../utils/logger.js";
import { getRedis } from "../../utils/redis.js";
import { checkRateLimit, RATE_LIMITS, lookupIpIntelligence } from "@kojyai/security";
import { emitSecurityEvent } from "../../events/security.js";
import { emitAuditLog } from "../../events/audit.js";
import { issueCode, deliverCode, type CodePurpose } from "./codes.js";
import { emailReady } from "@kojyai/shared/email";
import {
  signInWaitMs, recordSignInFailure, clearSignIn, clearAllSignIn, waitMessage, SIGN_IN,
  codeAttempt, clearCodeAttempts, CODES_USED_UP, resetRequestAllowed,
  MemoryLockStore, type LockStore,
} from "./lockout.js";
import { PLAN_LIMITS } from "@kojyai/shared/constants";
import type { Database } from "@kojyai/db";

const log = createLogger("auth-module");

const SESSION_EXPIRY_DAYS = 7;
/** A session the owner asked to keep on this device ("Remember me"). */
const REMEMBER_DAYS = 30;

// SECURITY FIX (M-06): login used to return instantly when the email didn't
// exist (no bcrypt) but spend ~350ms in a real bcrypt.compare when it did —
// so response latency alone revealed which emails are registered, defeating
// the deliberately-generic "Invalid email or password" message. The
// not-found path now compares against this throwaway hash so both paths pay
// the same cost. It is a real cost-12 hash (matching production hashes, see
// bcrypt.hash(password, 12) below) of a random value nobody knows — it can
// never validate a real password. Do NOT lower its cost factor: the whole
// point is that it costs the same as a real comparison.
const DUMMY_BCRYPT_HASH = "$2a$12$mfTjfQ5KEG8J57kH3YHCb.IeP3gHbcwawRru3Nybn0ZLBvueazuFq";

// ─── Input Schemas ────────────────────────────────────────────────────────────

/** Security plan S1: every NEW password (sign-up, reset, change) meets passwordPolicy. */
const newPassword = z.string().max(PASSWORD_MAX).superRefine((v, ctx) => {
  const problem = passwordProblem(v);
  if (problem) ctx.addIssue({ code: z.ZodIssueCode.custom, message: problem });
});

const RegisterInput = z.object({
  email:    z.string().email().max(255),
  username: z.string().min(3).max(100).regex(/^[a-zA-Z0-9_-]+$/, "Alphanumeric, dashes, underscores only"),
  password: newPassword,
  // Blank from the form = not given (falls back to the username).
  orgName:  z.string().trim().max(100).optional().transform((v) => (v ? v : undefined)).pipe(z.string().min(2).optional()),
});

const LoginInput = z.object({
  email:    z.string().email(),
  password: z.string().min(1).max(128),
  /** "Remember me on this device": the session lasts REMEMBER_DAYS instead of SESSION_EXPIRY_DAYS. */
  remember: z.boolean().optional(),
  /** Step 41: the 6-digit code from the authenticator app, or a recovery code, for accounts with two-step sign-in. */
  code:     z.string().trim().max(20).optional(),
});

const ChangePassInput = z.object({
  currentPassword: z.string().min(1),
  newPassword:     newPassword,
});

const VerifyOtpInput = z.object({
  email:   z.string().email(),
  code:    z.string().length(6),
  purpose: z.enum(["verify_email", "password_reset", "mfa"]),   // strict enum — no free strings
});

// ─── Code helpers ─────────────────────────────────────────────────────────────

/** Without Redis (a single-process install) the limits live in this process. */
const memoryLocks = new MemoryLockStore();
function lockStore(): LockStore { return getRedis() ?? memoryLocks; }

/** Marks every outstanding code of this kind used: an older code must not stay live. */
async function burnCodes(db: Database, userId: number, purpose: string): Promise<void> {
  await db
    .update(schema.otpCodes)
    .set({ used: true })
    .where(and(
      eq(schema.otpCodes.userId, userId),
      eq(schema.otpCodes.purpose, purpose),
      eq(schema.otpCodes.used, false),
    ));
}

/** Throws once this account's code tries are used up (see lockout.ts). */
async function checkCodeTries(db: Database, ip: string, email: string, purpose: string, userId: number | undefined): Promise<void> {
  const attempt = await codeAttempt(lockStore(), email, purpose);
  if (attempt.allowed) return;
  if (attempt.ranOut && userId !== undefined) {
    await burnCodes(db, userId, purpose);
    await emitSecurityEvent(db, {
      orgId: null, severity: "medium", category: "auth", actorId: userId, ip,
      payload: { reason: "codes_used_up", purpose },
    });
  }
  throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: CODES_USED_UP });
}

/** A new code replaces the older ones and gets all its tries. */
async function newCode(db: Database, userId: number, email: string, purpose: CodePurpose): Promise<string> {
  await burnCodes(db, userId, purpose);
  await clearCodeAttempts(lockStore(), email, purpose);
  return issueCode(db, userId, purpose);
}

// ─── Router ───────────────────────────────────────────────────────────────────

/**
 * Step 38: a session for a user who just proved who they are (created the
 * server's owner account, or entered their email code), so they're signed
 * in right away instead of typing their password again.
 */
async function openSession(ctx: { db: any; ip: string; req: { headers: Headers } }, userId: number) {
  const [user] = await ctx.db.select().from(schema.users).where(eq(schema.users.id, userId)).limit(1);
  if (!user || user.status !== "active") return null;
  const sessionId = nanoid(128);
  const expiresAt = new Date(Date.now() + SESSION_EXPIRY_DAYS * 24 * 3600 * 1000);
  await ctx.db.insert(schema.sessions).values({ id: sessionId, userId, expiresAt, ip: ctx.ip, userAgent: ctx.req.headers.get("user-agent") ?? "" });
  await ctx.db.update(schema.users).set({ lastLoginAt: new Date(), lastLoginIp: ctx.ip }).where(eq(schema.users.id, userId));
  return { sessionId, expiresAt: expiresAt.toISOString(), user: { id: user.uuid, email: user.email, username: user.username, role: user.role, tier: user.tier } };
}

/** Step 41: checks a 6-digit code (each one works once) or uses up a recovery code. */
async function secondStepOk(db: any, user: { id: number; totpSecret: string | null; totpLastStep: number | null; recoveryCodes: string[] }, code: string): Promise<boolean> {
  if (isRecoveryShape(code)) {
    const h = hashRecovery(code.includes("-") ? code : `${code.slice(0, 4)}-${code.slice(4)}`);
    if (!user.recoveryCodes.includes(h)) return false;
    await db.update(schema.users).set({ recoveryCodes: user.recoveryCodes.filter((x) => x !== h) }).where(eq(schema.users.id, user.id));
    return true;
  }
  if (!user.totpSecret) return false;
  const step = checkTotp(decryptApiKey(user.totpSecret), code);
  if (step === null || (user.totpLastStep !== null && step <= user.totpLastStep)) return false;
  await db.update(schema.users).set({ totpLastStep: step }).where(eq(schema.users.id, user.id));
  return true;
}

const ACTIVITY: Record<string, string> = {
  "auth.login": "Signed in",
  "auth.two_factor_on": "Turned on two-step sign-in",
  "auth.two_factor_off": "Turned off two-step sign-in",
  "auth.signed_out_others": "Signed out other devices",
};
/** "team.projects.saveFile" → "Projects: save file". */
export function activityWords(action: string): string {
  if (ACTIVITY[action]) return ACTIVITY[action];
  const parts = action.replace(/^(team|trpc)\./, "").split(".");
  const verb = (parts.pop() ?? "").replace(/_/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
  const where = parts.join(" ");
  return where ? `${where[0]!.toUpperCase()}${where.slice(1)}: ${verb}` : verb[0] ? verb[0].toUpperCase() + verb.slice(1) : action;
}

/** A device's id for the devices list: never the session id itself. */
const deviceId = (sessionId: string): string => createHash("sha256").update(sessionId).digest("hex").slice(0, 16);

/** "Chrome on Windows" from a user agent. */
export function deviceName(ua: string | null): string {
  if (!ua) return "Unknown device";
  const browser = /Edg\//.test(ua) ? "Edge" : /OPR\/|Opera/.test(ua) ? "Opera" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : /node|curl|undici/i.test(ua) ? "A script" : "A browser";
  const os = /iPhone|iPad/.test(ua) ? "iPhone/iPad" : /Android/.test(ua) ? "Android" : /Windows/.test(ua) ? "Windows" : /Mac OS X|Macintosh/.test(ua) ? "Mac" : /Linux/.test(ua) ? "Linux" : "";
  return os ? `${browser} on ${os}` : browser;
}

export const authRouter = router({

  // ── Register ───────────────────────────────────────────────────────────────

  /** What the sign-in page needs to know before anyone types: may people sign up here, and can codes be emailed? */
  serverInfo: publicProc.query(async ({ ctx }) => {
    if (process.env.SIGNUPS === "open") return { signupsOpen: true, email: emailReady() };
    // Closed, except for the very first account (the server's owner).
    const [anyone] = await ctx.db.select({ id: schema.users.id }).from(schema.users).limit(1);
    return { signupsOpen: !anyone, email: emailReady() };
  }),

  register: publicProc
    .input(RegisterInput)
    .mutation(async ({ input, ctx }) => {
      const { email, username, password, orgName } = input;
      const weak = passwordProblem(password, { email, username });
      if (weak) throw new TRPCError({ code: "BAD_REQUEST", message: weak });

      // SECURITY FIX (C-12): dedicated register throttle — RATE_LIMITS.AUTH_REGISTER
      // already existed, built and correct, and was never called anywhere.
      const regLimit = await checkRateLimit(getRedis(), ctx.ip, RATE_LIMITS.AUTH_REGISTER);
      if (!regLimit.allowed) {
        throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: "Too many registration attempts. Please try again later." });
      }

      // Check email uniqueness
      const [existing] = await ctx.db
        .select({ id: schema.users.id })
        .from(schema.users)
        .where(eq(schema.users.email, email.toLowerCase()))
        .limit(1);

      if (existing) {
        throw new TRPCError({ code: "CONFLICT", message: "Email already registered." });
      }

      // Check username uniqueness
      const [existingUsername] = await ctx.db
        .select({ id: schema.users.id })
        .from(schema.users)
        .where(eq(schema.users.username, username.toLowerCase()))
        .limit(1);

      if (existingUsername) {
        throw new TRPCError({ code: "CONFLICT", message: "Username already taken." });
      }

      const passwordHash = await bcrypt.hash(password, 12);
      const newUuid = () => nanoid(36).replace(/[^a-z0-9-]/gi, "-").slice(0, 36);
      // Billing off = every feature unlocked, so everyone gets the dev plan.
      const plan = process.env.BILLING_DISABLED === "true" ? "dev" as const : "free" as const;
      const displayOrgName = orgName?.trim() || username;

      // One transaction: a failure part-way (e.g. a taken org slug) used to
      // leave a user without an org who could never register again.
      const result = await ctx.db.transaction(async (tx) => {
        // The very first account is the server's owner: active right away
        // (there may be no email set up yet) and superadmin. After that,
        // sign-ups are closed unless SIGNUPS=open.
        // Serialize registrations so two simultaneous first sign-ups can't
        // both become the owner.
        await tx.execute(sql`SELECT pg_advisory_xact_lock(727001)`);
        const [counted] = await tx
          .select({ userCount: sql<number>`COUNT(*)`.mapWith(Number) })
          .from(schema.users);
        const isOwner = (counted?.userCount ?? 0) === 0;
        if (!isOwner && process.env.SIGNUPS !== "open") {
          throw new TRPCError({ code: "FORBIDDEN", message: "Sign-ups are closed on this server." });
        }

        const [createdUser] = await tx
          .insert(schema.users)
          .values({
            uuid:         newUuid(),
            email:        email.toLowerCase(),
            username:     username.toLowerCase(),
            displayName:  username,
            passwordHash,
            role:         isOwner ? "superadmin" : "user",
            status:       isOwner ? "active" : "pending_verification",
            tier:         plan,
            isDev:        isOwner,
          })
          .returning({ id: schema.users.id });
        const userId = createdUser!.id;

        // Org slugs are unique; two people can pick the same org name, so
        // add a short suffix when the plain slug is taken.
        const baseSlug = displayOrgName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 80) || "org";
        const [taken] = await tx.select({ id: schema.organizations.id }).from(schema.organizations)
          .where(eq(schema.organizations.slug, baseSlug)).limit(1);
        const orgSlug = taken ? `${baseSlug}-${nanoid(6).toLowerCase().replace(/[^a-z0-9]/g, "x")}` : baseSlug;

        const [createdOrg] = await tx
          .insert(schema.organizations)
          .values({
            uuid:     newUuid(),
            ownerId:  userId,
            name:     displayOrgName,
            slug:     orgSlug,
            plan,
            status:   "active",
            botQuota: PLAN_LIMITS[plan].maxBots,
          })
          .returning({ id: schema.organizations.id });
        const orgId = createdOrg!.id;

        await tx.insert(schema.orgMembers).values({ orgId, userId, role: "admin" });

        // Step 40: teams that invited this email before the account existed.
        const invites = await tx.select().from(schema.teamInvites)
          .where(eq(schema.teamInvites.email, email.toLowerCase()));
        for (const inv of invites) {
          await tx.insert(schema.orgMembers)
            .values({ orgId: inv.orgId, userId, role: "user", teamRole: inv.teamRole, invitedBy: inv.invitedBy })
            .onConflictDoNothing();
        }
        if (invites.length) await tx.delete(schema.teamInvites).where(eq(schema.teamInvites.email, email.toLowerCase()));

        const now = new Date();
        const periodEnd = new Date(now);
        periodEnd.setFullYear(periodEnd.getFullYear() + 1);
        await tx.insert(schema.subscriptions).values({
          uuid:               newUuid(),
          orgId,
          plan,
          status:             "active",
          currentPeriodStart: now,
          currentPeriodEnd:   periodEnd,
          limits:             PLAN_LIMITS[plan],
        });

        return { userId, orgId, isOwner };
      });

      log.info({ userId: result.userId, orgId: result.orgId, owner: result.isOwner }, "User registered");

      if (result.isOwner) {
        return { success: true, verified: true, message: "Owner account created.", session: await openSession(ctx, result.userId) };
      }

      const code = await newCode(ctx.db, result.userId, email.toLowerCase(), "verify_email");
      await deliverCode("verify_email", email.toLowerCase(), code);
      return { success: true, verified: false, message: "Check your email for a 6-digit code to verify your account." };
    }),

  // ── Resend verification code ───────────────────────────────────────────────

  resendVerification: publicProc
    .input(z.object({ email: z.string().email() }))
    .mutation(async ({ input, ctx }) => {
      const GENERIC_OK = { success: true, message: "If that account is waiting for verification, a new code has been sent." };
      const email = input.email.toLowerCase();

      const limit = await checkRateLimit(getRedis(), `${ctx.ip}:resend`, RATE_LIMITS.AUTH_REGISTER);
      if (!limit.allowed) {
        throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: "Too many requests. Please try again later." });
      }

      const [user] = await ctx.db.select({ id: schema.users.id, status: schema.users.status })
        .from(schema.users).where(eq(schema.users.email, email)).limit(1);
      if (!user || user.status !== "pending_verification") return GENERIC_OK;

      const code = await newCode(ctx.db, user.id, email, "verify_email");
      await deliverCode("verify_email", email, code);
      return GENERIC_OK;
    }),

  // ── Login ──────────────────────────────────────────────────────────────────

  login: publicProc
    .input(LoginInput)
    .mutation(async ({ input, ctx }) => {
      const { email, password } = input;

      // SECURITY FIX (C-12): dedicated login throttle. This is layered on
      // top of — not a replacement for — the per-account lockout logic
      // below (which triggers on repeated failures for one specific
      // account). This one is IP-scoped and catches credential-stuffing
      // across many different accounts from the same source, which the
      // per-account lockout alone can't. RATE_LIMITS.AUTH_LOGIN already
      // existed, built and correct, and was never called anywhere — the
      // login endpoint had no dedicated brute-force protection beyond the
      // generic 30-req/min bucket shared with every other public endpoint.
      const loginLimit = await checkRateLimit(getRedis(), ctx.ip, RATE_LIMITS.AUTH_LOGIN);
      if (!loginLimit.allowed) {
        throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: "Too many login attempts. Please try again later." });
      }

      // Checked before the lookup so known and unknown emails answer the same.
      const locks = lockStore();
      const normEmail = email.toLowerCase();
      const waitMs = await signInWaitMs(locks, normEmail, ctx.ip);
      if (waitMs > 0) throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: waitMessage(waitMs) });

      const [user] = await ctx.db
        .select()
        .from(schema.users)
        .where(eq(schema.users.email, normEmail))
        .limit(1);

      // Generic error message — don't leak whether email exists
      const INVALID_CREDS = new TRPCError({
        code:    "UNAUTHORIZED",
        message: "Invalid email or password.",
      });

      if (!user) {
        // M-06: burn the same bcrypt time a real account would, so response
        // latency can't be used to enumerate registered emails.
        await bcrypt.compare(password, DUMMY_BCRYPT_HASH);
        // Counted like a real account, so the 6th try gets the same "wait" answer.
        const miss = await recordSignInFailure(locks, normEmail, ctx.ip);
        await emitSecurityEvent(ctx.db, {
          orgId:    null, // no user identified — genuinely no org context available
          severity: miss.waitMs > 0 ? "medium" : "low",
          category: "auth",
          actorId:  null,
          ip:       ctx.ip,
          payload:  { reason: "email_not_found", email, failCount: miss.fails },
        });
        throw INVALID_CREDS;
      }

      // (The old account-wide lock, users.lockedUntil, is no longer checked:
      // it let anyone who knew the email lock its owner out.)

      const validPassword = await bcrypt.compare(password, user.passwordHash);

      if (!validPassword) {
        const newFailCount = (user.failedLoginCount ?? 0) + 1;
        await ctx.db
          .update(schema.users)
          .set({ failedLoginCount: newFailCount })
          .where(eq(schema.users.id, user.id));
        const miss = await recordSignInFailure(locks, normEmail, ctx.ip);

        const [failedLoginMember] = await ctx.db
          .select({ orgId: schema.orgMembers.orgId })
          .from(schema.orgMembers)
          .where(eq(schema.orgMembers.userId, user.id))
          .limit(1);

        await emitSecurityEvent(ctx.db, {
          orgId:    failedLoginMember?.orgId ?? null,
          // Many misses from many addresses: someone is guessing. Flag it loudly
          // (the owner can still sign in; only the guessing addresses wait).
          severity: miss.accountFails >= SIGN_IN.alertAt ? "high" : miss.waitMs > 0 ? "medium" : "low",
          category: "auth",
          actorId:  user.id,
          ip:       ctx.ip,
          payload:  {
            reason: "invalid_password", failCount: newFailCount,
            fromThisAddress: miss.fails, fromAllAddresses: miss.accountFails,
            ...(miss.waitMs > 0 ? { addressWaitMinutes: Math.ceil(miss.waitMs / 60_000) } : {}),
          },
        });

        throw INVALID_CREDS;
      }

      // FIX-10: check ALL non-active statuses, not just suspended.
      // pending_verification and deleted accounts must never receive a session.
      // Generic message prevents account-enumeration via different error text.
      if (user.status !== "active") {
        throw new TRPCError({ code: "FORBIDDEN", message: "Account is not active. Contact support." });
      }

      // SECURITY FIX (H-21): lookupIpIntelligence() (packages/security) was
      // fully implemented — geolocation + VPN/Tor/proxy/hosting risk
      // scoring, Redis-cached — with its own header explicitly documenting
      // "Auth module (account takeover detection)" as an intended consumer,
      // yet had zero callers anywhere. Wired in here: flags (does not
      // block) a login from a high-risk IP that also differs from the
      // user's last known login IP — the actual account-takeover signal
      // (a VPN alone isn't suspicious; a VPN AND a location change from a
      // previously-seen IP is). Runs after password verification (so it
      // never leaks info pre-auth) and never blocks the login itself —
      // false positives here (someone legitimately traveling or switching
      // networks) shouldn't lock a real user out; this is a signal for the
      // security dashboard, not an access gate.
      const ipIntel = await lookupIpIntelligence(getRedis(), ctx.ip).catch(() => null);
      if (ipIntel && ipIntel.riskScore > 0.5 && user.lastLoginIp && user.lastLoginIp !== ctx.ip) {
        const [loginRiskMember] = await ctx.db
          .select({ orgId: schema.orgMembers.orgId })
          .from(schema.orgMembers)
          .where(eq(schema.orgMembers.userId, user.id))
          .limit(1);

        await emitSecurityEvent(ctx.db, {
          orgId:    loginRiskMember?.orgId ?? null,
          severity: "medium",
          category: "account_takeover",
          actorId:  user.id,
          ip:       ctx.ip,
          payload:  {
            reason: "high_risk_ip_location_change",
            riskScore: ipIntel.riskScore,
            isVpn: ipIntel.isVpn, isTor: ipIntel.isTor, isProxy: ipIntel.isProxy, isHosting: ipIntel.isHosting,
            previousIp: user.lastLoginIp, country: ipIntel.country,
          },
        });
      }

      // Step 41: two-step sign-in. Without a code the answer says one is needed
      // (the password was right); a wrong code counts like a wrong password.
      if (user.totpEnabledAt) {
        if (!input.code) return { twoFactor: true as const };
        if (!(await secondStepOk(ctx.db, user, input.code))) {
          await recordSignInFailure(locks, normEmail, ctx.ip);
          await emitSecurityEvent(ctx.db, { orgId: null, severity: "medium", category: "auth", actorId: user.id, ip: ctx.ip, payload: { reason: "invalid_second_step" } });
          throw new TRPCError({ code: "UNAUTHORIZED", message: "That code didn't work. Use the newest code from your authenticator app, or a recovery code." });
        }
      }

      // Create session
      const sessionId = nanoid(128);
      const expiresAt = new Date(Date.now() + (input.remember ? REMEMBER_DAYS : SESSION_EXPIRY_DAYS) * 24 * 3600 * 1000);

      await ctx.db.insert(schema.sessions).values({
        id:        sessionId,
        userId:    user.id,
        expiresAt,
        ip:        ctx.ip,
        userAgent: ctx.req.headers.get("user-agent") ?? "",
      });

      // Reset failed login count
      await clearSignIn(locks, normEmail, ctx.ip);
      await ctx.db
        .update(schema.users)
        .set({
          failedLoginCount: 0,
          lockedUntil:      null,
          lastLoginAt:      new Date(),
          lastLoginIp:      ctx.ip,
        })
        .where(eq(schema.users.id, user.id));

      log.info({ userId: user.id, ip: ctx.ip }, "User logged in");
      const [signInOrg] = await ctx.db
        .select({ orgId: schema.orgMembers.orgId })
        .from(schema.orgMembers)
        .where(eq(schema.orgMembers.userId, user.id))
        .limit(1);
      // Where each sign-in came from (address and browser), in the audit log.
      await emitAuditLog(ctx.db, {
        orgId: signInOrg?.orgId ?? null, actorId: user.id, actorType: "user",
        action: "auth.login", resourceType: "user", resourceId: user.uuid,
        afterState: { remember: input.remember === true },
        ip: ctx.ip, userAgent: ctx.req.headers.get("user-agent"),
      });

      return {
        sessionId,
        expiresAt: expiresAt.toISOString(),
        user: {
          id:       user.uuid,
          email:    user.email,
          username: user.username,
          role:     user.role,
          tier:     user.tier,
        },
      };
    }),

  // ── Logout ─────────────────────────────────────────────────────────────────

  logout: protectedProc
    .mutation(async ({ ctx }) => {
      await ctx.db
        .delete(schema.sessions)
        .where(eq(schema.sessions.id, ctx.session.id));

      log.info({ userId: ctx.user.id }, "User logged out");
      return { success: true };
    }),

  // ── Me ─────────────────────────────────────────────────────────────────────

  me: protectedProc
    .query(async ({ ctx }) => {
      const [user] = await ctx.db
        .select({
          id:          schema.users.uuid,
          email:       schema.users.email,
          username:    schema.users.username,
          displayName: schema.users.displayName,
          avatarUrl:   schema.users.avatarUrl,
          role:        schema.users.role,
          tier:        schema.users.tier,
          locale:      schema.users.locale,
          timezone:    schema.users.timezone,
          walletBalance: schema.users.walletBalance,
        })
        .from(schema.users)
        .where(eq(schema.users.id, ctx.user.id))
        .limit(1);

      if (!user) throw new TRPCError({ code: "NOT_FOUND", message: "User not found." });
      return user;
    }),

  // ── Verify OTP ─────────────────────────────────────────────────────────────

  verifyOtp: publicProc
    .input(VerifyOtpInput)
    .mutation(async ({ input, ctx }) => {
      const { email, code, purpose } = input;
      const normEmail = email.toLowerCase();

      const [user] = await ctx.db
        .select({ id: schema.users.id, status: schema.users.status })
        .from(schema.users)
        .where(eq(schema.users.email, normEmail))
        .limit(1);

      // ── Code guessing protection ──────────────────────────────────────────
      // 5 tries per code (counted before checking, so parallel guesses can't
      // slip past), then the outstanding codes are used up and a new one is
      // needed. Unknown emails are counted and answered the same way. This is
      // separate from sign-in: wrong passwords never block a code.
      await checkCodeTries(ctx.db, ctx.ip, normEmail, purpose, user?.id);

      // Same answer as a wrong code: "User not found" told strangers which
      // emails have accounts.
      const INVALID_CODE = new TRPCError({ code: "BAD_REQUEST", message: "Invalid or expired code." });
      if (!user) throw INVALID_CODE;

      const [otp] = await ctx.db
        .select()
        .from(schema.otpCodes)
        .where(
          and(
            eq(schema.otpCodes.userId, user.id),
            eq(schema.otpCodes.code, code),
            eq(schema.otpCodes.purpose, purpose),
            eq(schema.otpCodes.used, false),
          ),
        )
        .limit(1);

      if (!otp || otp.expiresAt < new Date()) throw INVALID_CODE;

      await clearCodeAttempts(lockStore(), normEmail, purpose);

      // Mark used + activate user
      await ctx.db
        .update(schema.otpCodes)
        .set({ used: true })
        .where(eq(schema.otpCodes.id, otp.id));

      if (purpose === "verify_email" && user.status === "pending_verification") {
        await ctx.db
          .update(schema.users)
          .set({ status: "active" })
          .where(eq(schema.users.id, user.id));
      }

      // Step 38: a confirmed email signs the person in.
      return { success: true, session: purpose === "verify_email" ? await openSession(ctx, user.id) : null };
    }),

  // ── Request Password Reset ────────────────────────────────────────────────

  requestPasswordReset: publicProc
    .input(z.object({ email: z.string().email() }))
    .mutation(async ({ input, ctx }) => {
      const { email } = input;

      // Always return the same response — don't leak whether email exists
      const GENERIC_OK = { success: true, message: "If that email is registered, a reset link has been sent." };

      const normEmail = email.toLowerCase();

      // Limited per address (3 an hour) and in total (6 an hour, 20 a day).
      // This used to be 3 an hour per email from anywhere, so a stranger could
      // use up the owner's resets. Counted before the lookup: unknown emails
      // behave the same.
      if (!(await resetRequestAllowed(lockStore(), normEmail, ctx.ip))) return GENERIC_OK;

      const [user] = await ctx.db
        .select({ id: schema.users.id, status: schema.users.status })
        .from(schema.users)
        .where(eq(schema.users.email, normEmail))
        .limit(1);

      if (!user || user.status === "suspended") return GENERIC_OK;

      // One live reset code at a time, with fresh tries.
      const code = await newCode(ctx.db, user.id, normEmail, "password_reset");
      // The code travels in the reset link's query string; consuming it needs
      // the resetPassword mutation, so a mail scanner merely opening the link
      // can't burn it.
      await deliverCode("password_reset", email.toLowerCase(), code, { db: ctx.db, userId: user.id });

      log.info({ userId: user.id }, "Password reset requested");
      return GENERIC_OK;
    }),

  // ── Reset Password ─────────────────────────────────────────────────────────

  resetPassword: publicProc
    .input(z.object({
      email:       z.string().email(),
      code:        z.string().length(6),
      newPassword: newPassword,
    }))
    .mutation(async ({ input, ctx }) => {
      const { email, code, newPassword } = input;

      const normEmail = email.toLowerCase();
      const [user] = await ctx.db
        .select({ id: schema.users.id })
        .from(schema.users)
        .where(eq(schema.users.email, normEmail))
        .limit(1);

      // Reset codes have their own limit; wrong passwords never block a reset
      // (that let a stranger keep the owner out of both).
      await checkCodeTries(ctx.db, ctx.ip, normEmail, "password_reset", user?.id);

      // SECURITY FIX: this was NOT_FOUND while a wrong code is BAD_REQUEST — the
      // differing error CODE told an attacker which emails are registered even
      // though the message text was identical. Same code and message for both.
      const INVALID_RESET = new TRPCError({ code: "BAD_REQUEST", message: "Invalid or expired reset code." });
      if (!user) throw INVALID_RESET;

      // Verify OTP
      const [otp] = await ctx.db
        .select()
        .from(schema.otpCodes)
        .where(
          and(
            eq(schema.otpCodes.userId, user.id),
            eq(schema.otpCodes.code, code),
            eq(schema.otpCodes.purpose, "password_reset"),
            eq(schema.otpCodes.used, false),
          ),
        )
        .limit(1);

      if (!otp || otp.expiresAt < new Date()) throw INVALID_RESET;

      // SECURITY FIX: claim the code ATOMICALLY. This used to be a plain
      // "UPDATE ... SET used = true WHERE id = ?" after a separate SELECT, so two
      // concurrent requests carrying the same code both passed the SELECT and
      // both went on to reset the password — single-use wasn't actually enforced.
      // The `used = false` in the WHERE means exactly one request can flip it.
      const claimed = await ctx.db
        .update(schema.otpCodes)
        .set({ used: true })
        .where(and(eq(schema.otpCodes.id, otp.id), eq(schema.otpCodes.used, false)))
        .returning({ id: schema.otpCodes.id });

      if (claimed.length !== 1) throw INVALID_RESET;

      // Hash and save new password
      const newHash = await bcrypt.hash(newPassword, 12);
      await ctx.db
        .update(schema.users)
        .set({ passwordHash: newHash, failedLoginCount: 0, lockedUntil: null })
        .where(eq(schema.users.id, user.id));

      // Burn any OTHER outstanding reset codes — after a successful reset an
      // older emailed code must not still work.
      await burnCodes(ctx.db, user.id, "password_reset");
      // The owner just proved who they are: forget every sign-in slowdown
      // and code try on the account.
      await clearAllSignIn(lockStore(), normEmail);
      await clearCodeAttempts(lockStore(), normEmail, "password_reset");

      // Invalidate ALL existing sessions — security best practice after reset
      await ctx.db
        .delete(schema.sessions)
        .where(eq(schema.sessions.userId, user.id));

      log.info({ userId: user.id }, "Password reset successful — all sessions invalidated");
      await emitAuditLog(ctx.db, {
        actorId: user.id, actorType: "user", action: "auth.password_reset", resourceType: "user", resourceId: String(user.id),
        ip: ctx.ip, userAgent: ctx.req.headers.get("user-agent"),
      });
      return { success: true, message: "Password reset. Please log in with your new password." };
    }),

  // ── Switch Active Org ─────────────────────────────────────────────────────

  switchOrg: protectedProc
    .input(z.object({ orgId: z.string() }))
    .mutation(async ({ input, ctx }) => {
      // Confirm the user is actually a member of this org
      const orgIdNum = parseInt(input.orgId, 10);
      if (!Number.isInteger(orgIdNum) || orgIdNum <= 0) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Invalid org ID." });
      }

      const [member] = await ctx.db
        .select({ orgId: schema.orgMembers.orgId })
        .from(schema.orgMembers)
        .where(
          and(
            eq(schema.orgMembers.userId, ctx.user.id),
            eq(schema.orgMembers.orgId, orgIdNum),
          ),
        )
        .limit(1);

      if (!member) {
        throw new TRPCError({ code: "FORBIDDEN", message: "You are not a member of this organization." });
      }

      // Persist the active org on the session
      await ctx.db
        .update(schema.sessions)
        .set({ activeOrgId: orgIdNum })
        .where(eq(schema.sessions.id, ctx.session.id));

      log.info({ userId: ctx.user.id, newOrgId: orgIdNum }, "Org switched");
      return { success: true, activeOrgId: orgIdNum };
    }),

  // ── Change Password ────────────────────────────────────────────────────────

  /** Step 39: change your username, display name and timezone. */
  updateProfile: protectedProc
    .input(z.object({
      username:    z.string().trim().min(3).max(100).regex(/^[a-zA-Z0-9_-]+$/, "Letters, numbers, dashes and underscores only").optional(),
      displayName: z.string().trim().max(150).nullable().optional(),
      timezone:    z.string().trim().max(50).optional(),
    }))
    .mutation(async ({ input, ctx }) => {
      if (input.timezone) {
        try { new Intl.DateTimeFormat("en-US", { timeZone: input.timezone }); }
        catch { throw new TRPCError({ code: "BAD_REQUEST", message: `"${input.timezone}" isn't a time zone. Use a name like Europe/London.` }); }
      }
      if (input.username) {
        const [taken] = await ctx.db.select({ id: schema.users.id }).from(schema.users)
          .where(and(sql`lower(${schema.users.username}) = ${input.username.toLowerCase()}`, sql`${schema.users.id} <> ${ctx.user.id}`)).limit(1);
        if (taken) throw new TRPCError({ code: "CONFLICT", message: "That username is taken." });
      }
      await ctx.db.update(schema.users).set({
        ...(input.username !== undefined && { username: input.username }),
        ...(input.displayName !== undefined && { displayName: input.displayName || null }),
        ...(input.timezone !== undefined && { timezone: input.timezone }),
      }).where(eq(schema.users.id, ctx.user.id));
      return { success: true };
    }),

  /** Step 39: change your email (your password confirms it's you). */
  changeEmail: protectedProc
    .input(z.object({ email: z.string().trim().email().max(255), password: z.string().min(1).max(200) }))
    .mutation(async ({ input, ctx }) => {
      const [user] = await ctx.db.select({ passwordHash: schema.users.passwordHash, email: schema.users.email }).from(schema.users).where(eq(schema.users.id, ctx.user.id)).limit(1);
      if (!user) throw new TRPCError({ code: "NOT_FOUND" });
      if (!(await bcrypt.compare(input.password, user.passwordHash))) throw new TRPCError({ code: "UNAUTHORIZED", message: "Password incorrect." });
      const email = input.email.toLowerCase();
      if (email === user.email) return { success: true };
      const [taken] = await ctx.db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.email, email)).limit(1);
      // The same answer as success would tell strangers which addresses have accounts; this one is for a signed-in user, who must know why.
      if (taken) throw new TRPCError({ code: "CONFLICT", message: "Another account uses that email." });
      await ctx.db.update(schema.users).set({ email }).where(eq(schema.users.id, ctx.user.id));
      log.info({ userId: ctx.user.id }, "Email changed");
      return { success: true };
    }),

  changePassword: protectedProc
    .input(ChangePassInput)
    .mutation(async ({ input, ctx }) => {
      const [user] = await ctx.db
        .select({ passwordHash: schema.users.passwordHash, email: schema.users.email, username: schema.users.username })
        .from(schema.users)
        .where(eq(schema.users.id, ctx.user.id))
        .limit(1);

      if (!user) throw new TRPCError({ code: "NOT_FOUND" });

      const valid = await bcrypt.compare(input.currentPassword, user.passwordHash);
      if (!valid) throw new TRPCError({ code: "UNAUTHORIZED", message: "Current password incorrect." });
      const weak = passwordProblem(input.newPassword, { email: user.email, username: user.username ?? undefined });
      if (weak) throw new TRPCError({ code: "BAD_REQUEST", message: weak });

      const newHash = await bcrypt.hash(input.newPassword, 12);
      await ctx.db
        .update(schema.users)
        .set({ passwordHash: newHash })
        .where(eq(schema.users.id, ctx.user.id));

      // L-10: invalidates EVERY session for this user — including the one making
      // this request (the comment used to say "all other sessions"). That is
      // deliberate: whoever changes a password may be responding to a
      // compromise, and a stolen session must not survive it. The caller's own
      // session is gone too, so the client must treat success as a sign-out and
      // redirect to /login (SettingsPage does) rather than keep using the token.
      await ctx.db
        .delete(schema.sessions)
        .where(eq(schema.sessions.userId, ctx.user.id));

      log.info({ userId: ctx.user.id }, "Password changed, sessions invalidated");
      return { success: true };
    }),

  // ── Step 41: two-step sign-in ────────────────────────────────────────────────

  twoFactorStatus: protectedProc.query(async ({ ctx }) => {
    const [u] = await ctx.db.select({ on: schema.users.totpEnabledAt, codes: schema.users.recoveryCodes }).from(schema.users).where(eq(schema.users.id, ctx.user.id)).limit(1);
    return { on: !!u?.on, since: u?.on ?? null, recoveryLeft: u?.codes.length ?? 0 };
  }),

  /** A new secret for the authenticator app; two-step sign-in is on once twoFactorEnable gets a right code. */
  twoFactorStart: protectedProc.mutation(async ({ ctx }) => {
    const [u] = await ctx.db.select({ on: schema.users.totpEnabledAt }).from(schema.users).where(eq(schema.users.id, ctx.user.id)).limit(1);
    if (u?.on) throw new TRPCError({ code: "BAD_REQUEST", message: "Two-step sign-in is already on." });
    const secret = newTotpSecret();
    await ctx.db.update(schema.users).set({ totpSecret: encryptApiKey(secret) }).where(eq(schema.users.id, ctx.user.id));
    return { secret, url: otpauthUrl(secret, ctx.user.email) };
  }),

  twoFactorEnable: protectedProc
    .input(z.object({ code: z.string().trim().max(10) }))
    .mutation(async ({ ctx, input }) => {
      const [u] = await ctx.db.select().from(schema.users).where(eq(schema.users.id, ctx.user.id)).limit(1);
      if (!u?.totpSecret || u.totpEnabledAt) throw new TRPCError({ code: "BAD_REQUEST", message: "Start again: open Two-step sign-in and scan the new code." });
      const step = checkTotp(decryptApiKey(u.totpSecret), input.code);
      if (step === null) throw new TRPCError({ code: "BAD_REQUEST", message: "That code didn't match. Check the phone's time is set automatically, and use the newest code." });
      const { codes, hashes } = newRecoveryCodes();
      await ctx.db.update(schema.users).set({ totpEnabledAt: new Date(), totpLastStep: step, recoveryCodes: hashes }).where(eq(schema.users.id, ctx.user.id));
      await emitAuditLog(ctx.db, { orgId: null, actorId: ctx.user.id, actorType: "user", action: "auth.two_factor_on", resourceType: "user", resourceId: ctx.user.uuid });
      return { recoveryCodes: codes };
    }),

  twoFactorDisable: protectedProc
    .input(z.object({ password: z.string().min(1).max(128), code: z.string().trim().max(20) }))
    .mutation(async ({ ctx, input }) => {
      const [u] = await ctx.db.select().from(schema.users).where(eq(schema.users.id, ctx.user.id)).limit(1);
      if (!u?.totpEnabledAt) return { success: true };
      if (!(await bcrypt.compare(input.password, u.passwordHash))) throw new TRPCError({ code: "UNAUTHORIZED", message: "That password isn't right." });
      if (!(await secondStepOk(ctx.db, u, input.code))) throw new TRPCError({ code: "UNAUTHORIZED", message: "That code didn't work." });
      await ctx.db.update(schema.users).set({ totpEnabledAt: null, totpSecret: null, totpLastStep: null, recoveryCodes: [] }).where(eq(schema.users.id, ctx.user.id));
      await emitAuditLog(ctx.db, { orgId: null, actorId: ctx.user.id, actorType: "user", action: "auth.two_factor_off", resourceType: "user", resourceId: ctx.user.uuid });
      return { success: true };
    }),

  newRecoveryCodes: protectedProc
    .input(z.object({ code: z.string().trim().max(20) }))
    .mutation(async ({ ctx, input }) => {
      const [u] = await ctx.db.select().from(schema.users).where(eq(schema.users.id, ctx.user.id)).limit(1);
      if (!u?.totpEnabledAt) throw new TRPCError({ code: "BAD_REQUEST", message: "Two-step sign-in is off." });
      if (!(await secondStepOk(ctx.db, u, input.code))) throw new TRPCError({ code: "UNAUTHORIZED", message: "That code didn't work." });
      const { codes, hashes } = newRecoveryCodes();
      await ctx.db.update(schema.users).set({ recoveryCodes: hashes }).where(eq(schema.users.id, ctx.user.id));
      return { recoveryCodes: codes };
    }),

  // ── Step 41: signed-in devices ───────────────────────────────────────────────

  devices: protectedProc.query(async ({ ctx }) => {
    const rows = await ctx.db.select().from(schema.sessions)
      .where(and(eq(schema.sessions.userId, ctx.user.id), gt(schema.sessions.expiresAt, new Date())));
    return rows
      .map((r) => ({ id: deviceId(r.id), name: deviceName(r.userAgent), ip: r.ip, signedInAt: r.createdAt, lastSeenAt: r.lastSeenAt ?? r.createdAt, current: r.id === ctx.session.id }))
      .sort((a, b) => Number(b.current) - Number(a.current) || b.lastSeenAt.getTime() - a.lastSeenAt.getTime());
  }),

  signOutDevice: protectedProc
    .input(z.object({ id: z.string().length(16) }))
    .mutation(async ({ ctx, input }) => {
      const rows = await ctx.db.select({ id: schema.sessions.id }).from(schema.sessions).where(eq(schema.sessions.userId, ctx.user.id));
      const hit = rows.find((r) => deviceId(r.id) === input.id);
      if (hit) await ctx.db.delete(schema.sessions).where(eq(schema.sessions.id, hit.id));
      return { success: !!hit, wasThisDevice: hit?.id === ctx.session.id };
    }),

  signOutOthers: protectedProc.mutation(async ({ ctx }) => {
    const gone = await ctx.db.delete(schema.sessions)
      .where(and(eq(schema.sessions.userId, ctx.user.id), ne(schema.sessions.id, ctx.session.id)))
      .returning({ id: schema.sessions.id });
    await emitAuditLog(ctx.db, { orgId: null, actorId: ctx.user.id, actorType: "user", action: "auth.signed_out_others", resourceType: "user", resourceId: ctx.user.uuid, afterState: { devices: gone.length } });
    return { signedOut: gone.length };
  }),

  /** Step 41: what happened on your account (sign-ins, security changes, bot and team changes), with filters. */
  myActivity: protectedProc
    .input(z.object({
      kind:  z.enum(["all", "sign_ins", "security", "bots", "team"]).default("all"),
      days:  z.number().int().min(1).max(365).default(30),
      limit: z.number().int().min(1).max(200).default(50),
    }).default({}))
    .query(async ({ ctx, input }) => {
      const since = new Date(Date.now() - input.days * 86_400_000);
      const prefix: Record<string, string[]> = {
        sign_ins: ["auth.login"],
        security: ["auth.two_factor", "auth.signed_out", "auth.password", "auth.change"],
        bots:     ["project", "team.projects", "bots."],
        team:     ["team."],
      };
      const rows = await ctx.db.select({
        id: schema.auditLogs.id, action: schema.auditLogs.action, ip: schema.auditLogs.ip,
        userAgent: schema.auditLogs.userAgent, createdAt: schema.auditLogs.createdAt,
      }).from(schema.auditLogs)
        .where(and(eq(schema.auditLogs.actorId, ctx.user.id), gt(schema.auditLogs.createdAt, since)))
        .orderBy(sql`${schema.auditLogs.createdAt} desc`)
        .limit(500);
      const wanted = input.kind === "all" ? null : prefix[input.kind]!;
      return rows
        .filter((r) => !wanted || wanted.some((p) => r.action.startsWith(p)))
        .slice(0, input.limit)
        .map((r) => ({ id: r.id, what: activityWords(r.action), action: r.action, ip: r.ip, device: r.userAgent ? deviceName(r.userAgent) : null, at: r.createdAt }));
    }),
});
