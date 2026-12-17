/**
 * Step 10: every bot is backed up, not only the database.
 *
 * The acceptance test: a bot folder (code, data/, a SQLite bot.db that a
 * "running bot" is still writing to) is saved, the folder is deleted, and
 * restoring brings everything back, rows in bot.db included. Also: restores
 * can be undone, 14 nights are kept, leftover -wal files don't survive a
 * restore, uploads ignore the backup's notes, and the worker refuses to back
 * up a folder that isn't the website's.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { zipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const root = mkdtempSync(path.join(tmpdir(), "kojy-bot-backups-"));
const BOT = "11111111-2222-4333-8444-555555555555";
const OTHER = "99999999-2222-4333-8444-555555555555";
const NO_FOLDER = "77777777-2222-4333-8444-555555555555";

type Backups = typeof import("../../../packages/shared/src/projects/backups.js");
type Files = typeof import("../../../packages/shared/src/projects/files.js");
type Worker = typeof import("../../../apps/worker/src/processors/botBackups.js");
let b: Backups;
let f: Files;
let w: Worker;
let dir: string;
// Vite can't import node:sqlite; require works.
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

const rows = (file: string) => {
  const db = new DatabaseSync(file, { readOnly: true });
  try { return db.prepare("select name, coins from players order by name").all() as { name: string; coins: number }[]; }
  finally { db.close(); }
};

beforeAll(async () => {
  process.env.PROJECTS_DIR = path.join(root, "projects");
  process.env.BACKUP_DIR = path.join(root, "backups");
  vi.resetModules();
  f = await import("../../../packages/shared/src/projects/files.js");
  b = await import("../../../packages/shared/src/projects/backups.js");
  w = await import("../../../apps/worker/src/processors/botBackups.js");
  dir = path.join(root, "projects", BOT);
  mkdirSync(path.join(dir, "data"), { recursive: true });
  writeFileSync(path.join(dir, "bot.py"), "print('hi')\n");
  writeFileSync(path.join(dir, "data", "settings.json"), '{"prefix":"!"}');
  mkdirSync(path.join(dir, "__pycache__"));
  writeFileSync(path.join(dir, "__pycache__", "bot.cpython-311.pyc"), "junk");
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("a bot's nightly copy", () => {
  it("deleting a bot folder and restoring it brings back its code, data/ and bot.db rows", async () => {
    // The "running bot": WAL mode, rows still in the -wal file, connection open.
    const live = new DatabaseSync(path.join(dir, "bot.db"));
    live.exec("PRAGMA journal_mode = WAL; CREATE TABLE players(name TEXT PRIMARY KEY, coins INT);");
    live.exec("INSERT INTO players VALUES ('amy', 50), ('bo', 7)");
    expect(existsSync(path.join(dir, "bot.db-wal"))).toBe(true);

    const night = Date.UTC(2026, 11, 11, 2, 0, 0);
    const result = await b.backupAllBots([{ uuid: BOT, name: "Japalo" }, { uuid: NO_FOLDER, name: "Empty" }], night);
    live.close();
    expect(result).toMatchObject({ night: "2026-12-11", bots: 2, saved: 1, empty: 1, failed: [] });
    expect(existsSync(path.join(root, "backups", "bots", "2026-12-11", `${BOT}.zip`))).toBe(true);
    expect(existsSync(path.join(root, "projects", NO_FOLDER))).toBe(false); // no folder made for it

    const kept = b.listBotBackups(BOT);
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({ id: "2026-12-11", kind: "nightly", name: "Japalo", databases: ["bot.db"] });
    expect(kept[0]!.files).toBe(3); // bot.py, data/settings.json, bot.db (no -wal: SQLite's copy holds it; no __pycache__)

    rmSync(dir, { recursive: true, force: true });
    const restored = await b.restoreBotBackup(BOT, "2026-12-11", "Japalo");
    expect(restored.undoId).toBeNull(); // nothing was there to keep
    expect(restored.databases).toEqual(["bot.db"]);
    expect(readFileSync(path.join(dir, "bot.py"), "utf8")).toBe("print('hi')\n");
    expect(readFileSync(path.join(dir, "data", "settings.json"), "utf8")).toBe('{"prefix":"!"}');
    expect(rows(path.join(dir, "bot.db"))).toEqual([{ name: "amy", coins: 50 }, { name: "bo", coins: 7 }]);
  });

  it("a restore can be undone: the bot as it was just before is kept", async () => {
    const db = new DatabaseSync(path.join(dir, "bot.db"));
    db.exec("UPDATE players SET coins = 999 WHERE name = 'amy'");
    db.close();
    writeFileSync(path.join(dir, "new_feature.py"), "x = 1\n");
    // A leftover -wal from the newer database must not be replayed onto the restored one.
    writeFileSync(path.join(dir, "bot.db-wal"), "not a real wal");

    const r = await b.restoreBotBackup(BOT, "2026-12-11", "Japalo");
    expect(r.undoId).toMatch(/^r\d+$/);
    expect(existsSync(path.join(dir, "new_feature.py"))).toBe(false);
    expect(existsSync(path.join(dir, "bot.db-wal"))).toBe(false);
    expect(rows(path.join(dir, "bot.db"))[0]).toEqual({ name: "amy", coins: 50 });

    const kinds = b.listBotBackups(BOT).map((x) => x.kind);
    expect(kinds).toContain("before-restore");
    await b.restoreBotBackup(BOT, r.undoId!, "Japalo"); // undo
    expect(readFileSync(path.join(dir, "new_feature.py"), "utf8")).toBe("x = 1\n");
    expect(rows(path.join(dir, "bot.db"))[0]).toEqual({ name: "amy", coins: 999 });
  });

  it("restoring onto an identical bot changes nothing and keeps no extra copy", async () => {
    await b.restoreBotBackup(BOT, "2026-12-11", "Japalo");
    const before = b.listBotBackups(BOT).length;
    const again = await b.restoreBotBackup(BOT, "2026-12-11", "Japalo");
    expect(again).toEqual({ changed: 0, databases: [], undoId: null });
    expect(b.listBotBackups(BOT)).toHaveLength(before);
  });

  it("keeps 14 nights and only touches night folders", async () => {
    for (let d = 1; d <= 16; d++) {
      const night = `2026-11-${String(d).padStart(2, "0")}`;
      mkdirSync(path.join(root, "backups", "bots", night), { recursive: true });
    }
    mkdirSync(path.join(root, "backups", "bots", "keep-me"), { recursive: true });
    b.pruneNights(14);
    const left = readdirSync(path.join(root, "backups", "bots")).filter((n) => /^\d{4}-/.test(n)).sort();
    expect(left).toHaveLength(14);
    expect(left[left.length - 1]).toBe("2026-12-11"); // the real one is the newest, kept
    expect(left).not.toContain("2026-11-01");
    expect(existsSync(path.join(root, "backups", "bots", "keep-me"))).toBe(true);
    expect(existsSync(path.join(root, "backups", "bots", "before-restore"))).toBe(true);
  });

  it("refuses ids that could leave the backup folder", async () => {
    expect(() => b.readBotBackup(BOT, "../../etc")).toThrow(/Invalid backup id/);
    expect(() => b.readBotBackup("../x", "2026-12-11")).toThrow(/Invalid bot id/);
    await expect(b.restoreBotBackup(BOT, "2026-01-01")).rejects.toThrow(/no longer exists/);
  });

  it("a downloaded backup can be uploaded again without KojyAI's notes landing in the bot", async () => {
    const { zip } = await b.botArchive(BOT, "Japalo", true);
    mkdirSync(path.join(root, "projects", OTHER), { recursive: true });
    const up = await f.extractZip(OTHER, zip);
    expect(up.written).toBeGreaterThan(0);
    expect(existsSync(path.join(root, "projects", OTHER, ".kojy-backup.json"))).toBe(false);
    expect(existsSync(path.join(root, "projects", OTHER, "bot.db"))).toBe(true);
    const plain = await b.botArchive(BOT, "Japalo", false);
    expect(plain.meta.databases).toEqual(["bot.db"]);
    // Snapshot notes are ignored the same way.
    const withNotes = zipSync({ "main.py": new TextEncoder().encode("1"), ".kojy-snapshot.json": new TextEncoder().encode("{}") });
    await f.extractZip(OTHER, withNotes);
    expect(existsSync(path.join(root, "projects", OTHER, ".kojy-snapshot.json"))).toBe(false);
  });

  it("deleting the bot removes its copies", async () => {
    b.removeBotBackups(OTHER);
    await b.backupBot(OTHER, "Other");
    expect(b.listBotBackups(OTHER)).toHaveLength(1);
    b.removeBotBackups(OTHER);
    expect(b.listBotBackups(OTHER)).toHaveLength(0);
    expect(b.listBotBackups(BOT).length).toBeGreaterThan(0);
  });

  // A bot with an 869 MB .npm cache made the nightly copy read ~1 GB into
  // memory and took the whole server down, every night and every restart.
  it("leaves package caches out of the copy", async () => {
    const CACHED = "33333333-2222-4333-8444-555555555555";
    const big = path.join(root, "projects", CACHED);
    for (const cache of [".npm/_cacache/content-v2", ".npm-global/lib", ".pnpm-store/v3"]) {
      mkdirSync(path.join(big, cache), { recursive: true });
      writeFileSync(path.join(big, cache, "blob"), "x".repeat(1000));
    }
    writeFileSync(path.join(big, "main.py"), "print('hi')\n");
    const { entries, meta } = await b.botArchiveEntries(CACHED);
    expect(Object.keys(entries)).toEqual(["main.py"]);
    expect(meta.skipped).toEqual([]);
    rmSync(big, { recursive: true, force: true });
  });

  it("caps one bot's copy: the biggest files go first, the bot's data last", () => {
    const files = [
      { path: "bot.py", size: 10 },
      { path: "assets/video.mp4", size: 80 },
      { path: "assets/logo.png", size: 30 },
      { path: "data/players.json", size: 40 },
      { path: "bot.db", size: 50 },
    ];
    expect([...b.overBudget(files, 1000)]).toEqual([]);
    // 100 bytes: data/ and bot.db (90) are kept first, then bot.py (10).
    expect([...b.overBudget(files, 100)].sort()).toEqual(["assets/logo.png", "assets/video.mp4"]);
  });
});

describe("the worker's nightly run", () => {
  const announce = (id: string) => JSON.stringify({ id, path: "/app/projects", at: 1 });
  const bots = async () => [{ uuid: BOT, name: "Japalo" }];

  it("won't back up a folder that isn't the website's", async () => {
    const s = await w.backupBotFolders({ listBots: bots, readAnnouncement: async () => announce("f".repeat(24)) });
    expect(s.ok).toBe(false);
    expect(s.error).toContain("this worker's PROJECTS_DIR");
    expect(s.error).toContain("would not be backed up");
    // No id file and no announcement: still refused while there are bots.
    const none = await w.backupBotFolders({ listBots: bots, readAnnouncement: async () => null });
    expect(none.ok).toBe(false);
    expect(none.error).toContain("can't see the bot files");
    // No bots: nothing to say.
    expect(w.botFolderProblem(0, null)).toBeNull();
  });

  it("saves every bot when the folder is the website's, and reports a failed cloud copy", async () => {
    const { folderId } = await import("../../../packages/shared/src/projects/folders.js");
    const id = folderId(path.join(root, "projects"), true)!;
    const at = Date.UTC(2026, 11, 12, 2, 0, 0);
    const s = await w.backupBotFolders({ listBots: bots, readAnnouncement: async () => announce(id), now: () => at });
    expect(s).toMatchObject({ ok: true, night: "2026-12-12", saved: 1, bots: 1, copiedToCloud: false });

    const copied: string[] = [];
    const cloud = await w.backupBotFolders({
      listBots: bots, readAnnouncement: async () => announce(id), now: () => at,
      copyToCloud: async (folder, night) => { copied.push(`${path.basename(folder)}|${night}`); },
    });
    expect(cloud.copiedToCloud).toBe(true);
    expect(copied).toEqual(["2026-12-12|2026-12-12"]);

    const broken = await w.backupBotFolders({
      listBots: bots, readAnnouncement: async () => announce(id), now: () => at,
      copyToCloud: async () => { throw new Error("AccessDenied"); },
    });
    expect(broken).toMatchObject({ ok: false, saved: 1 });
    expect(broken.error).toContain("Saved on this server, but copying to cloud storage failed: AccessDenied");
  });
});
