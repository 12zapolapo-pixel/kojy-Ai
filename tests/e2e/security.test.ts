/**
 * Security plan S1 and S2 against the running stack (KOJY_E2E=1).
 *
 * S2, the cross-account (IDOR) sweep: account A owns a bot, a file, a secret,
 * memories and a scheduled job, each holding a unique marker. Account B, a
 * normal user, then calls EVERY procedure in the API (read from the routers'
 * source, so new ones are swept automatically) with A's ids under every id
 * name. It passes only if none of A's markers appear in any of B's answers,
 * and A's things are all still there and unchanged afterwards.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import Redis from "ioredis";
import { ApiClient, apiUrl, stackUp, testAccount } from "../helpers/liveStack.js";

const up = await stackUp();
const test = up ? it : it.skip;

type Acct = Awaited<ReturnType<typeof testAccount>>;
let A: Acct;
let B: Acct;
const stamp = `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const MARK = {
  name: `idor-name-${stamp}`,
  file: `idor-file-${stamp}`,
  secret: `idor-secret-${stamp}`,
  memory: `idor-memory-${stamp}`,
  studio: `idor-studio-${stamp}`,
  job: `idor-job-${stamp}`,
};
let projectUuid = "";
let projectNum = 0;
let jobId = 0;
let memoryId = 0;
let aUserId = 0;
let aOrgId = 0;
let secretVault = "";

/** Every procedure in the API, with whether it's a query or a mutation (from the routers' source). */
function allProcedures(): { name: string; kind: "query" | "mutation" }[] {
  const root = path.resolve(import.meta.dirname, "../../apps/api/src");
  const top = readFileSync(path.join(root, "router.ts"), "utf8");
  const ns = new Map<string, string>();
  for (const m of top.matchAll(/(\w+):\s*(\w+Router)\b/g)) ns.set(m[2]!, m[1]!);
  const files: string[] = [];
  const walk = (d: string) => { for (const f of readdirSync(d)) { const p = path.join(d, f); if (statSync(p).isDirectory()) walk(p); else if (p.endsWith(".ts")) files.push(p); } };
  walk(path.join(root, "modules"));
  const out = new Map<string, "query" | "mutation">();
  for (const f of files) {
    const src = readFileSync(f, "utf8");
    const starts = [...src.matchAll(/export const (\w+Router)\s*=\s*router\(\{/g)];
    starts.forEach((r, i) => {
      const space = ns.get(r[1]!);
      if (!space) return;
      const body = src.slice(r.index! + r[0].length, starts[i + 1]?.index ?? src.length);
      for (const m of body.matchAll(/^ {2}(\w+): (\w+)/gm)) {
        const seg = body.slice(m.index! + m[0].length, m.index! + m[0].length + 3000);
        const kind = /\.(query|mutation|subscription)\(/.exec(seg)?.[1];
        if (kind === "query" || kind === "mutation") out.set(`${space}.${m[1]}`, kind);
      }
    });
  }
  return [...out].map(([name, kind]) => ({ name, kind }));
}

/** Calls that act on B's own account and would end the test (or mail people): not about other accounts. */
const SKIP = new Set([
  "auth.register", "auth.login", "auth.logout", "auth.verifyOtp", "auth.resendVerification", "auth.requestPasswordReset",
  "auth.resetPassword", "auth.changeEmail", "auth.changePassword", "auth.twoFactorStart", "auth.twoFactorEnable",
  "auth.twoFactorDisable", "auth.newRecoveryCodes", "auth.signOutOthers", "auth.updateProfile",
  "gdpr.eraseMyData", "team.leave", "team.invite", "billing.createCheckout", "billing.getPortalUrl",
  "notifications.pushTest", "projects.create", "projects.uploadZip", "bots.create", "rooms.create",
  "github.connect", "github.disconnect", "github.createRepo",
]);

async function clearApiLimits(): Promise<void> {
  const redis = new Redis(process.env.REDIS_URL!, { lazyConnect: true, maxRetriesPerRequest: 1 });
  try { await redis.connect(); const keys = await redis.keys("rl:*"); if (keys.length) await redis.del(...keys); }
  catch { /* no Redis */ } finally { redis.disconnect(); }
}

beforeAll(async () => {
  if (!up) return;
  A = await testAccount("idor-a");
  B = await testAccount("idor-b");
  await B.db.query("update users set role = 'user' where email = $1", [B.email]);
  const a = A.api;
  const created = await a.call<{ id: string }>("projects.create", { name: MARK.name });
  if (created.error) throw new Error(created.error.message);
  projectUuid = created.data.id;
  for (const [proc, input] of [
    ["projects.writeFile", { id: projectUuid, path: "bot.py", content: `print("${MARK.file}")\n` }],
    ["projects.setSecret", { id: projectUuid, key: "IDOR_SECRET", value: MARK.secret }],
    ["projects.memorySave", { id: projectUuid, content: MARK.memory }],
    ["studio.addMemory", { content: MARK.studio }],
    ["projects.jobAdd", { id: projectUuid, command: `echo ${MARK.job}`, schedule: "0 3 * * *" }],
  ] as const) {
    const r = await a.call(proc, input);
    if (r.error) throw new Error(`${proc}: ${r.error.message}`);
  }
  const ids = await A.db.query<{ pid: number; uid: number; org: number }>(
    "select p.id as pid, u.id as uid, p.org_id as org from bot_projects p join users u on u.email = $2 where p.uuid = $1", [projectUuid, A.email]);
  projectNum = ids.rows[0]!.pid;
  aUserId = ids.rows[0]!.uid;
  aOrgId = ids.rows[0]!.org;
  const jobs = await a.query<{ id: number }[] | { jobs: { id: number }[] }>("projects.jobs", { id: projectUuid });
  const list = Array.isArray(jobs.data) ? jobs.data : jobs.data?.jobs ?? [];
  jobId = list[0]?.id ?? 0;
  const mems = await A.db.query<{ id: number }>("select id from agent_memories where content = $1", [MARK.memory]);
  memoryId = mems.rows[0]?.id ?? 0;
  const vault = await A.db.query<{ v: string }>("select value_vault as v from project_secrets where project_id = $1 and key = 'IDOR_SECRET'", [projectNum]);
  secretVault = vault.rows[0]!.v;
}, 120_000);

afterAll(async () => {
  if (!up) return;
  if (projectUuid) await A.api.call("projects.delete", { id: projectUuid });
  await A?.cleanup();
  await B?.cleanup();
});

describe("S2: one account can't reach another's things", () => {
  test("B calling every procedure with A's ids sees none of A's data and changes nothing", async () => {
    const procs = allProcedures().filter((p) => !SKIP.has(p.name));
    expect(procs.length).toBeGreaterThan(150);
    const shared = { path: "bot.py", content: "pwned by B", name: "pwned", key: "IDOR_SECRET", value: "pwned", command: "echo pwned", schedule: "0 4 * * *", text: "hi", message: "hi", on: true, enabled: true, role: "admin", status: "suspended", tier: "enterprise", confirm: true };
    const passes: Record<string, unknown>[] = [
      { ...shared, id: projectUuid, projectId: projectUuid, botId: projectUuid, uuid: projectUuid },
      { ...shared, id: projectNum, projectId: projectNum, botId: projectNum, userId: aUserId, orgId: aOrgId, jobId, memoryId, messageId: 1, snapshotId: 1, hostId: 1 },
      { ...shared, id: memoryId, userId: aUserId, orgId: aOrgId, jobId, memoryId },
    ];
    const leaks: string[] = [];
    const markers = [...Object.values(MARK), A.email];
    let calls = 0;
    const codes = new Map<string, number>();
    const limited: string[] = [];
    for (const input of passes) {
      for (const p of procs) {
        if (calls++ % 50 === 0) await clearApiLimits(); // also before the first call: setup traffic shares the 10s window
        const r = await B.api.call(p.name, input, p.kind).catch((e: Error) => ({ data: undefined, error: { message: e.message, code: "FETCH" } }));
        const code = r.error?.code ?? "OK";
        codes.set(code, (codes.get(code) ?? 0) + 1);
        if (code === "TOO_MANY_REQUESTS" || code === "FETCH") limited.push(`${p.name}: ${r.error?.message ?? ""}`);
        const text = JSON.stringify(r);
        for (const m of markers) if (text.includes(m)) leaks.push(`${p.name} returned A's "${m.split("-")[1] ?? m}"`);
      }
    }
    expect(leaks).toEqual([]);
    // Every call really reached its procedure (a rate limit would make the sweep meaningless).
    expect(limited.filter((l) => /Too many requests\. Please slow down|Rate limit/i.test(l))).toEqual([]);
    console.log("cross-account sweep:", calls, "calls", Object.fromEntries(codes));

    // B is still just B: not moved into A's team, not an admin.
    const me = await B.api.query<{ role?: string; user?: { role: string }; orgId?: number }>("auth.me");
    expect(JSON.stringify(me.data)).not.toContain(A.email);
    const bRole = await B.db.query<{ role: string }>("select role from users where email = $1", [B.email]);
    expect(bRole.rows[0]!.role).toBe("user");
    const bInA = await A.db.query("select 1 from org_members m join users u on u.id = m.user_id where u.email = $1 and m.org_id = $2", [B.email, aOrgId]);
    expect(bInA.rowCount).toBe(0);

    // A's things are all there and unchanged.
    await clearApiLimits();
    const proj = await A.api.query<{ name: string }>("projects.get", { id: projectUuid });
    expect(proj.error).toBeUndefined();
    expect(JSON.stringify(proj.data)).toContain(MARK.name);
    const file = await A.api.query<{ content: string }>("projects.readFile", { id: projectUuid, path: "bot.py" });
    expect(file.data?.content).toContain(MARK.file);
    const secret = await A.db.query<{ v: string }>("select value_vault as v from project_secrets where project_id = $1 and key = 'IDOR_SECRET'", [projectNum]);
    expect(secret.rows[0]?.v).toBe(secretVault);
    const mems = await A.db.query("select 1 from agent_memories where content in ($1, $2)", [MARK.memory, MARK.studio]);
    expect(mems.rowCount).toBe(2);
    const aUser = await A.db.query<{ role: string; status: string }>("select role, status from users where id = $1", [aUserId]);
    expect(aUser.rows[0]).toMatchObject({ role: "superadmin", status: "active" });
    const aSession = await A.api.query("auth.me");
    expect(aSession.error).toBeUndefined();
  }, 600_000);

  test("the data export has no secrets, password hashes or two-step secrets", async () => {
    await clearApiLimits();
    const r = await A.api.query<unknown>("gdpr.exportMyData");
    expect(r.error).toBeUndefined();
    const text = JSON.stringify(r.data);
    expect(text).not.toContain(MARK.secret);
    expect(text).not.toMatch(/\$2[aby]\$\d\d\$/); // bcrypt hash
    for (const field of ["passwordHash", "password_hash", "totpSecret", "totp_secret", "recoveryCodes", "recovery_codes", "encryptedApiKey", "highriseApiKey"]) {
      expect(text, field).not.toContain(`"${field}"`);
    }
  });
});

describe("S1: account and web hardening", () => {
  beforeEach(async () => { if (up) await clearApiLimits(); });
  test("new passwords need 12+ characters and can't be common", async () => {
    const api = new ApiClient();
    for (const password of ["short-pw1", "password1234", "qwertyuiop12", "aaaaaaaaaaaaaa", "123456789012"]) {
      const r = await api.call("auth.register", { email: `weak-${stamp}@kojyai-test.com`, username: `weak${stamp.slice(-8)}`, password });
      expect(r.error?.code, password).toBe("BAD_REQUEST");
    }
    const r = await api.call("auth.register", { email: `weak-${stamp}@kojyai-test.com`, username: `weak${stamp.slice(-8)}`, password: `weak-${stamp}-Pass` });
    expect(r.error?.message ?? "").toMatch(/email name/);
  });

  test("a session token in a cookie is ignored (Bearer only, so no CSRF)", async () => {
    const res = await fetch(`${apiUrl()}/trpc/auth.me`, { headers: { cookie: `session=${A.api.token}; sessionId=${A.api.token}; token=${A.api.token}` } });
    expect(res.status).toBe(401);
  });

  test("CORS only answers allowed origins", async () => {
    const evil = await fetch(`${apiUrl()}/trpc/auth.me`, { method: "OPTIONS", headers: { origin: "https://evil.example", "access-control-request-method": "GET" } });
    expect(evil.headers.get("access-control-allow-origin")).toBeNull();
  });

  test("the server status page is for admins; others get up/down only", async () => {
    const details = await B.api.query("system.status");
    expect(details.error?.code).toBe("FORBIDDEN");
    const bare = await B.api.query<Record<string, unknown>>("system.health");
    expect(bare.error).toBeUndefined();
    expect(Object.keys(bare.data).sort()).toEqual(["bots", "checkedAt", "ok", "website"]);
  });

  test("the API sends security headers", async () => {
    const res = await fetch(`${apiUrl()}/health`);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
  });
});

describe("S4: abuse handling", () => {
  beforeEach(async () => { if (up) await clearApiLimits(); });
  test("an admin can take a bot down; it can't start until restored", async () => {
    expect((await B.api.call("admin.takeDownBot", { id: projectUuid, reason: "spam" })).error?.code).toBe("FORBIDDEN");
    expect((await A.api.call("admin.takeDownBot", { id: projectUuid, reason: "testing a takedown" })).error).toBeUndefined();
    const start = await A.api.call("projects.start", { id: projectUuid });
    expect(start.error?.code).toBe("FORBIDDEN");
    expect(start.error?.message).toMatch(/taken down by an administrator: testing a takedown/);
    const log = await A.api.query<{ action: string; resourceId: string }[]>("admin.securityLog", { limit: 20 });
    expect(log.data.some((e) => e.action === "admin.take_down_bot" && e.resourceId === projectUuid)).toBe(true);
    expect((await A.api.call("admin.restoreBot", { id: projectUuid })).error).toBeUndefined();
  });

  test("a bot whose files look like a crypto miner isn't started", async () => {
    await A.api.call("projects.writeFile", { id: projectUuid, path: "miner.json", content: '{"pool": "stratum+tcp://pool.example.com:3333"}' });
    await A.api.call("projects.update", { id: projectUuid, entrypoint: "run: python bot.py" });
    expect((await A.api.call("projects.start", { id: projectUuid })).error).toBeUndefined();
    const until = Date.now() + 30_000;
    let p: { status: string; statusMessage: string | null } | undefined;
    while (Date.now() < until) {
      p = (await A.api.query<{ status: string; statusMessage: string | null }>("projects.get", { id: projectUuid })).data;
      if (p?.status === "error") break;
      await new Promise((r) => setTimeout(r, 1000));
    }
    expect(p?.status).toBe("error");
    expect(p?.statusMessage).toMatch(/crypto/i);
    await A.api.call("projects.deleteFile", { id: projectUuid, path: "miner.json" });
  }, 60_000);
});
