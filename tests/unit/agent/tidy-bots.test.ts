/** The daily tidy per bot: undo copies over their limit, and download caches nobody used for a day. Never the bot's own files. */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

const BOT = "55555555-5555-4555-8555-555555555555", LINKED = "66666666-6666-4666-8666-666666666666";
const DAY = 86_400_000, MB = 1024 * 1024;
let root: string, projects: string;
let tidy: typeof import("../../../apps/runner/src/tidy.js");

beforeAll(async () => {
  root = mkdtempSync(path.join(os.tmpdir(), "kojy-tidy-"));
  projects = path.join(root, "projects");
  vi.stubEnv("PROJECTS_DIR", projects);
  vi.stubEnv("KOJY_SNAPSHOTS_MB", "20");
  vi.resetModules();
  tidy = await import("../../../apps/runner/src/tidy.js");
});
afterAll(() => { vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true }); });

const put = (rel: string, size = 10) => { const f = path.join(root, rel); mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, Buffer.alloc(size, 1)); return f; };
const age = (dir: string, days: number) => { const t = (Date.now() - days * DAY) / 1000; for (const d of ["", "tmp", "index-v5", "content-v2"]) if (existsSync(path.join(dir, d))) utimesSync(path.join(dir, d), t, t); };

it("trims undo copies and old download caches; leaves fresh caches and everything else", async () => {
  put(`projects/${BOT}/bot.py`);
  put(`projects/${BOT}/data/players.db`);
  put(`projects/${BOT}/.npm/_cacache/content-v2/a`, 60 * MB);
  put(`projects/${BOT}/.npm/other/keep.txt`);
  put(`projects/${BOT}/.cache/pip/http/b`, 60 * MB);
  for (let i = 1; i <= 6; i++) put(`projects/.snapshots/${BOT}/${1_700_000_000_000 + i}.zip`, 8 * MB);
  // A bot whose "cache" is a link to somewhere else.
  const outside = path.dirname(put("outside/content-v2/precious", 60 * MB));
  mkdirSync(path.join(projects, LINKED, ".npm"), { recursive: true });
  symlinkSync(path.dirname(outside), path.join(projects, LINKED, ".npm/_cacache"));
  age(path.join(projects, BOT, ".npm/_cacache"), 3); age(path.dirname(outside), 3);

  const done = await tidy.tidyBots([{ id: 1, uuid: BOT }, { id: 2, uuid: LINKED }], projects);
  expect(done.cachesMb).toBe(60);
  expect(done.copiesMb).toBe(24);
  expect(existsSync(path.join(projects, BOT, ".npm/_cacache"))).toBe(false);
  expect(existsSync(path.join(projects, BOT, ".cache/pip/http/b"))).toBe(true); // used today
  for (const f of ["bot.py", "data/players.db", ".npm/other/keep.txt"]) expect(existsSync(path.join(projects, BOT, f))).toBe(true);
  expect(existsSync(path.join(outside, "precious"))).toBe(true);
  expect(readdirSync(path.join(projects, ".snapshots", BOT)).sort()).toEqual([4, 5, 6].map((i) => `${1_700_000_000_000 + i}.zip`)); // the newest 3
});
