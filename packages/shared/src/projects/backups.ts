/**
 * Nightly copies of every bot: its code AND its saved data (data/, bot.db and
 * other database files), kept for 14 nights. Before this, the nightly backup
 * saved only the website's database: a deleted folder or a broken disk lost
 * every bot's players, coins and settings.
 * OWNERSHIP: packages/shared/src/projects. The worker makes them; the API
 * lists, downloads and restores them.
 *
 * Layout under BACKUP_DIR/bots:
 *   <YYYY-MM-DD>/<uuid>.zip            one folder per night
 *   before-restore/<uuid>/<ms>.zip     the bot just before its owner restored
 *                                      an older copy (newest 5 kept)
 * Each zip holds the bot's files as they are in its folder, plus
 * .kojy-backup.json ({ uuid, name, at, files, databases, skipped, unsteady }).
 *
 * Databases are copied with SQLite's own backup when Node has it: the copy is
 * consistent even while the bot is writing. Otherwise (or for a file that
 * isn't SQLite) the file is read again until two reads in a row agree.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { mkdtemp, open, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import type * as SqliteModule from "node:sqlite";
import os from "node:os";
import path from "node:path";
import { Zip, ZipDeflate, strFromU8, unzipSync, zip } from "fflate";
import { defaultDataDir } from "./folders.js";
import { ensureProjectDir, isPersistentData, listFiles, projectDir, ProjectFileError, resolveInside } from "./files.js";

export const BACKUP_DIR = path.resolve(process.env.BACKUP_DIR || path.join(defaultDataDir(), "backups"));
export const BOT_BACKUP_DIR = path.join(BACKUP_DIR, "bots");
/** Nights kept (BACKUP_KEEP_DAYS, like the database backups). */
export const BOT_BACKUP_NIGHTS = Math.max(1, Number(process.env.BACKUP_KEEP_DAYS ?? 14) || 14);
const BEFORE_RESTORE = "before-restore";
const KEEP_BEFORE_RESTORE = 5;
/** One file bigger than this is left out (and named in the backup's notes). */
const MAX_FILE_BYTES = 100 * 1024 * 1024;
/**
 * One bot's copy is read into memory and zipped there, so it is capped: past
 * this, the biggest files (data/ and databases last) are left out and named
 * in the backup's notes. KOJY_BOT_BACKUP_MAX_MB changes it.
 */
const MAX_BOT_BYTES = Math.max(1, Number(process.env.KOJY_BOT_BACKUP_MAX_MB ?? 150) || 150) * 1024 * 1024;

/** The files that don't fit in `budget` bytes: the bot's own data is kept first, then smaller files. */
export function overBudget(files: { path: string; size: number }[], budget = MAX_BOT_BYTES): Set<string> {
  const order = [...files].sort((a, b) =>
    Number(isPersistentData(b.path)) - Number(isPersistentData(a.path)) || a.size - b.size || a.path.localeCompare(b.path));
  const out = new Set<string>();
  let total = 0;
  for (const f of order) {
    if (total + f.size > budget) { out.add(f.path); continue; }
    total += f.size;
  }
  return out;
}
const META = ".kojy-backup.json";
/** How much of a file is compressed at a time. */
const ZIP_PIECE = 1024 * 1024;

const NIGHT = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATABASE = /\.(db|sqlite3?)$/i;
const COMPANION = /^(.*\.(?:db|sqlite3?))-(wal|shm|journal)$/i;

export interface BackupMeta {
  uuid: string;
  name: string;
  at: number;
  files: number;
  /** Database files in the copy. */
  databases: string[];
  /** Files left out (too big). */
  skipped: string[];
  /** Files that kept changing while they were copied (saved anyway). */
  unsteady: string[];
  /** Files and folders the bot keeps private, so they couldn't be read (a folder ends in "/"). Missing in older copies. */
  unreadable?: string[];
}

export interface BotBackup extends BackupMeta {
  /** "2026-12-12" for a nightly copy, "r<ms>" for a copy made just before a restore. */
  id: string;
  kind: "nightly" | "before-restore";
  size: number;
}

const checkUuid = (uuid: string) => {
  if (!UUID.test(uuid)) throw new ProjectFileError("Invalid bot id");
};

function backupFile(uuid: string, id: string): string {
  checkUuid(uuid);
  if (NIGHT.test(id)) return path.join(BOT_BACKUP_DIR, id, `${uuid}.zip`);
  if (/^r\d+$/.test(id)) return path.join(BOT_BACKUP_DIR, BEFORE_RESTORE, uuid, `${id.slice(1)}.zip`);
  throw new ProjectFileError("Invalid backup id");
}

/** The UTC date a backup made at `at` belongs to. */
export const nightOf = (at = Date.now()) => new Date(at).toISOString().slice(0, 10);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const signature = (file: string) => { try { const s = statSync(file); return `${s.size}:${s.mtimeMs}`; } catch { return "gone"; } };

/**
 * SQLite's own online backup: a consistent copy, WAL included, even while the
 * bot writes. Null when Node has no SQLite or the file isn't a SQLite database.
 */
type Sqlite = typeof SqliteModule;
let sqliteModule: Sqlite | null | undefined;

/** Node's built-in SQLite (Node 22.5+), loaded once; null when this Node has none. */
function loadSqlite(): Sqlite | null {
  if (sqliteModule !== undefined) return sqliteModule;
  // Loaded with require: bundlers and test runners don't all know node:sqlite.
  // Its "experimental" warning is dropped: it's expected and only noise in the log.
  // eslint-disable-next-line @typescript-eslint/unbound-method -- put back on process unchanged below
  const emit = process.emitWarning;
  process.emitWarning = (warning: string | Error, ...rest: unknown[]) => {
    if (String(typeof warning === "string" ? warning : warning.message).includes("SQLite")) return;
    Reflect.apply(emit, process, [warning, ...rest]);
  };
  try {
    const mod = createRequire(import.meta.url)("node:sqlite") as Sqlite;
    sqliteModule = typeof mod.backup === "function" ? mod : null;
  } catch {
    sqliteModule = null;
  } finally {
    process.emitWarning = emit;
  }
  return sqliteModule;
}

async function sqliteCopy(file: string): Promise<Uint8Array | null> {
  const sqlite = loadSqlite();
  if (!sqlite) return null;
  const head = Buffer.alloc(16);
  try {
    const { openSync, readSync, closeSync } = await import("node:fs");
    const fd = openSync(file, "r");
    try { readSync(fd, head, 0, 16, 0); } finally { closeSync(fd); }
  } catch { return null; }
  if (head.toString("latin1") !== "SQLite format 3\0") return null;
  const tmp = await mkdtemp(path.join(os.tmpdir(), "kojy-db-"));
  let db: InstanceType<typeof sqlite.DatabaseSync> | null = null;
  try {
    db = new sqlite.DatabaseSync(file, { readOnly: true });
    db.exec("PRAGMA busy_timeout = 5000");
    const out = path.join(tmp, "copy.db");
    await sqlite.backup(db, out);
    return new Uint8Array(await readFile(out));
  } catch {
    return null;
  } finally {
    try { db?.close(); } catch { /* already closed */ }
    await rm(tmp, { recursive: true, force: true });
  }
}

/** Reads files until two passes in a row see them unchanged (5 tries). */
async function steadyRead(files: string[]): Promise<{ data: (Uint8Array | null)[]; steady: boolean }> {
  let data: (Uint8Array | null)[] = [];
  for (let attempt = 0; attempt < 5; attempt++) {
    const before = files.map(signature);
    // One that can't be read is null, never an empty file: putting that back would wipe the real one.
    data = await Promise.all(files.map((f) => readFile(f).then((b) => new Uint8Array(b), () => null)));
    if (files.map(signature).join("|") === before.join("|")) return { data, steady: true };
    await sleep(200 * (attempt + 1));
  }
  return { data, steady: false };
}

/**
 * Hands over every file of one bot, one at a time: code, data/ and databases
 * (consistent copies). Leaves out what listFiles never shows (venvs, caches,
 * .git). What `add` gets isn't held on to, so a big bot needs the memory of
 * its biggest file, not of all of them.
 */
async function eachBotFile(uuid: string, name: string, add: (rel: string, data: Uint8Array) => void | Promise<void>): Promise<BackupMeta> {
  checkUuid(uuid);
  const root = projectDir(uuid);
  const meta: BackupMeta = { uuid, name, at: Date.now(), files: 0, databases: [], skipped: [], unsteady: [] };
  if (!existsSync(root)) return meta;
  const unreadable: string[] = [];
  const all = listFiles(uuid, unreadable).filter((f) => !f.isDir);
  /** Keeps what was read; what's still there but private to the bot is named in the copy. */
  const kept = new Set<string>();
  const keep = async (rel: string, data: Uint8Array | null): Promise<void> => {
    if (data) { kept.add(rel); await add(rel, data); }
    else if (existsSync(path.join(root, rel))) unreadable.push(rel);
  };
  const present = new Set(all.map((f) => f.path));
  const tooMuch = overBudget(all.filter((f) => f.size <= MAX_FILE_BYTES));
  const done = new Set<string>();
  for (const f of all) {
    if (done.has(f.path)) continue;
    if (f.size > MAX_FILE_BYTES || tooMuch.has(f.path)) { meta.skipped.push(f.path); done.add(f.path); continue; }
    const abs = path.join(root, f.path);
    const companion = COMPANION.exec(f.path);
    if (companion && present.has(companion[1]!)) continue; // copied with its database below
    if (DATABASE.test(f.path)) {
      const companions = ["-wal", "-shm", "-journal"].map((s) => f.path + s).filter((p) => present.has(p));
      const copy = await sqliteCopy(abs);
      if (copy) {
        // SQLite's copy already holds what was in the -wal file.
        await keep(f.path, copy);
        companions.forEach((c) => done.add(c));
      } else {
        const group = [f.path, ...companions];
        const { data, steady } = await steadyRead(group.map((p) => path.join(root, p)));
        for (const [i, p] of group.entries()) { await keep(p, data[i] ?? null); done.add(p); }
        if (!steady) meta.unsteady.push(f.path);
      }
      if (kept.has(f.path)) meta.databases.push(f.path);
      done.add(f.path);
      continue;
    }
    const { data, steady } = await steadyRead([abs]);
    await keep(f.path, data[0] ?? null);
    if (!steady) meta.unsteady.push(f.path);
    done.add(f.path);
  }
  // Companions whose database file is missing: copy them as they are.
  for (const f of all) {
    if (done.has(f.path) || kept.has(f.path) || f.size > MAX_FILE_BYTES || tooMuch.has(f.path)) continue;
    await keep(f.path, await readFile(path.join(root, f.path)).then((b) => new Uint8Array(b), () => null));
  }
  meta.files = kept.size;
  if (unreadable.length) meta.unreadable = unreadable;
  return meta;
}

/** Everything of one bot as zip entries, all in memory. */
export async function botArchiveEntries(uuid: string, name = ""): Promise<{ entries: Record<string, Uint8Array>; meta: BackupMeta }> {
  const entries: Record<string, Uint8Array> = {};
  const meta = await eachBotFile(uuid, name, (rel, data) => { entries[rel] = data; });
  return { entries, meta };
}

const zipAsync = (entries: Record<string, Uint8Array>) =>
  new Promise<Uint8Array>((resolve, reject) => zip(entries, { level: 6 }, (err, out) => (err ? reject(err) : resolve(out))));

/**
 * One bot as a zip, with its databases copied safely. `withNotes` adds
 * .kojy-backup.json (kept copies); a plain download leaves it out.
 */
export async function botArchive(uuid: string, name = "", withNotes = true): Promise<{ zip: Uint8Array; meta: BackupMeta }> {
  const { entries, meta } = await botArchiveEntries(uuid, name);
  if (withNotes) entries[META] = new TextEncoder().encode(JSON.stringify(meta));
  return { zip: await zipAsync(entries), meta };
}

/**
 * One bot as a zip, written to `file` piece by piece: the nightly copy of
 * every bot used to hold each one in memory twice (its files and its zip).
 * Written under another name first, so a reader never sees half of it.
 */
async function writeBotArchive(uuid: string, name: string, file: string): Promise<{ meta: BackupMeta; size: number }> {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.part`;
  const out = await open(tmp, "w", 0o600);
  let size = 0;
  try {
    let chunks: Uint8Array[] = [];
    let failed: Error | null = null;
    const archive = new Zip((err, chunk) => { if (err) failed = err; else chunks.push(chunk); });
    const write = async (): Promise<void> => {
      if (failed) throw failed;
      const now = chunks; chunks = [];
      for (const c of now) { await out.write(c); size += c.length; }
    };
    const add = async (rel: string, data: Uint8Array): Promise<void> => {
      const entry = new ZipDeflate(rel, { level: 6 });
      archive.add(entry);
      // In pieces, with a breath between them: other jobs keep running during a big file.
      for (let i = 0; i < data.length || i === 0; i += ZIP_PIECE) {
        entry.push(data.subarray(i, i + ZIP_PIECE), i + ZIP_PIECE >= data.length);
        await write();
      }
    };
    const meta = await eachBotFile(uuid, name, add);
    await add(META, new TextEncoder().encode(JSON.stringify(meta)));
    archive.end();
    await write();
    await out.close();
    renameSync(tmp, file);
    return { meta, size };
  } catch (err) {
    await out.close().catch(() => undefined);
    rmSync(tmp, { force: true });
    throw err;
  }
}

/**
 * Saves one bot into tonight's folder (or as a before-restore copy).
 * Returns null for a bot that has no folder (never uploaded).
 */
export async function backupBot(uuid: string, name = "", kind: "nightly" | "before-restore" = "nightly", at = Date.now()): Promise<BotBackup | null> {
  checkUuid(uuid);
  if (!existsSync(projectDir(uuid))) return null;
  const id = kind === "nightly" ? nightOf(at) : `r${at}`;
  const { meta, size } = await writeBotArchive(uuid, name, backupFile(uuid, id));
  if (kind === "before-restore") {
    const dir = path.join(BOT_BACKUP_DIR, BEFORE_RESTORE, uuid);
    const old = readdirSync(dir).filter((n) => /^\d+\.zip$/.test(n)).sort((a, b) => Number(a.slice(0, -4)) - Number(b.slice(0, -4)));
    for (const n of old.slice(0, Math.max(0, old.length - KEEP_BEFORE_RESTORE))) rmSync(path.join(dir, n), { force: true });
  }
  return { ...meta, id, kind, size };
}

export interface NightlyResult {
  night: string;
  bots: number;
  saved: number;
  bytes: number;
  /** Bots with no folder yet. */
  empty: number;
  failed: { uuid: string; name: string; error: string }[];
  /** Files that kept changing while copied, per bot name. */
  unsteady: string[];
  /** Files and folders a bot keeps private, so they aren't in its copy, per bot name. */
  unreadable: string[];
  pruned: number;
}

/** Saves every bot into tonight's folder, then removes nights past the kept number. */
export async function backupAllBots(bots: { uuid: string; name: string }[], at = Date.now()): Promise<NightlyResult> {
  const result: NightlyResult = { night: nightOf(at), bots: bots.length, saved: 0, bytes: 0, empty: 0, failed: [], unsteady: [], unreadable: [], pruned: 0 };
  for (const bot of bots) {
    try {
      const saved = await backupBot(bot.uuid, bot.name, "nightly", at);
      if (!saved) { result.empty++; continue; }
      result.saved++;
      result.bytes += saved.size;
      for (const f of saved.unsteady) result.unsteady.push(`${bot.name || bot.uuid}: ${f}`);
      for (const f of saved.unreadable ?? []) result.unreadable.push(`${bot.name || bot.uuid}: ${f}`);
    } catch (err) {
      result.failed.push({ uuid: bot.uuid, name: bot.name, error: err instanceof Error ? err.message.slice(0, 200) : String(err) });
    }
  }
  result.pruned = pruneNights();
  return result;
}

/** Keeps the newest BOT_BACKUP_NIGHTS night folders. Only YYYY-MM-DD folders are ever touched. */
export function pruneNights(keep = BOT_BACKUP_NIGHTS): number {
  if (!existsSync(BOT_BACKUP_DIR)) return 0;
  const nights = readdirSync(BOT_BACKUP_DIR).filter((n) => NIGHT.test(n)).sort().reverse();
  for (const n of nights.slice(keep)) rmSync(path.join(BOT_BACKUP_DIR, n), { recursive: true, force: true });
  return Math.max(0, nights.length - keep);
}

function readMeta(file: string): BackupMeta | null {
  try {
    const got = unzipSync(readFileSync(file), { filter: (f) => f.name === META })[META];
    return got ? JSON.parse(strFromU8(got)) as BackupMeta : null;
  } catch { return null; }
}

/** This bot's kept copies, newest first. */
export function listBotBackups(uuid: string): BotBackup[] {
  checkUuid(uuid);
  const out: BotBackup[] = [];
  const add = (id: string, kind: BotBackup["kind"], file: string) => {
    if (!existsSync(file)) return;
    const size = statSync(file).size;
    const meta = readMeta(file);
    const at = meta?.at ?? statSync(file).mtimeMs;
    out.push({ uuid, name: meta?.name ?? "", files: meta?.files ?? 0, databases: meta?.databases ?? [], skipped: meta?.skipped ?? [], unsteady: meta?.unsteady ?? [], at, id, kind, size });
  };
  if (existsSync(BOT_BACKUP_DIR)) {
    for (const night of readdirSync(BOT_BACKUP_DIR).filter((n) => NIGHT.test(n))) add(night, "nightly", path.join(BOT_BACKUP_DIR, night, `${uuid}.zip`));
  }
  const before = path.join(BOT_BACKUP_DIR, BEFORE_RESTORE, uuid);
  if (existsSync(before)) {
    for (const n of readdirSync(before).filter((x) => /^\d+\.zip$/.test(x))) add(`r${n.slice(0, -4)}`, "before-restore", path.join(before, n));
  }
  return out.sort((a, b) => b.at - a.at);
}

/** The zip of one kept copy (for download). */
export function readBotBackup(uuid: string, id: string): Uint8Array {
  const file = backupFile(uuid, id);
  if (!existsSync(file)) throw new ProjectFileError("That backup no longer exists");
  return new Uint8Array(readFileSync(file));
}

export interface RestoreResult {
  /** Files rewritten, brought back or removed (0: the bot already was exactly that copy). */
  changed: number;
  /** Database files that were put back (only those that differed). */
  databases: string[];
  /** The copy of the bot made just before (restore it to undo); null when nothing was there or nothing changed. */
  undoId: string | null;
}

/**
 * Puts the whole bot back as it was in a kept copy: code, data/ and
 * databases. Files added since are removed (a leftover bot.db-wal would
 * otherwise be replayed onto the restored database). The bot must be
 * stopped: the caller checks. When anything will change, the bot as it is
 * now is kept first as a before-restore copy, so a restore can be undone.
 */
export async function restoreBotBackup(uuid: string, id: string, name = ""): Promise<RestoreResult> {
  const file = backupFile(uuid, id);
  if (!existsSync(file)) throw new ProjectFileError("That backup no longer exists");
  let files: Record<string, Uint8Array>;
  try { files = unzipSync(readFileSync(file)); } catch { throw new ProjectFileError("That backup can't be read (the file is damaged)."); }
  const meta = files[META] ? JSON.parse(strFromU8(files[META])) as BackupMeta : null;
  delete files[META];
  for (const rel of Object.keys(files)) if (rel.endsWith("/")) delete files[rel];

  // What would change: files added since (removed), and files that differ or are gone (written).
  const exists = existsSync(projectDir(uuid));
  const current = exists ? listFiles(uuid).filter((f) => !f.isDir) : [];
  const remove = current.map((f) => f.path)
    .filter((p) => !(p in files) && !meta?.skipped.includes(p) // too big to keep: leave it
      && !meta?.unreadable?.some((u) => p === u || (u.endsWith("/") && p.startsWith(u)))); // couldn't be read then: not in the copy, but not "added since" either
  const write: [string, string, Uint8Array][] = [];
  for (const [rel, data] of Object.entries(files)) {
    const target = resolveInside(uuid, rel);
    if (existsSync(target)) {
      try {
        if (statSync(target).isFile() && Buffer.compare(readFileSync(target), Buffer.from(data)) === 0) continue;
      } catch { /* unreadable: write it */ }
    }
    write.push([rel, target, data]);
  }
  if (!remove.length && !write.length) return { changed: 0, databases: [], undoId: null };

  const undo = current.length ? await backupBot(uuid, name, "before-restore") : null;
  const root = ensureProjectDir(uuid);
  const emptied = new Set<string>();
  for (const rel of remove) {
    rmSync(path.join(root, rel), { force: true });
    if (rel.includes("/")) emptied.add(path.posix.dirname(rel));
  }
  for (const [, target, data] of write) {
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, data);
  }
  // Folders that only held removed files (deepest first, then their parents).
  for (let d of [...emptied].sort((a, b) => b.length - a.length)) {
    while (d && d !== ".") {
      const abs = path.join(root, d);
      try { if (readdirSync(abs).length) break; rmSync(abs, { recursive: true }); } catch { break; }
      d = path.posix.dirname(d);
    }
  }
  return { changed: remove.length + write.length, databases: write.map(([rel]) => rel).filter((rel) => DATABASE.test(rel)), undoId: undo?.id ?? null };
}

/** Removes every kept copy of a bot (when the bot itself is deleted for good). */
export function removeBotBackups(uuid: string): void {
  checkUuid(uuid);
  rmSync(path.join(BOT_BACKUP_DIR, BEFORE_RESTORE, uuid), { recursive: true, force: true });
  if (!existsSync(BOT_BACKUP_DIR)) return;
  for (const night of readdirSync(BOT_BACKUP_DIR).filter((n) => NIGHT.test(n))) rmSync(path.join(BOT_BACKUP_DIR, night, `${uuid}.zip`), { force: true });
}
