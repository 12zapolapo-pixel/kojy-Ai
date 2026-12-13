/**
 * The test room in the browser (step 16): the owner uses a copy of the bot
 * as themselves or as fake users, without touching the real room or server.
 *
 *   Highrise: the fake room (mockRoom.ts startLiveRoom) stays running and
 *             takes chat, whispers, joins, leaves, tips and emotes.
 *   Discord:  the fake Discord (discordtest.py, "serve") takes slash
 *             commands, messages, clicks on the bot's buttons and forms.
 *
 * One session per bot, in a temporary copy, stopped after 10 idle minutes.
 * Control messages ("testroom": start / send / stop / replay / save) come
 * from the website; everything that happens is appended to a Redis list
 * the website reads (testroom:<uuid>), with the state in testroom:<uuid>:state.
 * OWNERSHIP: apps/runner/src/agent
 */

import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { Redis } from "ioredis";
import { eq } from "drizzle-orm";
import { roomTests } from "@kojyai/db/schema";
import { RUNNER_REPLY_PREFIX, isStartCommand, projectDir } from "@kojyai/shared/projects";
import { createLogger } from "../logger.js";
import { grantDir, sandboxUid, spawnAs } from "../sandbox.js";
import { DISCORDTEST, LAUNCHER, TELEGRAMTEST } from "../supervisor.js";
import { normalizeEvents, startLiveRoom, type LiveRoom, type RoomEvent } from "./mockRoom.js";
import { cleanDiscordSteps, cleanTelegramSteps, projectCodeFiles, pythonTarget, type DiscordStep, type ToolContext } from "./tools.js";
import { platformOf } from "./report.js";

const log = createLogger("testroom");
export const TEST_ROOM_IDLE_MS = 10 * 60_000;
const MAX_LINES = 2000;
const MAX_SAVED_TESTS = 50;

export const testRoomKey = (uuid: string) => `testroom:${uuid}`;
export const testRoomStateKey = (uuid: string) => `testroom:${uuid}:state`;

/** One line of what happened, as the website shows it. */
export interface TestRoomLine {
  i: number;
  /** The session it belongs to. */
  s: string;
  t: number;
  /** event: someone did something · action: the bot did something · error · output: the bot printed · system: KojyAI says · discord: a fake-Discord event */
  kind: "event" | "action" | "error" | "output" | "system" | "discord";
  text: string;
  data?: Record<string, unknown>;
}

interface Session {
  id: string;
  platform: "highrise" | "discord" | "telegram";
  /** What the owner did, in order (for replay and save). */
  done: Array<RoomEvent | DiscordStep>;
  lastActive: number;
  n: number;
  stop: () => Promise<void>;
  send: (e: RoomEvent | DiscordStep) => void;
  people: () => string[];
}

type Reply = { ok: true; data: unknown } | { ok: false; message: string };

export class TestRooms {
  private sessions = new Map<string, Session>();
  private timer: NodeJS.Timeout;

  constructor(private redis: Redis, private contextFor: (uuid: string) => Promise<ToolContext | null>) {
    this.timer = setInterval(() => void this.reapIdle(), 60_000);
    this.timer.unref();
    void this.clearLeftovers();
  }

  /** Rooms that were running when the runner last stopped are gone: say so, so the website offers Start again. */
  private async clearLeftovers(): Promise<void> {
    try {
      let cursor = "0";
      do {
        const [next, keys] = await this.redis.scan(cursor, "MATCH", "testroom:*:state", "COUNT", 200);
        cursor = next;
        for (const key of keys) {
          const raw = await this.redis.get(key);
          const state = raw ? JSON.parse(raw) as Record<string, unknown> : null;
          if (state?.running) await this.redis.set(key, JSON.stringify({ ...state, running: false, ended: "runner_restarted" }), "EX", 3600);
        }
      } while (cursor !== "0");
    } catch (err) {
      log.warn({ err }, "Couldn't clear old test rooms");
    }
  }

  async handle(uuid: string, payload: Record<string, unknown> | undefined): Promise<void> {
    const requestId = typeof payload?.requestId === "string" && /^[0-9a-f-]{36}$/.test(payload.requestId) ? payload.requestId : null;
    let reply: Reply;
    try {
      reply = await this.answer(uuid, payload ?? {});
    } catch (err) {
      log.warn({ err, uuid }, "Test room request failed");
      reply = { ok: false, message: `The test room couldn't do that: ${(err as Error).message.slice(0, 200)}` };
    }
    if (requestId) await this.redis.publish(`${RUNNER_REPLY_PREFIX}${requestId}`, JSON.stringify(reply)).catch(() => undefined);
  }

  private async answer(uuid: string, p: Record<string, unknown>): Promise<Reply> {
    const op = String(p.op ?? "");
    const s = this.sessions.get(uuid);
    switch (op) {
      case "start": return this.start(uuid, []);
      case "replay": {
        if (!s?.done.length) return { ok: false, message: "Nothing to replay yet: do something in the test room first." };
        return this.start(uuid, [...s.done]);
      }
      case "send": {
        if (!s) return { ok: false, message: "The test room isn't running. Start it first." };
        const event = s.platform === "highrise" ? normalizeEvents([p.event])[0] : s.platform === "telegram" ? cleanTelegramSteps([p.event])[0] : cleanDiscordSteps([p.event])[0];
        if (!event || (s.platform !== "highrise" && Object.keys(event).length <= 1)) return { ok: false, message: "That isn't something the test room can do." };
        s.lastActive = Date.now();
        s.done.push(event);
        s.send(event);
        await this.saveState(uuid, s);
        return { ok: true, data: { sent: true } };
      }
      case "stop": {
        if (s) await this.stopSession(uuid, "Stopped.");
        return { ok: true, data: { stopped: true } };
      }
      case "save": return this.save(uuid, s, String(p.name ?? "").trim().slice(0, 80));
      default: return { ok: false, message: `Unknown test room request: ${op}` };
    }
  }

  private async push(uuid: string, s: Pick<Session, "n" | "id">, kind: TestRoomLine["kind"], text: string, data?: Record<string, unknown>): Promise<void> {
    const line: TestRoomLine = { i: ++s.n, s: s.id, t: Date.now(), kind, text: text.slice(0, 2000), ...(data ? { data } : {}) };
    const key = testRoomKey(uuid);
    await this.redis.multi().rpush(key, JSON.stringify(line)).ltrim(key, -MAX_LINES, -1).expire(key, 3600).exec().catch(() => undefined);
  }

  private async saveState(uuid: string, s: Session | null, extra: Record<string, unknown> = {}): Promise<void> {
    const state = s ? { session: s.id, platform: s.platform, running: true, people: s.people(), steps: s.done.length, lastActive: s.lastActive, ...extra }
      : { running: false, ...extra };
    if (!s && typeof extra.session !== "string") delete (state as Record<string, unknown>).session;
    await this.redis.set(testRoomStateKey(uuid), JSON.stringify(state), "EX", 3600).catch(() => undefined);
  }

  private async start(uuid: string, replay: Array<RoomEvent | DiscordStep>): Promise<Reply> {
    if (this.sessions.has(uuid)) await this.stopSession(uuid, replay.length ? "Restarting to replay…" : "Restarting…");
    const ctx = await this.contextFor(uuid);
    if (!ctx) return { ok: false, message: "Bot not found." };
    const entry = ctx.project.entrypoint;
    if (!entry) return { ok: false, message: "Set what starts the bot first (Kojy can do it)." };
    const platform: Session["platform"] = !isStartCommand(entry) ? "highrise" : platformOf(entry, projectCodeFiles(uuid)) === "telegram" ? "telegram" : "discord";
    if (platform !== "highrise" && !pythonTarget(entry)) return { ok: false, message: "The test room runs Highrise bots and Python Discord and Telegram bots for now." };

    await this.redis.del(testRoomKey(uuid)).catch(() => undefined);
    const id = randomUUID();
    const counter = { n: 0, id };
    await this.push(uuid, counter, "system", replay.length ? `Replaying ${replay.length} step${replay.length === 1 ? "" : "s"} on the code as it is now…` : "Starting a copy of the bot (the real one isn't touched)…");
    const dir = projectDir(uuid);
    const python = await ctx.supervisor.ensureVenv(uuid, dir, ctx.project.id);
    const env = await ctx.supervisor.botEnv(ctx.project, python, dir);
    const uid = sandboxUid(ctx.project.id);
    let session: Session;

    if (platform === "highrise") {
      let room: LiveRoom;
      try {
        room = await startLiveRoom({
          uid, projectDir: dir, python, launcher: LAUNCHER, entrypoint: entry, env, moderator: true,
          onLine: (kind, text) => void this.push(uuid, counter, kind, text),
        });
      } catch (err) {
        await this.push(uuid, counter, "error", `The bot couldn't start: ${(err as Error).message}`);
        return { ok: false, message: (err as Error).message };
      }
      session = {
        id, platform, done: [], lastActive: Date.now(), get n() { return counter.n; }, set n(v) { counter.n = v; },
        send: (e) => room.send(e as RoomEvent), stop: () => room.stop(), people: () => room.people(),
      };
      void room.connected.then(() => this.push(uuid, counter, "system", "The bot is in the test room. You're “tester”; pick someone else to act as them."));
      void room.exited.then((code) => {
        if (this.sessions.get(uuid)?.id !== id) return;
        this.sessions.delete(uuid);
        void this.push(uuid, counter, "error", `The bot stopped (exit code ${code}).`).then(() => this.saveState(uuid, null, { ended: "exited" }));
      });
    } else {
      // Never the real token: the fake Discord doesn't need one, and the bot must not log in a second time.
      if (platform === "telegram") Object.assign(env, { TELEGRAM_TOKEN: "123456:kojy-test-token", TELEGRAM_BOT_TOKEN: "123456:kojy-test-token", BOT_TOKEN: "123456:kojy-test-token", KOJY_TELEGRAM_TEST: JSON.stringify({ steps: [], serve: true }), PYTHONUNBUFFERED: "1" });
      else Object.assign(env, { DISCORD_TOKEN: "kojy-test-token", DISCORD_BOT_TOKEN: "kojy-test-token", KOJY_DISCORD_TEST: JSON.stringify({ steps: [], serve: true }), PYTHONUNBUFFERED: "1" });
      delete env.KOJY_ENTRY;
      const work = mkdtempSync(path.join(tmpdir(), "kojy-discord-room-"));
      cpSync(dir, work, { recursive: true, filter: (src) => !/[/\\](\.git|node_modules|__pycache__)$/.test(src) });
      grantDir(work, uid);
      const { child, kill } = spawnAs(uid, python, [platform === "telegram" ? TELEGRAMTEST : DISCORDTEST, ...pythonTarget(entry)!], { cwd: work, env: { ...env, HOME: work }, stdio: ["pipe", "pipe", "pipe"] });
      let buf = "";
      child.stdout?.on("data", (chunk: Buffer) => {
        buf += chunk.toString("utf8");
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl);
          buf = buf.slice(nl + 1);
          if (line.startsWith("KOJY_EVENT ")) {
            try {
              const e = JSON.parse(line.slice(11)) as Record<string, unknown>;
              void this.push(uuid, counter, "discord", String(e.kind ?? ""), e);
            } catch { /* a cut-off line */ }
          } else if (line.trim()) void this.push(uuid, counter, "output", line.slice(0, 400));
        }
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        for (const l of chunk.toString("utf8").split("\n")) if (l.trim()) void this.push(uuid, counter, "error", l.slice(0, 400));
      });
      let ended = false;
      const exited = new Promise<void>((r) => child.once("exit", () => { ended = true; r(); }));
      void exited.then(() => {
        rmSync(work, { recursive: true, force: true });
        if (this.sessions.get(uuid)?.id !== id) return;
        this.sessions.delete(uuid);
        void this.push(uuid, counter, "error", "The bot stopped.").then(() => this.saveState(uuid, null, { ended: "exited" }));
      });
      session = {
        id, platform, done: [], lastActive: Date.now(), get n() { return counter.n; }, set n(v) { counter.n = v; },
        send: (e) => { if (!ended) child.stdin?.write(`${JSON.stringify(e)}\n`); },
        stop: async () => {
          if (ended) return;
          child.stdin?.end();
          const t = setTimeout(() => kill("SIGKILL"), 3000);
          await exited;
          clearTimeout(t);
        },
        people: () => ["tester", "amy", "bob"],
      };
    }
    this.sessions.set(uuid, session);
    await this.saveState(uuid, session);
    if (replay.length) void this.replay(uuid, session, replay);
    return { ok: true, data: { session: id, platform } };
  }

  /** The same steps again, a few seconds apart (Highrise waits for the bot to be in the room). */
  private async replay(uuid: string, s: Session, steps: Array<RoomEvent | DiscordStep>): Promise<void> {
    await new Promise((r) => setTimeout(r, s.platform === "highrise" ? 4000 : 500));
    for (const e of steps) {
      if (this.sessions.get(uuid)?.id !== s.id) return;
      s.done.push(e);
      s.send(e);
      await this.saveState(uuid, s);
      await new Promise((r) => setTimeout(r, 2500));
    }
  }

  private async save(uuid: string, s: Session | undefined, name: string): Promise<Reply> {
    if (!s?.done.length) return { ok: false, message: "Do something in the test room first, then save it." };
    if (!name) return { ok: false, message: "Give the test a name." };
    if (s.platform !== "highrise") return { ok: false, message: "Saved tests run in the fake Highrise room; for a Discord bot, ask Kojy to save this as a test." };
    const ctx = await this.contextFor(uuid);
    if (!ctx) return { ok: false, message: "Bot not found." };
    const existing = await ctx.db.select({ name: roomTests.name }).from(roomTests).where(eq(roomTests.projectId, ctx.project.id));
    if (existing.length >= MAX_SAVED_TESTS && !existing.some((x) => x.name === name)) return { ok: false, message: `This bot already has ${MAX_SAVED_TESTS} saved tests.` };
    const events = s.done as RoomEvent[];
    await ctx.db.insert(roomTests).values({ projectId: ctx.project.id, name, events: events as unknown as Record<string, unknown>[], expect: [], moderator: true })
      .onConflictDoUpdate({ target: [roomTests.projectId, roomTests.name], set: { events: events as unknown as Record<string, unknown>[], updatedAt: new Date() } });
    await this.push(uuid, s, "system", `Saved as the test “${name}”: Kojy runs it again after every change (run_saved_tests).`);
    return { ok: true, data: { saved: name } };
  }

  private async stopSession(uuid: string, why: string): Promise<void> {
    const s = this.sessions.get(uuid);
    if (!s) return;
    this.sessions.delete(uuid);
    await s.stop().catch(() => undefined);
    await this.push(uuid, s, "system", why);
    await this.saveState(uuid, null, { steps: s.done.length, session: s.id });
  }

  private async reapIdle(): Promise<void> {
    for (const [uuid, s] of this.sessions) {
      if (Date.now() - s.lastActive > TEST_ROOM_IDLE_MS) await this.stopSession(uuid, "Stopped after 10 idle minutes. Start it again any time.");
    }
  }

  async shutdown(): Promise<void> {
    clearInterval(this.timer);
    for (const uuid of [...this.sessions.keys()]) await this.stopSession(uuid, "Stopped (the runner is restarting).");
  }
}
