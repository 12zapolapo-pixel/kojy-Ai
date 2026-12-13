/**
 * Security plan S0, standing test: code from a throwaway bot must NOT be able
 * to read another bot's files, open a socket to Redis/Postgres/the API (all on
 * private or loopback addresses), or reach the cloud metadata address.
 *
 * It uses the real sandbox (a Linux user per bot, ACLs) and the real egress
 * firewall (iptables owner match), so it needs root, setpriv, setfacl,
 * iptables and python3. It changes the host's firewall while it runs, so it
 * only runs when asked: KOJY_SANDBOX_TEST=1 (CI runs it under sudo).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

const wanted = process.env.KOJY_SANDBOX_TEST === "1";
const isRoot = typeof process.getuid === "function" && process.getuid() === 0;
const run = wanted && isRoot;

type Sandbox = typeof import("../../apps/runner/src/sandbox.js");
type Egress = typeof import("../../apps/runner/src/egress.js");

describe.skipIf(!run)("bot sandbox isolation (S0)", () => {
  let sb: Sandbox;
  let eg: Egress;
  let root: string;
  let dirA: string;
  let dirB: string;
  let uidA: number;
  let server: net.Server;
  let localPort: number;

  /** Runs a little Python program as bot A; prints what happened. */
  const asBotA = async (code: string): Promise<string> => {
    const r = await sb.captureAs(uidA, "python3", ["-c", code], dirA, { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: dirA }, 20_000);
    return r.out.trim();
  };
  const connect = (host: string, port: number) => `
import socket, time
s = socket.socket(); s.settimeout(4); t = time.time()
try:
    s.connect((${JSON.stringify(host)}, ${port})); print("OPEN")
except Exception as e:
    print("BLOCKED", type(e).__name__, round(time.time() - t, 1))
`;

  beforeAll(async () => {
    process.env.RUNNER_SANDBOX = "on";
    process.env.RUNNER_SANDBOX_HELPER ??= "/usr/bin/setpriv";
    process.env.RUNNER_SANDBOX_UID_BASE = "41000";
    process.env.RUNNER_EGRESS = "on";
    sb = await import("../../apps/runner/src/sandbox.js");
    eg = await import("../../apps/runner/src/egress.js");
    root = mkdtempSync(path.join(tmpdir(), "kojy-sbx-"));
    dirA = path.join(root, "a");
    dirB = path.join(root, "b");
    mkdirSync(dirA);
    mkdirSync(dirB);
    writeFileSync(path.join(dirB, "secrets.env"), "DISCORD_TOKEN=bot-b-secret\n");
    const s = sb.initSandbox([root]);
    expect(s.enabled, s.reason).toBe(true);
    uidA = sb.sandboxUid(1);
    sb.grantDir(dirA, uidA);
    sb.grantDir(dirB, sb.sandboxUid(2));
    const e = eg.initEgress(true);
    expect(e.enabled, e.reason).toBe(true);
    eg.openForBot(uidA);
    // Stands in for Redis/Postgres/the API: a service listening on loopback.
    server = net.createServer((c) => { c.on("error", () => undefined); c.end("hello\n"); });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    localPort = (server.address() as net.AddressInfo).port;
  }, 30_000);

  afterAll(() => {
    try { eg?.closeForBot(uidA); eg?._removeEgressForTests(); } catch { /* best effort */ }
    server?.close();
    if (root) rmSync(root, { recursive: true, force: true });
  });

  it("runs bot code as its own unprivileged user", async () => {
    expect(await asBotA("import os; print(os.getuid(), os.geteuid())")).toBe(`${uidA} ${uidA}`);
  });

  it("lets a bot write its own folder", async () => {
    expect(await asBotA("open('mine.txt','w').write('x'); print('ok')")).toBe("ok");
  });

  it("can't read another bot's files", async () => {
    const out = await asBotA(`
try:
    print(open(${JSON.stringify(path.join(dirB, "secrets.env"))}).read())
except Exception as e:
    print("DENIED", type(e).__name__)
`);
    expect(out).toMatch(/^DENIED PermissionError/);
  });

  it("can't list the other bots' folders", async () => {
    const out = await asBotA(`
import os
try:
    print(os.listdir(${JSON.stringify(root)}))
except Exception as e:
    print("DENIED", type(e).__name__)
`);
    expect(out).toMatch(/^DENIED PermissionError/);
  });

  it("can't open a socket to a local service (Redis, Postgres, the API)", async () => {
    // The runner itself can: the service is really there.
    await new Promise<void>((resolve, reject) => {
      const c = net.connect(localPort, "127.0.0.1", () => { c.end(); resolve(); });
      c.on("data", () => undefined);
      c.on("error", reject);
    });
    for (const port of [localPort, 6379, 5432, 3001]) {
      expect(await asBotA(connect("127.0.0.1", port))).toMatch(/^BLOCKED/);
    }
  });

  it("can't reach the cloud metadata address, and the refusal is counted", async () => {
    const out = await asBotA(connect("169.254.169.254", 80));
    // Refused by the firewall at once, not a slow timeout.
    expect(out).toMatch(/^BLOCKED ConnectionRefusedError/);
    expect(eg.refusedCounts().get(uidA) ?? 0).toBeGreaterThan(0);
  });

  it("can't reach private networks", async () => {
    for (const host of ["10.0.0.1", "192.168.1.1", "172.17.0.1"]) {
      expect(await asBotA(connect(host, 80))).toMatch(/^BLOCKED ConnectionRefusedError/);
    }
  });

  it("can't fork-bomb past the process cap", async () => {
    const out = await asBotA(`
import resource; print(resource.getrlimit(resource.RLIMIT_NPROC)[0], resource.getrlimit(resource.RLIMIT_CORE)[0], resource.getrlimit(resource.RLIMIT_NOFILE)[0])
`);
    expect(out).toBe(`${sb.BOT_LIMITS.procs} 0 ${sb.BOT_LIMITS.files}`);
  });
});
