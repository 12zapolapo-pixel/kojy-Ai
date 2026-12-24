/**
 * Integration Tests — the alert watcher against real Postgres: a bot that
 * restarts every few minutes is one alert and one notification, not one every
 * time a restart falls out of the count (3,417 of them in ten days,
 * 2026-12); and old notifications are tidied away. Skips without DATABASE_URL.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";
import { createDb, tidyNotifications, type Database } from "../../packages/db/src/index.js";
import { AlertWatcher } from "../../apps/runner/src/alerts.js";

const DB_URL = process.env.DATABASE_URL ?? "";
const test = DB_URL ? it : it.skip;
const MIN = 60_000;

let db: Database;
let sqlc: pg.Client;
let end: () => Promise<void> = async () => undefined;
const owner = 910_000_000 + Math.floor(Math.random() * 1_000_000);
let bot = 0;

const bell = async () => (await sqlc.query<{ title: string }>("SELECT title FROM notifications WHERE user_id = $1 ORDER BY id", [owner])).rows.map((r) => r.title);
const alerts = async () => (await sqlc.query<{ kind: string; open: boolean; sent: boolean }>("SELECT kind, closed_at IS NULL AS open, sent_at IS NOT NULL AS sent FROM bot_alerts WHERE project_id = $1 ORDER BY id", [bot])).rows;
const set = (cols: string, ...v: unknown[]) => sqlc.query(`UPDATE bot_projects SET ${cols} WHERE id = ${bot}`, v);

/** Ticks once a minute from `from` to `to`, calling `each` first (minutes since the start). */
async function run(w: AlertWatcher, start: number, from: number, to: number, each: (m: number) => Promise<unknown> = async () => undefined): Promise<void> {
  for (let m = from; m < to; m++) { await each(m); await w.tick(start + m * MIN); }
}

beforeAll(async () => {
  if (!DB_URL) return;
  const made = await createDb({ url: DB_URL, max: 2, log: { info: () => undefined, warn: () => undefined } });
  db = made.db;
  sqlc = new pg.Client({ connectionString: DB_URL });
  await sqlc.connect();
  end = async () => { await sqlc.end(); await made.pool.end(); };
});
const clean = async () => {
  if (bot) await sqlc.query("DELETE FROM bot_alerts WHERE project_id = $1", [bot]);
  await sqlc.query("DELETE FROM notifications WHERE user_id = $1", [owner]);
  await sqlc.query("DELETE FROM bot_projects WHERE owner_id = $1", [owner]);
};
beforeEach(async () => {
  if (!DB_URL) return;
  await clean();
  const r = await sqlc.query<{ id: number }>(`INSERT INTO bot_projects (uuid, org_id, owner_id, name, desired_state, status, restart_count)
    VALUES (gen_random_uuid(), 1, $1, 'Japalo', 'running', 'running', 0) RETURNING id`, [owner]);
  bot = r.rows[0]!.id;
});
afterAll(async () => { if (!DB_URL) return; await clean(); await end(); });

describe("alerts", () => {
  test("a bot restarting every 3 minutes for 5 hours: one alert, one notification", async () => {
    const start = Date.now(), w = new AlertWatcher(db);
    await run(w, start, 0, 300, (m) => (m % 3 === 0 ? set("restart_count = restart_count + 1") : Promise.resolve()));
    expect(await alerts()).toEqual([{ kind: "crash_loop", open: true, sent: true }]);
    expect(await bell()).toEqual([expect.stringMatching(/^Japalo keeps crashing/)]);
    // It settles: closed after 10 quiet minutes, not before.
    await run(w, start, 300, 305);
    expect((await alerts())[0]!.open).toBe(true);
    await run(w, start, 305, 312);
    expect((await alerts())[0]!.open).toBe(false);
  }, 60_000);

  test("back within hours: noted, but the owner isn't told again until it has lasted", async () => {
    const start = Date.now(), w = new AlertWatcher(db);
    const crash = (m: number) => (m % 2 === 0 ? set("restart_count = restart_count + 1") : Promise.resolve());
    await run(w, start, 0, 12, crash);
    await run(w, start, 12, 30);
    await run(w, start, 30, 60, crash);
    expect((await alerts()).map((a) => [a.open, a.sent])).toEqual([[false, true], [true, false]]);
    expect(await bell()).toHaveLength(1);
    await run(w, start, 6 * 60 + 5, 6 * 60 + 25, crash);
    expect(await bell()).toHaveLength(2);
  }, 60_000);

  test("started afresh by the owner: the alert closes at once", async () => {
    const start = Date.now(), w = new AlertWatcher(db);
    await run(w, start, 0, 8, () => set("restart_count = restart_count + 1"));
    expect((await alerts())[0]!.open).toBe(true);
    await set("restart_count = 0");
    await run(w, start, 8, 9);
    expect((await alerts())[0]!.open).toBe(false);
  }, 30_000);

  test("going up and down all day: told once per half hour at most", async () => {
    const start = Date.now(), w = new AlertWatcher(db);
    await run(w, start, 0, 120, (m) => set("status = $1", m % 10 < 5 ? "error" : "running"));
    const down = (await bell()).filter((t) => /is down/.test(t));
    expect(down.length).toBeGreaterThanOrEqual(3);
    expect(down.length).toBeLessThanOrEqual(4);
  }, 60_000);

  test("old notifications and alerts are tidied: 90 days, and the newest 500 a person", async () => {
    await sqlc.query("INSERT INTO notifications (user_id, type, title, body) SELECT $1, 'bot_offline', 'n' || g, '' FROM generate_series(1, 620) g", [owner]);
    await sqlc.query("UPDATE notifications SET created_at = now() - interval '91 days' WHERE user_id = $1 AND title = 'n620'", [owner]);
    await sqlc.query("INSERT INTO bot_alerts (project_id, kind, opened_at, closed_at) VALUES ($1, 'down', now() - interval '100 days', now() - interval '99 days'), ($1, 'down', now() - interval '99 days', NULL), ($1, 'down', now() - interval '2 days', now())", [bot]);
    await tidyNotifications(db);
    const left = await bell();
    expect(left).toHaveLength(500);
    expect(left[left.length - 1]).toBe("n619");
    expect((await alerts()).map((a) => a.open)).toEqual([true, false]);
  });
});
