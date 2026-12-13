/**
 * Step 9: bot files in one place, and one runner at a time.
 * The lock runs on a small in-memory Redis stand-in always, and on a real
 * Redis too when RATE_LIMIT_TEST_REDIS_URL or REDIS_URL is set.
 */
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Redis } from "ioredis";
import { workspaceRoot, folderId, folderMismatch, FOLDER_ID_FILE } from "../../../packages/shared/src/projects/folders.js";
import { RunnerLock, LOCK_KEY, type LockRedis, type RunnerIdentity } from "../../../apps/runner/src/runnerLock.js";

const tmp = mkdtempSync(path.join(tmpdir(), "kojy-one-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe("one folder for bot files", () => {
  it("the default is found from any folder inside the checkout", () => {
    const repo = workspaceRoot();
    expect(repo).not.toBeNull();
    // The API, the runner and the worker start in different folders; all find the same root.
    for (const sub of ["apps/api", "apps/runner/src", "packages/shared"]) expect(workspaceRoot(path.join(repo!, sub))).toBe(repo);
    expect(workspaceRoot(tmp)).toBeNull();
  });

  it("a folder gets an id once and keeps it", () => {
    const dir = path.join(tmp, "projects");
    expect(folderId(dir, false)).toBeNull();
    const id = folderId(dir, true)!;
    expect(id).toMatch(/^[a-f0-9]{24}$/);
    expect(folderId(dir, true)).toBe(id);
    expect(readFileSync(path.join(dir, FOLDER_ID_FILE), "utf8").trim()).toBe(id);
  });

  it("the runner's folder must be the one the website announced", () => {
    const api = { id: "a".repeat(24), path: "/app/projects", at: 1 };
    expect(folderMismatch({ path: "/app/projects", id: "a".repeat(24) }, api)).toBeNull();
    // The same folder mounted at another path is fine: the id decides.
    expect(folderMismatch({ path: "/data/bots", id: "a".repeat(24) }, api)).toBeNull();
    // Nothing announced yet: can't tell, so no complaint.
    expect(folderMismatch({ path: "/x", id: null }, null)).toBeNull();
    const empty = folderMismatch({ path: "/home/me/kojy/data/projects", id: null }, api)!;
    expect(empty).toContain("The website keeps bot files in /app/projects, but this runner's PROJECTS_DIR is /home/me/kojy/data/projects, which the website has never used");
    expect(empty).toContain("Set PROJECTS_DIR to the same folder for both");
    expect(folderMismatch({ path: "/app/projects", id: "b".repeat(24) }, api)).toContain("the same path, but a different folder");
  });
});

/** Just enough of Redis for the lock: SET NX PX, GET, and its two scripts. */
class FakeRedis implements LockRedis {
  private value: string | null = null;
  private expires = 0;
  constructor(private now: () => number) {}
  private live() { if (this.value !== null && this.expires <= this.now()) this.value = null; return this.value; }
  async set(_k: string, v: string, _px: "PX", ms: number, _nx: "NX") {
    if (this.live() !== null) return null;
    this.value = v; this.expires = this.now() + ms;
    return "OK";
  }
  async get() { return this.live(); }
  async eval(script: string, _n: number, _k: string, value: string | number, ms?: string | number) {
    if (this.live() !== value) return 0;
    if (script.includes("pexpire")) { this.expires = this.now() + Number(ms); return 1; }
    this.value = null;
    return 1;
  }
}

const who = (id: string): RunnerIdentity => ({ id, host: "test", pid: 1, startedAt: 0 });

function lockScenarios(name: string, make: () => { redis: LockRedis; advance: (ms: number) => Promise<void>; ttl: number }) {
  describe(`one runner at a time (${name})`, () => {
    it("a second runner waits while the first holds the lock", async () => {
      const { redis } = make();
      const a = new RunnerLock(redis, who("a"));
      const b = new RunnerLock(redis, who("b"));
      expect(await a.tryAcquire()).toBe(true);
      expect(await b.tryAcquire()).toBe(false);
      expect((await b.holder())?.id).toBe("a");
      await a.release();
    });

    it("a clean stop hands over at once", async () => {
      const { redis } = make();
      const a = new RunnerLock(redis, who("a"));
      const b = new RunnerLock(redis, who("b"));
      await a.tryAcquire();
      await a.release();
      expect(await b.tryAcquire()).toBe(true);
      await b.release();
    });

    it("when the first runner dies, the second takes over after the lock expires", async () => {
      const { redis, advance, ttl } = make();
      const a = new RunnerLock(redis, who("a"), { ttlMs: ttl, renewMs: 50, pollMs: 50 });
      const b = new RunnerLock(redis, who("b"), { ttlMs: ttl, renewMs: 50, pollMs: 50 });
      await a.tryAcquire(); // and then never renews: it died
      expect(await b.tryAcquire()).toBe(false);
      await advance(ttl + 50);
      expect(await b.tryAcquire()).toBe(true);
      // The first one comes back: its renewal fails, so it knows to stop.
      expect(await a.renew()).toBe(false);
      expect(await b.renew()).toBe(true);
      // And its release doesn't remove the new runner's lock.
      await a.release();
      expect((await b.holder())?.id).toBe("b");
      await b.release();
    });

    it("a runner too busy to renew takes its expired lock back, unless another runner has it", async () => {
      const { redis, advance, ttl } = make();
      const a = new RunnerLock(redis, who("a"), { ttlMs: ttl, renewMs: 50, pollMs: 50 });
      const b = new RunnerLock(redis, who("b"), { ttlMs: ttl, renewMs: 50, pollMs: 50 });
      await a.tryAcquire();
      expect((await a.keep()).state).toBe("kept");
      await advance(ttl + 50); // a was stuck: nobody renewed, nobody else took it
      expect((await a.keep()).state).toBe("retaken");
      expect((await a.holder())?.id).toBe("a");
      expect(await b.tryAcquire()).toBe(false);
      await advance(ttl + 50); // stuck again, and this time b takes over first
      expect(await b.tryAcquire()).toBe(true);
      const r = await a.keep();
      expect(r.state).toBe("lost");
      expect(r.state === "lost" && r.holder?.id).toBe("b");
      await a.release();
      expect((await b.holder())?.id).toBe("b");
      await b.release();
    });

    it("renewing keeps the lock past its expiry", async () => {
      const { redis, advance, ttl } = make();
      const a = new RunnerLock(redis, who("a"), { ttlMs: ttl, renewMs: 50, pollMs: 50 });
      const b = new RunnerLock(redis, who("b"), { ttlMs: ttl, renewMs: 50, pollMs: 50 });
      await a.tryAcquire();
      for (let i = 0; i < 3; i++) { await advance(ttl / 2); expect(await a.renew()).toBe(true); }
      expect(await b.tryAcquire()).toBe(false);
      await a.release();
    });
  });
}

lockScenarios("in memory", () => {
  let t = 1_000_000;
  return { redis: new FakeRedis(() => t), advance: async (ms) => { t += ms; }, ttl: 20_000 };
});

const URL = process.env.RATE_LIMIT_TEST_REDIS_URL ?? process.env.REDIS_URL ?? "";
let real: Redis | undefined;
beforeAll(async () => {
  if (URL) { real = new Redis(URL); await real.del(LOCK_KEY); }
  else if (process.env.REQUIRE_REDIS_TESTS === "true") throw new Error("REQUIRE_REDIS_TESTS is set but no REDIS_URL was given");
});
afterAll(async () => { await real?.del(LOCK_KEY); await real?.quit(); });
if (URL) lockScenarios("Redis", () => ({ redis: real!, advance: (ms) => new Promise((r) => setTimeout(r, ms)), ttl: 300 }));

describe("waiting for the lock", () => {
  it("acquire() tells who holds it once, then gets it when it's free", async () => {
    const redis = new FakeRedis(() => 0);
    const a = new RunnerLock(redis, who("a"), { ttlMs: 1000, renewMs: 10, pollMs: 5 });
    const b = new RunnerLock(redis, who("b"), { ttlMs: 1000, renewMs: 10, pollMs: 5 });
    await a.tryAcquire();
    const told: (string | undefined)[] = [];
    const waiting = b.acquire((h) => told.push(h?.id));
    await new Promise((r) => setTimeout(r, 30));
    expect(told).toEqual(["a"]);
    await a.release();
    expect(await waiting).toBe(true);
    expect(b.isHeld).toBe(true);
  });

  it("gives up when told to stop", async () => {
    const redis = new FakeRedis(() => 0);
    const a = new RunnerLock(redis, who("a"));
    await a.tryAcquire();
    let stop = false;
    const b = new RunnerLock(redis, who("b"), { ttlMs: 1000, renewMs: 10, pollMs: 5 });
    const waiting = b.acquire(() => undefined, () => stop);
    stop = true;
    expect(await waiting).toBe(false);
  });
});
