/**
 * Integration Tests — what the server's owner relies on when things go
 * wrong, against real Postgres and Redis: getting back in without email,
 * setting email up from the Status page, and downloading everything.
 * Telegram and Resend are little local servers. Skips without DATABASE_URL and REDIS_URL.
 */
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { unzipSync } from "fflate";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The test runner can't load node:sqlite, which only this part of the API (not tested here) uses.
vi.mock("../../apps/api/src/modules/delegation/emoteReader.js", () => ({}));

const DB_URL = process.env.DATABASE_URL ?? "", REDIS_URL = process.env.REDIS_URL ?? "";
const on = Boolean(DB_URL && REDIS_URL);
const test = on ? it : it.skip;
const run = promisify(execFile);
const stamp = `${Date.now()}`;
const EMAIL = `testuser-owner-${stamp}@kojyai-test.com`, PASSWORD = "SecureTestPass!99", BOT = "44444444-4444-4444-8444-444444444444";

let root = "", server: http.Server, base = "", sqlc: pg.Client, userId = 0;
let calls: { url: string; auth?: string; body: Record<string, unknown> }[] = [];
let resendStatus = 200;
type Router = (typeof import("../../apps/api/src/router.js"))["appRouter"];
let call: ReturnType<Router["createCaller"]>;
let routes: (typeof import("../../apps/api/src/modules/system/fullBackupRoute.js"))["fullBackupRoutes"];
let stop: () => Promise<void> = async () => undefined;

const app = async (role: "superadmin" | "admin" | null) => {
  const { appRouter } = await import("../../apps/api/src/router.js");
  const { db } = await import("../../apps/api/src/db/client.js");
  return appRouter.createCaller({
    db, req: new Request("http://localhost/trpc"), ip: "203.0.113.7",
    session: role ? { id: "s", userId, activeOrgId: null } : null,
    user: role ? { id: userId, uuid: "u", email: EMAIL, username: "o", role, tier: "free", orgId: null } : null,
  } as Parameters<typeof appRouter.createCaller>[0]);
};
const alerts = (token: string | null, chat: string | null) => sqlc.query(
  "INSERT INTO alert_settings (user_id, telegram_token, telegram_chat_id) VALUES ($1,$2,$3) ON CONFLICT (user_id) DO UPDATE SET telegram_token = $2, telegram_chat_id = $3", [userId, token, chat]);
const signsIn = async (password: string) => {
  try { return "sessionId" in await (await app(null)).auth.login({ email: EMAIL, password }); } catch { return false; }
};
async function clearLimits(): Promise<void> {
  const { getRedis } = await import("../../apps/api/src/utils/redis.js");
  const r = getRedis()!;
  for (const p of ["rl:*", "*reset*", "*lock*", "full-backup-tries:*"]) { const keys = await r.keys(p); if (keys.length) await r.del(...keys); }
}

beforeAll(async () => {
  if (!on) return;
  root = mkdtempSync(path.join(os.tmpdir(), "kojy-owner-"));
  server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      calls.push({ url: req.url ?? "", auth: req.headers.authorization, body: JSON.parse(raw || "{}") as Record<string, unknown> });
      const bad = req.url === "/emails" && resendStatus !== 200;
      res.writeHead(bad ? resendStatus : 200, { "content-type": "application/json" })
        .end(JSON.stringify(bad ? { message: "You can only send testing emails to your own email address" } : { ok: true, id: "x" }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  for (const [k, v] of Object.entries({
    KOJY_TELEGRAM_API: base, KOJY_RESEND_API: `${base}/emails`, BACKUP_DIR: path.join(root, "backups"), PROJECTS_DIR: path.join(root, "projects"),
    APP_URL: "https://kojy.example", SIGNUPS: "closed",
  })) vi.stubEnv(k, v);
  for (const k of ["RESEND_API_KEY", "EMAIL_FROM", "LOG_EMAIL_CODES"]) vi.stubEnv(k, undefined);
  vi.resetModules();
  const { connectDB, getPool } = await import("../../apps/api/src/db/client.js");
  const { connectRedis, getRedis, getRedisPublisher, getRedisSubscriber } = await import("../../apps/api/src/utils/redis.js");
  await connectDB(); await connectRedis();
  sqlc = new pg.Client({ connectionString: DB_URL });
  await sqlc.connect();
  stop = async () => { await sqlc.end(); await getPool().end(); for (const r of [getRedis(), getRedisPublisher(), getRedisSubscriber()]) r?.disconnect(); };
  const { default: bcrypt } = await import("../../apps/api/node_modules/bcryptjs/index.js" as string) as { default: { hash: (s: string, n: number) => Promise<string> } };
  userId = (await sqlc.query<{ id: number }>("INSERT INTO users (uuid, email, username, password_hash, role, status) VALUES (gen_random_uuid(), $1, $2, $3, 'superadmin', 'active') RETURNING id",
    [EMAIL, `owner${stamp.slice(-9)}`, await bcrypt.hash(PASSWORD, 4)])).rows[0]!.id;
  await sqlc.query("INSERT INTO bot_projects (uuid, org_id, owner_id, name) VALUES ($1, 1, $2, 'Party Bot') ON CONFLICT DO NOTHING", [BOT, userId]);
  call = await app("superadmin");
  ({ fullBackupRoutes: routes } = await import("../../apps/api/src/modules/system/fullBackupRoute.js"));
});
beforeEach(async () => { if (on) { calls = []; resendStatus = 200; await clearLimits(); } });
afterAll(async () => {
  if (!on) return;
  await sqlc.query("DELETE FROM app_keys WHERE name IN ('email', 'full_backup_downloaded')");
  await sqlc.query("DELETE FROM alert_settings WHERE user_id = $1", [userId]);
  await sqlc.query("DELETE FROM otp_codes WHERE user_id = $1", [userId]);
  await sqlc.query("DELETE FROM sessions WHERE user_id = $1", [userId]);
  await sqlc.query("DELETE FROM bot_projects WHERE uuid = $1", [BOT]);
  await sqlc.query("DELETE FROM users WHERE id = $1", [userId]);
  await stop();
  await new Promise((r) => server.close(r));
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

describe("the sign-in page knows what works here", () => {
  test("sign-ups closed and no email are said up front", async () => {
    expect(await (await app(null)).auth.serverInfo()).toEqual({ signupsOpen: false, email: false });
  });
});

describe("a forgotten password without email", () => {
  test("the code goes to the person's own Telegram chat and works", async () => {
    const { encryptApiKey } = await import("../../packages/shared/src/crypto/index.js");
    await alerts(encryptApiKey("123:tok"), "555001");
    await (await app(null)).auth.requestPasswordReset({ email: EMAIL });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ url: "/bot123:tok/sendMessage", body: { chat_id: "555001" } });
    const code = /code: (\d{6})/.exec(String(calls[0]!.body.text))![1]!;
    await (await app(null)).auth.resetPassword({ email: EMAIL, code, newPassword: "Another-Long-Pass-77" });
    expect(await signsIn("Another-Long-Pass-77")).toBe(true);
    expect(await signsIn(PASSWORD)).toBe(false);
  });

  test("never to a group, where everyone could read it", async () => {
    const { encryptApiKey } = await import("../../packages/shared/src/crypto/index.js");
    for (const group of ["-100200300", "@mychannel"]) {
      await alerts(encryptApiKey("123:tok"), group);
      await clearLimits();
      await (await app(null)).auth.requestPasswordReset({ email: EMAIL });
    }
    expect(calls).toEqual([]);
  });

  test("the answer is the same for an address nobody has", async () => {
    const anon = await app(null);
    expect(await anon.auth.requestPasswordReset({ email: "nobody-at-all@kojyai-test.com" })).toEqual(await anon.auth.requestPasswordReset({ email: EMAIL }));
  });

  test("the reset link made on the server works once", async () => {
    const out = path.join(path.resolve("apps/api"), "dist-cli/reset-link.js");
    await run("node", ["../../scripts/build-server.mjs", "src/resetLink.ts", "dist-cli/reset-link.js"], { cwd: path.resolve("apps/api") });
    const { stdout } = await run("node", [out, EMAIL.toUpperCase()], { env: { ...process.env, DATABASE_URL: DB_URL }, cwd: path.resolve("apps/api") });
    const link = new URL(/https:\S+/.exec(stdout)![0]);
    expect([link.origin, link.pathname, link.searchParams.get("email")]).toEqual(["https://kojy.example", "/auth/reset-password", EMAIL]);
    const use = async (newPassword: string) => (await app(null)).auth.resetPassword({ email: EMAIL, code: link.searchParams.get("code")!, newPassword });
    await use("Server-Made-Pass-31");
    expect(await signsIn("Server-Made-Pass-31")).toBe(true);
    await expect(use("Second-Try-Pass-31")).rejects.toThrow(/Invalid or expired/);
    await expect(run("node", [out, "nobody@kojyai-test.com"], { env: { ...process.env, DATABASE_URL: DB_URL } })).rejects.toMatchObject({ code: 1 });
  });
});

describe("email from the Status page", () => {
  test("only the owner, and a key is kept only when the test email was sent", async () => {
    await expect((await app("admin")).system.saveEmail({ key: "re_abcdefgh12" })).rejects.toThrow(/Superadmin/);
    resendStatus = 403;
    await expect(call.system.saveEmail({ key: "re_abcdefgh12" })).rejects.toThrow(/own email address.*Your KojyAI address is/s);
    expect(await call.system.email()).toMatchObject({ source: null });
    resendStatus = 200; calls = [];
    await call.system.saveEmail({ key: "re_abcdefgh12" });
    expect(calls[0]).toMatchObject({ url: "/emails", auth: "Bearer re_abcdefgh12", body: { to: [EMAIL], from: "KojyAI <onboarding@resend.dev>" } });
    expect(await call.system.email()).toMatchObject({ source: "site", ownDomain: false });
    const kept = (await sqlc.query<{ value: string }>("SELECT value FROM app_keys WHERE name = 'email'")).rows[0]!.value;
    expect(kept).not.toContain("re_abcdefgh12");
    expect((await (await app(null)).auth.serverInfo()).email).toBe(true);
    await call.system.removeEmail();
    expect((await sqlc.query("SELECT 1 FROM app_keys WHERE name = 'email'")).rowCount).toBe(0);
    expect(await call.system.email()).toMatchObject({ source: null });
  });
});

describe("download everything", () => {
  test("the owner's password, one link, one use; the zip opens and the date is kept", async () => {
    await sqlc.query("UPDATE users SET password_hash = $1 WHERE id = $2", [await hash(PASSWORD), userId]);
    expect(await call.system.fullBackup()).toMatchObject({ problem: expect.stringMatching(/no database copy yet/) as string, downloadedAt: null });
    mkdirSync(path.join(root, "backups/bots/2026-01-02"), { recursive: true });
    writeFileSync(path.join(root, "backups/kojyai-2026-01-02T00-00-00-000Z.dump"), "the database");
    writeFileSync(path.join(root, `backups/bots/2026-01-02/${BOT}.zip`), "the bot");

    await expect((await app("admin")).system.fullBackupLink({ password: PASSWORD })).rejects.toThrow(/Superadmin/);
    await expect(call.system.fullBackupLink({ password: "wrong" })).rejects.toThrow(/isn't right/);
    const { path: link } = await call.system.fullBackupLink({ password: PASSWORD });
    expect((await routes.request(`/${"0".repeat(64)}`)).status).toBe(404);
    const res = await routes.request(link.replace("/full-backup", ""));
    expect([res.status, res.headers.get("content-type"), res.headers.get("cache-control")]).toEqual([200, "application/zip", "no-store"]);
    const zip = unzipSync(new Uint8Array(await res.arrayBuffer()));
    expect(Object.keys(zip).sort()).toEqual(["READ-ME.txt", "bots/Party-Bot-44444444.zip", "database/kojyai-2026-01-02T00-00-00-000Z.dump"]);
    expect((await routes.request(link.replace("/full-backup", ""))).status).toBe(404); // used
    await vi.waitFor(async () => expect((await call.system.fullBackup()).downloadedAt).toBeGreaterThan(Date.now() - 60_000));
  });

  test("guessing the password stops after 5 tries", async () => {
    for (let i = 0; i < 5; i++) await expect(call.system.fullBackupLink({ password: "wrong" })).rejects.toThrow(/isn't right/);
    await expect(call.system.fullBackupLink({ password: PASSWORD })).rejects.toThrow(/Too many tries/);
  });
});

async function hash(password: string): Promise<string> {
  const { default: bcrypt } = await import("../../apps/api/node_modules/bcryptjs/index.js" as string) as { default: { hash: (s: string, n: number) => Promise<string> } };
  return bcrypt.hash(password, 4);
}
