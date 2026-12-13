/**
 * Only one runner works at a time.
 *
 * Before: two runners could start at once (a leftover one during testing
 * answered every chat message a second time, and both started the same bots).
 * Now a runner holds a Redis lock with a short expiry that it keeps renewing.
 * A second runner waits; when the first stops (or dies and its lock expires)
 * it takes over within LOCK_TTL_MS + POLL_MS. A runner that finds its lock
 * taken by another stops its bots and exits, so two never run side by side.
 * One whose lock merely expired (it was too busy to renew) takes it back.
 */

import { randomBytes } from "node:crypto";
import os from "node:os";

export const LOCK_KEY = "runner:lock";
export const LOCK_TTL_MS = 20_000;
export const RENEW_MS = 5_000;
export const POLL_MS = 5_000;

export interface RunnerIdentity { id: string; host: string; pid: number; startedAt: number }

/** The few Redis commands the lock needs (ioredis has them). */
export interface LockRedis {
  set(key: string, value: string, px: "PX", ms: number, nx: "NX"): Promise<unknown>;
  get(key: string): Promise<string | null>;
  eval(script: string, keys: number, ...args: (string | number)[]): Promise<unknown>;
}

const RENEW = "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[2]) else return 0 end";
const RELEASE = "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";

export function runnerIdentity(): RunnerIdentity {
  return { id: randomBytes(6).toString("hex"), host: os.hostname(), pid: process.pid, startedAt: Date.now() };
}

export function describeRunner(r: RunnerIdentity): string {
  return `runner ${r.id} on ${r.host} (pid ${r.pid}, started ${new Date(r.startedAt).toISOString().slice(0, 16).replace("T", " ")} UTC)`;
}

export class RunnerLock {
  private readonly value: string;
  private timer: NodeJS.Timeout | null = null;
  private held = false;

  constructor(private redis: LockRedis, readonly me: RunnerIdentity = runnerIdentity(), private opts = { ttlMs: LOCK_TTL_MS, renewMs: RENEW_MS, pollMs: POLL_MS }) {
    this.value = JSON.stringify(me);
  }

  get isHeld(): boolean { return this.held; }

  /** Who holds the lock now (null: nobody). */
  async holder(): Promise<RunnerIdentity | null> {
    const raw = await this.redis.get(LOCK_KEY);
    if (!raw) return null;
    try { return JSON.parse(raw) as RunnerIdentity; } catch { return null; }
  }

  async tryAcquire(): Promise<boolean> {
    const ok = (await this.redis.set(LOCK_KEY, this.value, "PX", this.opts.ttlMs, "NX")) === "OK";
    if (ok) this.held = true;
    return ok;
  }

  /**
   * Waits until this runner holds the lock. `waiting` is told who holds it
   * (once per holder). Resolves false when `stop()` says to give up.
   */
  async acquire(waiting: (holder: RunnerIdentity | null) => void, stop: () => boolean = () => false): Promise<boolean> {
    let told = "";
    for (;;) {
      if (stop()) return false;
      try {
        if (await this.tryAcquire()) return true;
        const h = await this.holder();
        const key = h?.id ?? "?";
        if (key !== told) { told = key; waiting(h); }
      } catch { /* Redis not reachable: try again */ }
      await new Promise((r) => setTimeout(r, this.opts.pollMs));
    }
  }

  /**
   * One renewal step. "kept": still ours. "retaken": it had expired with no
   * other runner holding it (this one was too busy to renew in time, e.g. a
   * slow disk under memory pressure) and this runner took it back. "lost":
   * another runner holds it now. "unknown": Redis didn't answer.
   */
  async keep(): Promise<{ state: "kept" | "retaken" | "unknown" } | { state: "lost"; holder: RunnerIdentity | null }> {
    const ok = await this.renew();
    if (ok === true) return { state: "kept" };
    if (ok === null) return { state: "unknown" };
    try {
      if (await this.tryAcquire()) return { state: "retaken" };
    } catch {
      return { state: "unknown" };
    }
    return { state: "lost", holder: await this.holder().catch(() => null) };
  }

  /**
   * Keeps the lock alive; `lost` is called once if another runner has it now.
   * `retaken` (optional) is told when an expired lock was taken back.
   */
  keepAlive(lost: (holder: RunnerIdentity | null) => void, retaken?: () => void): void {
    if (this.timer) return;
    let busy = false;
    this.timer = setInterval(() => {
      if (busy) return;
      busy = true;
      void this.keep().then((r) => {
        if (r.state === "retaken") retaken?.();
        if (r.state !== "lost") return;
        this.stopRenewing();
        this.held = false;
        lost(r.holder);
      }).finally(() => { busy = false; });
    }, this.opts.renewMs);
    this.timer.unref();
  }

  /** true: renewed; false: someone else holds it (or it expired); null: Redis didn't answer. */
  async renew(): Promise<boolean | null> {
    try {
      return Number(await this.redis.eval(RENEW, 1, LOCK_KEY, this.value, this.opts.ttlMs)) === 1;
    } catch {
      // Unreachable Redis isn't a lost lock: the other runner can't take it either.
      return null;
    }
  }

  stopRenewing(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** On a clean shutdown: hand over right away instead of after the expiry. */
  async release(): Promise<void> {
    this.stopRenewing();
    if (!this.held) return;
    this.held = false;
    await this.redis.eval(RELEASE, 1, LOCK_KEY, this.value).catch(() => undefined);
  }
}
