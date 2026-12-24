/**
 * Project files — the code of hosted Python bots on disk.
 * OWNERSHIP: packages/shared/src/projects — used by the API (uploads, editor)
 * and the runner (the coder AI's file tools).
 *
 * PROJECTS_DIR is a volume shared with the runner (it runs the code from the
 * same folders). Every path from a request goes through resolveInside(), which
 * rejects `..`, absolute paths and symlinks pointing out of the project: bot
 * code can create symlinks, and following one from the API would let it read
 * the API container's own files.
 */

import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, realpathSync, rmSync, statSync, statfsSync, lstatSync, readFileSync, writeFileSync, type Dirent } from "node:fs";
import path from "node:path";
import { unzip, unzipSync, zip, zipSync, strFromU8, type Unzipped } from "fflate";
import { mkdir, open, readFile, writeFile } from "node:fs/promises";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createInflateRaw, crc32 as zlibCrc32 } from "node:zlib";
import { lineDiff, type FileDiff } from "./diff.js";
import { PROJECTS_DIR } from "./folders.js";

export { PROJECTS_DIR };
export const LOG_DIR = path.join(PROJECTS_DIR, ".logs");
const SNAPSHOT_DIR = path.join(PROJECTS_DIR, ".snapshots");
/** The code each bot last ran fine with (see saveKnownGood) — apart from Undo's snapshots. */
const KNOWN_GOOD_DIR = path.join(PROJECTS_DIR, ".known-good");
const MAX_SNAPSHOTS = 30;
/** All undo copies of one bot together; the oldest go first, the newest few always stay. */
const SNAPSHOTS_TOTAL_BYTES = Math.max(20, Number(process.env.KOJY_SNAPSHOTS_MB ?? 300) || 300) * 1024 * 1024;
const MIN_SNAPSHOTS = 3;
/** One undo copy (snapshot) holds at most this much code. */
const SNAPSHOT_MAX_BYTES = 40 * 1024 * 1024;
/** Files bigger than this (models, media) aren't put in undo copies. */
const SNAPSHOT_FILE_MAX_BYTES = 5 * 1024 * 1024;

/** Never shown, uploaded or zipped. */
const SKIP_DIRS = new Set([
  ".git", "node_modules", "__pycache__", ".venv", "venv", "__MACOSX", ".pythonlibs", ".cache", ".upm",
  // Package managers' download caches: big, and rebuilt on the next install.
  ".npm", ".npm-global", ".pnpm-store",
]);
/** KojyAI's own notes inside a backup / snapshot zip: never unpacked into a bot. */
const KOJY_NOTES = /^\.kojy-(backup|snapshot|known-good)\.json$|^\.kojy-sandbox-uid$/;
/** The bot's own saved state — an upload never overwrites these. */
export const isPersistentData = (rel: string) => rel === "data" || rel.startsWith("data/") || /\.(db|sqlite3?)(-wal|-shm|-journal)?$/i.test(rel);

/** A zip sent inside a request (base64 in JSON): small ones only. */
export const MAX_UPLOAD_BYTES = 30 * 1024 * 1024;
/** A zip streamed to disk first (the website's uploads): up to 200 MB. */
export const MAX_STREAM_UPLOAD_BYTES = Math.max(1, Number(process.env.KOJY_MAX_UPLOAD_MB ?? 200) || 200) * 1024 * 1024;
const MAX_UNZIPPED_BYTES = Math.max(1, Number(process.env.KOJY_MAX_UNZIPPED_MB ?? 600) || 600) * 1024 * 1024;
const MAX_FILES = 10000;
/** Disk that must stay free after an upload is unpacked, so bots, logs and the database keep working. */
const MIN_FREE_DISK_BYTES = 1024 * 1024 * 1024;
export const MAX_EDIT_BYTES = 1024 * 1024;

export class ProjectFileError extends Error {}

export function projectDir(uuid: string): string {
  return path.join(PROJECTS_DIR, uuid);
}

export function ensureProjectDir(uuid: string): string {
  const dir = projectDir(uuid);
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function removeProjectDir(uuid: string): void {
  rmSync(projectDir(uuid), { recursive: true, force: true });
  rmSync(path.join(LOG_DIR, `${uuid}.log`), { force: true });
  rmSync(path.join(LOG_DIR, `${uuid}.log.1`), { force: true });
}

/** Normalises a user path ("a/b.py") — throws on anything escaping the project. */
export function cleanRelPath(rel: string): string {
  const norm = path.posix.normalize(rel.replace(/\\/g, "/")).replace(/^\.\/+/, "").replace(/\/+$/, "");
  if (!norm || norm === "." || norm.startsWith("../") || norm === ".." || path.posix.isAbsolute(norm) || norm.includes("\0")) {
    throw new ProjectFileError(`Invalid path: ${rel}`);
  }
  return norm;
}

/** Absolute path for `rel` inside the project, refusing symlink escapes. */
export function resolveInside(uuid: string, rel: string): string {
  const root = realpathSync(ensureProjectDir(uuid));
  const target = path.join(root, cleanRelPath(rel));
  // Walk up to the deepest part that exists and check where it really points.
  let probe = target;
  while (!existsSync(probe) && probe !== root) probe = path.dirname(probe);
  const real = realpathSync(probe);
  if (real !== root && !real.startsWith(root + path.sep)) throw new ProjectFileError(`Path leaves the project: ${rel}`);
  return target;
}

export interface FileEntry { path: string; size: number; isDir: boolean }

/**
 * A file or folder KojyAI may not open: a bot runs as its own user and can
 * make something private (a browser's ~/.config, a file saved as 0600).
 */
export const isNoAccess = (err: unknown) => ["EACCES", "EPERM"].includes((err as NodeJS.ErrnoException | null)?.code ?? "");
const isGone = (err: unknown) => ["ENOENT", "ENOTDIR"].includes((err as NodeJS.ErrnoException | null)?.code ?? "");

/**
 * The bot's files and folders. One that can't be opened (private to the bot)
 * or that disappears meanwhile is left out, never a reason for the whole list
 * to fail (2026-12-19: one private .config stopped a bot's backup and Kojy's
 * tests). `unreadable`, when given, gets the private ones.
 */
export function listFiles(uuid: string, unreadable?: string[]): FileEntry[] {
  const root = ensureProjectDir(uuid);
  const out: FileEntry[] = [];
  const walk = (dir: string, prefix: string) => {
    let entries: Dirent[];
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch (err) {
      if (!prefix || !(isNoAccess(err) || isGone(err))) throw err;
      if (isNoAccess(err)) unreadable?.push(`${prefix}/`);
      return;
    }
    for (const ent of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (out.length >= MAX_FILES) return;
      if (ent.isSymbolicLink()) continue;
      const rel = prefix ? `${prefix}/${ent.name}` : ent.name;
      if (ent.isDirectory()) {
        if (SKIP_DIRS.has(ent.name)) continue;
        out.push({ path: rel, size: 0, isDir: true });
        walk(path.join(dir, ent.name), rel);
      } else if (ent.isFile()) {
        try {
          out.push({ path: rel, size: statSync(path.join(dir, ent.name)).size, isDir: false });
        } catch (err) {
          if (isNoAccess(err)) unreadable?.push(rel);
          else if (!isGone(err)) throw err;
        }
      }
    }
  };
  walk(root, "");
  return out;
}

export function readProjectFile(uuid: string, rel: string): { content: string; binary: boolean; size: number } {
  const file = resolveInside(uuid, rel);
  if (!existsSync(file) || !lstatSync(file).isFile()) throw new ProjectFileError(`No such file: ${rel}`);
  const size = statSync(file).size;
  if (size > MAX_EDIT_BYTES) return { content: "", binary: true, size };
  const buf = readFileSync(file);
  const binary = buf.subarray(0, 8000).includes(0);
  return { content: binary ? "" : buf.toString("utf8"), binary, size };
}

export function writeProjectFile(uuid: string, rel: string, content: string): void {
  const file = resolveInside(uuid, rel);
  if (existsSync(file) && lstatSync(file).isSymbolicLink()) throw new ProjectFileError(`Can't write through a link: ${rel}`);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content, "utf8");
}

export function deleteProjectPath(uuid: string, rel: string): void {
  const target = resolveInside(uuid, rel);
  if (target === realpathSync(projectDir(uuid))) throw new ProjectFileError("Can't delete the project root");
  rmSync(target, { recursive: true, force: true });
}

export interface UploadResult { written: number; keptData: string[]; skipped: number }

/**
 * Unpacks an uploaded zip over the project. A single top-level folder (how
 * most zips are made) is stripped. Existing `data/` and database files are
 * kept, so re-uploading new code never wipes the bot's saved players/coins.
 */
export async function extractZip(uuid: string, data: Uint8Array): Promise<UploadResult> {
  // SECURITY FIX (V-04): fflate's async unzip decompresses in worker threads,
  // so a 200 MB upload no longer freezes the API for everyone; the writes
  // below are async for the same reason.
  let total = 0;
  const files = await new Promise<Unzipped>((resolve, reject) => {
    const fail = (err: unknown) => reject(err instanceof ProjectFileError ? err : new ProjectFileError("That file isn't a valid zip."));
    try {
      unzip(data, {
        filter: (f) => {
          total += f.originalSize;
          if (total > MAX_UNZIPPED_BYTES) throw new ProjectFileError(`Zip is too large once unpacked (${mb(MAX_UNZIPPED_BYTES)} max).`);
          return !f.name.endsWith("/");
        },
      }, (err, out) => (err ? fail(err) : resolve(out)));
    } catch (err) { fail(err); }
  });

  const names = Object.keys(files);
  if (names.length > MAX_FILES) throw new ProjectFileError(`Zip has too many files (${MAX_FILES} max).`);
  const tops = new Set(names.map((n) => n.replace(/\\/g, "/").split("/")[0]));
  const strip = tops.size === 1 && names.every((n) => n.replace(/\\/g, "/").includes("/")) ? `${[...tops][0]}/` : "";

  const result: UploadResult = { written: 0, keptData: [], skipped: 0 };
  for (const [name, bytes] of Object.entries(files)) {
    let rel: string;
    try { rel = cleanRelPath(name.replace(/\\/g, "/").slice(strip.length)); }
    catch { result.skipped++; continue; }
    if (rel.split("/").some((part) => SKIP_DIRS.has(part)) || rel.endsWith(".pyc") || rel === ".DS_Store" || KOJY_NOTES.test(rel)) { result.skipped++; continue; }
    const file = resolveInside(uuid, rel);
    if (existsSync(file)) {
      if (isPersistentData(rel)) { result.keptData.push(rel); continue; }
      if (lstatSync(file).isSymbolicLink()) { result.skipped++; continue; }
    }
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, bytes);
    result.written++;
  }
  return result;
}

const mb = (n: number) => `${Math.round(n / 1024 / 1024)} MB`;

/** Free space where the bots live, in bytes (Infinity where it can't be read). */
export function freeDiskBytes(dir = PROJECTS_DIR): number {
  try { const st = statfsSync(existsSync(dir) ? dir : path.dirname(dir)); return Number(st.bavail) * Number(st.bsize); }
  catch { return Infinity; }
}

interface ZipEntry { name: string; method: number; flags: number; crc: number; csize: number; usize: number; offset: number }

/**
 * The zip's table of contents (central directory), read from the end of the
 * file: a few KB, however big the zip is. ZIP64 sizes and offsets are read too.
 */
async function zipEntries(file: string): Promise<ZipEntry[]> {
  const fh = await open(file, "r");
  try {
    const { size } = await fh.stat();
    const tailLen = Math.min(size, 65_557);
    const tail = Buffer.alloc(tailLen);
    await fh.read(tail, 0, tailLen, size - tailLen);
    let eocd = -1;
    for (let i = tailLen - 22; i >= 0; i--) if (tail.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new ProjectFileError("That file isn't a valid zip.");
    let count = tail.readUInt16LE(eocd + 10);
    let cdSize = tail.readUInt32LE(eocd + 12);
    let cdOffset = tail.readUInt32LE(eocd + 16);
    if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
      // ZIP64: the locator sits just before the end record and points at the ZIP64 end record.
      const loc = eocd - 20;
      if (loc < 0 || tail.readUInt32LE(loc) !== 0x07064b50) throw new ProjectFileError("That file isn't a valid zip.");
      const rec = Buffer.alloc(56);
      await fh.read(rec, 0, 56, Number(tail.readBigUInt64LE(loc + 8)));
      if (rec.readUInt32LE(0) !== 0x06064b50) throw new ProjectFileError("That file isn't a valid zip.");
      count = Number(rec.readBigUInt64LE(32)); cdSize = Number(rec.readBigUInt64LE(40)); cdOffset = Number(rec.readBigUInt64LE(48));
    }
    if (count > MAX_FILES) throw new ProjectFileError(`Zip has too many files (${MAX_FILES} max).`);
    if (cdOffset + cdSize > size || cdSize > 64 * 1024 * 1024) throw new ProjectFileError("That file isn't a valid zip.");
    const cd = Buffer.alloc(cdSize);
    await fh.read(cd, 0, cdSize, cdOffset);
    const out: ZipEntry[] = [];
    let p = 0;
    for (let n = 0; n < count; n++) {
      if (p + 46 > cd.length || cd.readUInt32LE(p) !== 0x02014b50) throw new ProjectFileError("That file isn't a valid zip.");
      const flags = cd.readUInt16LE(p + 8), method = cd.readUInt16LE(p + 10), crc = cd.readUInt32LE(p + 16);
      let csize = cd.readUInt32LE(p + 20), usize = cd.readUInt32LE(p + 24);
      const nameLen = cd.readUInt16LE(p + 28), extraLen = cd.readUInt16LE(p + 30), commentLen = cd.readUInt16LE(p + 32);
      let offset = cd.readUInt32LE(p + 42);
      const nameBuf = cd.subarray(p + 46, p + 46 + nameLen);
      const name = nameBuf.toString(flags & 0x800 ? "utf8" : "latin1");
      // ZIP64 extra field: the 8-byte values for whichever of the three were 0xFFFFFFFF, in this order.
      let e = p + 46 + nameLen; const eEnd = e + extraLen;
      while (e + 4 <= eEnd) {
        const id = cd.readUInt16LE(e), len = cd.readUInt16LE(e + 2);
        if (id === 0x0001) {
          let q = e + 4;
          if (usize === 0xffffffff) { usize = Number(cd.readBigUInt64LE(q)); q += 8; }
          if (csize === 0xffffffff) { csize = Number(cd.readBigUInt64LE(q)); q += 8; }
          if (offset === 0xffffffff) { offset = Number(cd.readBigUInt64LE(q)); }
        }
        e += 4 + len;
      }
      out.push({ name, method, flags, crc, csize, usize, offset });
      p = eEnd + commentLen;
    }
    return out;
  } finally {
    await fh.close();
  }
}

/** Streams one entry's data out of the zip into `target` (stored or deflated), checking its size and CRC. */
async function unpackEntry(zipFile: string, entry: ZipEntry, target: string): Promise<void> {
  if (entry.flags & 0x1) throw new ProjectFileError(`${entry.name} is password-protected: zip it again without a password.`);
  if (entry.method !== 0 && entry.method !== 8) throw new ProjectFileError(`${entry.name} uses a compression KojyAI can't unpack: zip it again with normal (deflate) compression.`);
  const fh = await open(zipFile, "r");
  let dataStart: number;
  try {
    const head = Buffer.alloc(30);
    await fh.read(head, 0, 30, entry.offset);
    if (head.readUInt32LE(0) !== 0x04034b50) throw new ProjectFileError("That file isn't a valid zip.");
    dataStart = entry.offset + 30 + head.readUInt16LE(26) + head.readUInt16LE(28);
  } finally {
    await fh.close();
  }
  await mkdir(path.dirname(target), { recursive: true });
  let size = 0;
  let crc = 0;
  const check = new Transform({
    transform(chunk: Buffer, _enc, done) {
      size += chunk.length;
      if (size > entry.usize) { done(new ProjectFileError(`${entry.name} is bigger than the zip says: the zip is damaged.`)); return; }
      crc = zlibCrc32(chunk, crc);
      done(null, chunk);
    },
  });
  const source = entry.csize > 0
    ? createReadStream(zipFile, { start: dataStart, end: dataStart + entry.csize - 1, highWaterMark: 256 * 1024 })
    : Readable.from([]);
  try {
    if (entry.method === 8) await pipeline(source, createInflateRaw(), check, createWriteStream(target));
    else await pipeline(source, check, createWriteStream(target));
  } catch (err) {
    throw err instanceof ProjectFileError ? err : new ProjectFileError(`${entry.name} couldn't be unpacked: the zip is damaged.`);
  }
  if (size !== entry.usize || (crc >>> 0) !== entry.crc) throw new ProjectFileError(`${entry.name} is damaged in the zip (its checksum doesn't match).`);
}

/**
 * Unpacks a zip that is already on disk (a streamed upload, up to 200 MB) into
 * the bot's folder without holding it in memory: the table of contents is
 * read first (names, count and sizes are checked, and the free disk space,
 * before anything is written), then each file is streamed through zlib to
 * disk. Same rules as extractZip: data/ and databases already there are kept,
 * junk is skipped.
 */
export async function extractZipFile(uuid: string, zipFile: string): Promise<UploadResult> {
  const entries = (await zipEntries(zipFile)).filter((e) => !e.name.endsWith("/"));
  if (!entries.length) throw new ProjectFileError("That zip is empty.");
  const total = entries.reduce((n, e) => n + e.usize, 0);
  if (total > MAX_UNZIPPED_BYTES) throw new ProjectFileError(`Zip is too large once unpacked (${mb(MAX_UNZIPPED_BYTES)} max).`);
  if (freeDiskBytes() - total < MIN_FREE_DISK_BYTES) {
    throw new ProjectFileError("The server is low on disk space, so this zip can't be unpacked right now. Delete old bots or files, or ask the site owner to add disk space.");
  }
  const names = entries.map((e) => e.name.replace(/\\/g, "/"));
  const tops = new Set(names.map((n) => n.split("/")[0]));
  const strip = tops.size === 1 && names.every((n) => n.includes("/")) ? `${[...tops][0]}/` : "";

  const result: UploadResult = { written: 0, keptData: [], skipped: 0 };
  for (const [i, entry] of entries.entries()) {
    let rel: string;
    try { rel = cleanRelPath(names[i]!.slice(strip.length)); }
    catch { result.skipped++; continue; }
    if (rel.split("/").some((part) => SKIP_DIRS.has(part)) || rel.endsWith(".pyc") || rel === ".DS_Store" || KOJY_NOTES.test(rel)) { result.skipped++; continue; }
    const target = resolveInside(uuid, rel);
    if (existsSync(target)) {
      if (isPersistentData(rel)) { result.keptData.push(rel); continue; }
      if (lstatSync(target).isSymbolicLink()) { result.skipped++; continue; }
    }
    await unpackEntry(zipFile, entry, target);
    result.written++;
  }
  return result;
}

/** The whole project as a zip (for download / backup). */
export async function zipProject(uuid: string): Promise<Uint8Array> {
  // V-04: async reads + fflate's worker-thread zip keep the API responsive.
  const root = ensureProjectDir(uuid);
  const entries: Record<string, Uint8Array> = {};
  for (const f of listFiles(uuid)) {
    if (f.isDir) continue;
    try { entries[f.path] = await readFile(path.join(root, f.path)); } catch (err) { if (!isNoAccess(err) && !isGone(err)) throw err; }
  }
  return new Promise((resolve, reject) => zip(entries, { level: 6 }, (err, out) => (err ? reject(err) : resolve(out))));
}

/**
 * Guesses "module.path:ClassName" for the bot: a class with BaseBot among its
 * bases. Prefers the shallowest file, then bot.py / main.py.
 */
export function detectEntrypoint(uuid: string): string | null {
  const root = projectDir(uuid);
  const candidates: { entry: string; score: number }[] = [];
  for (const f of listFiles(uuid)) {
    if (f.isDir || !f.path.endsWith(".py") || f.size > MAX_EDIT_BYTES) continue;
    if (/^(tests?|tools|scripts|examples?)\//.test(f.path)) continue;
    const src = readFileSync(path.join(root, f.path), "utf8");
    for (const m of src.matchAll(/^class\s+(\w+)\s*\(([^)]*)\)\s*:/gms)) {
      if (!/\bBaseBot\b/.test(m[2]!)) continue;
      const mod = f.path.slice(0, -3).replace(/\/__init__$/, "").replace(/\//g, ".");
      const depth = f.path.split("/").length;
      const name = path.posix.basename(f.path);
      candidates.push({ entry: `${mod}:${m[1]}`, score: depth * 10 - (name === "bot.py" ? 2 : name === "main.py" ? 1 : 0) });
    }
  }
  candidates.sort((a, b) => a.score - b.score);
  return candidates[0]?.entry ?? startCommandFor(uuid);
}

/** A chat-platform library the file uses (Discord, Telegram and the like). */
const BOT_LIBRARY = /^\s*(?:import|from)\s+(?:discord|nextcord|disnake|hikari|interactions|telegram|aiogram|telebot|pyrogram|telethon|slack_bolt|twitchio)\b/m;
/** A line that starts such a bot and keeps it running. */
const STARTS_BOT = new RegExp([
  String.raw`\b\w+\.run\s*\(\s*(?:[A-Za-z_]*TOKEN\b|token\b|os\.(?:getenv|environ)|config\b|settings\b|cfg\b)`, // discord.py bot.run(TOKEN)
  String.raw`\bawait\s+\w+\.start\s*\(`, // async with bot: await bot.start(TOKEN)
  String.raw`\.run_polling\s*\(`, String.raw`\.run_webhook\s*\(`, // python-telegram-bot
  String.raw`\.start_polling\s*\(`, String.raw`\.infinity_polling\s*\(`, String.raw`\.polling\s*\(`, // aiogram, telebot
  String.raw`^\s*\w+\.run\s*\(\s*\)`, // pyrogram app.run()
].join("|"), "m");

/**
 * For a bot that isn't a Highrise class (Discord, Telegram, …): "run: python
 * main.py" when a file starts the bot. Top-level files first, then main.py,
 * bot.py, run.py, app.py.
 */
function startCommandFor(uuid: string): string | null {
  const root = projectDir(uuid);
  const found: { file: string; score: number }[] = [];
  for (const f of listFiles(uuid)) {
    if (f.isDir || !f.path.endsWith(".py") || f.size > MAX_EDIT_BYTES || f.path.split("/").length > 2) continue;
    if (/^(tests?|tools|scripts|examples?|venv|\.venv|data)\//.test(f.path) || /(^|\/)(test_\w+|\w+_test|setup|conftest)\.py$/.test(f.path)) continue;
    let src: string;
    try { src = readFileSync(path.join(root, f.path), "utf8"); } catch { continue; }
    if (!BOT_LIBRARY.test(src) || !STARTS_BOT.test(src)) continue;
    const name = path.posix.basename(f.path);
    const rank = ["main.py", "bot.py", "run.py", "app.py", "__main__.py"].indexOf(name);
    found.push({ file: f.path, score: f.path.split("/").length * 10 + (rank === -1 ? 5 : rank) });
  }
  found.sort((a, b) => a.score - b.score);
  return found[0] ? `run: python ${found[0].file}` : null;
}

export interface LogLine { ts: number; stream: string; line: string }

/**
 * Console lines written by the runner after byte offset `cursor`. When the log
 * was rotated (file now smaller than the cursor) it starts again from 0.
 */
export function readLogs(uuid: string, cursor: number | undefined, maxBytes = 64 * 1024): { lines: LogLine[]; cursor: number } {
  const file = path.join(LOG_DIR, `${uuid}.log`);
  if (!existsSync(file)) return { lines: [], cursor: 0 };
  const size = statSync(file).size;
  let start = cursor ?? Math.max(0, size - maxBytes);
  if (start > size) start = 0;
  const buf = readFileSync(file).subarray(start, start + maxBytes);
  const text = strFromU8(buf);
  const lastNl = text.lastIndexOf("\n");
  if (lastNl < 0) return { lines: [], cursor: start };
  const lines: LogLine[] = [];
  let body = text.slice(0, lastNl);
  // Starting mid-file (no cursor yet): drop the partial first line.
  if (cursor === undefined && start > 0) body = body.slice(body.indexOf("\n") + 1);
  for (const raw of body.split("\n")) {
    if (!raw) continue;
    try { lines.push(JSON.parse(raw) as LogLine); } catch { /* torn line */ }
  }
  return { lines, cursor: start + Buffer.byteLength(text.slice(0, lastNl + 1)) };
}

/** Step 37: every kept line (the rotated file first, then the current one), oldest first. At most ~4 MB. */
export function allLogs(uuid: string): LogLine[] {
  const base = path.join(LOG_DIR, `${uuid}.log`);
  const out: LogLine[] = [];
  for (const file of [`${base}.1`, base]) {
    if (!existsSync(file)) continue;
    for (const raw of readFileSync(file, "utf8").split("\n")) {
      if (!raw) continue;
      try { out.push(JSON.parse(raw) as LogLine); } catch { /* torn line */ }
    }
  }
  return out;
}

/** Step 37: lines containing every word of the query (any case), newest last; the last `limit` of them, and how many matched. */
export function searchLogs(uuid: string, query: string, limit = 500): { lines: LogLine[]; total: number } {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const hits = allLogs(uuid).filter((l) => { const t = l.line.toLowerCase(); return words.every((w) => t.includes(w)); });
  return { lines: hits.slice(-limit), total: hits.length };
}

// ── snapshots (undo for the coder AI's changes) ──────────────────────────────

export interface Snapshot { id: string; reason: string; createdAt: number; files: number }

/**
 * Keeps a bot's newest undo copies: at most 30, and at most
 * SNAPSHOTS_TOTAL_BYTES of them together (one bot's took 2.4 GB of the
 * server's disk), but always the newest 3. Returns the bytes freed.
 */
export function pruneSnapshots(uuid: string, maxBytes = SNAPSHOTS_TOTAL_BYTES): number {
  const dir = path.join(SNAPSHOT_DIR, uuid);
  if (!existsSync(dir)) return 0;
  let total = 0, freed = 0;
  readdirSync(dir).filter((n) => n.endsWith(".zip")).sort().reverse().forEach((name, i) => {
    const file = path.join(dir, name);
    let size: number;
    try { size = statSync(file).size; } catch { return; }
    if (i < MIN_SNAPSHOTS || (i < MAX_SNAPSHOTS && total + size <= maxBytes)) { total += size; return; }
    rmSync(file, { force: true });
    total = Math.max(total, maxBytes); // everything older goes too: no gaps in the history
    freed += size;
  });
  return freed;
}

/** Zips the project's code (not its data/ or database files). Keeps the last 30 (see pruneSnapshots). */
export function snapshotProject(uuid: string, reason: string): Snapshot {
  const root = ensureProjectDir(uuid);
  const entries: Record<string, Uint8Array> = {};
  // Code, not assets: files over 5 MB are left out, and the whole copy stays
  // under SNAPSHOT_MAX_BYTES (smallest files first), since 30 are kept per bot.
  let total = 0;
  const skipped: string[] = [];
  const candidates = listFiles(uuid).filter((f) => !f.isDir && !isPersistentData(f.path)).sort((a, b) => a.size - b.size);
  for (const f of candidates) {
    if (f.size > SNAPSHOT_FILE_MAX_BYTES || total + f.size > SNAPSHOT_MAX_BYTES) { skipped.push(f.path); continue; }
    try { entries[f.path] = readFileSync(path.join(root, f.path)); } catch (err) {
      if (isGone(err)) continue;
      if (!isNoAccess(err)) throw err;
      skipped.push(f.path); // private to the bot: an undo leaves it as it is
      continue;
    }
    total += f.size;
  }
  const dir = path.join(SNAPSHOT_DIR, uuid);
  mkdirSync(dir, { recursive: true });
  // The id is the time in ms; two snapshots in the same millisecond (an undo
  // point, then the next fix's) must not overwrite each other.
  let createdAt = Date.now();
  while (existsSync(path.join(dir, `${createdAt}.zip`))) createdAt++;
  const id = String(createdAt);
  // `skipped`: files too big to keep in the copy. A restore leaves them as they are.
  entries[".kojy-snapshot.json"] = new TextEncoder().encode(JSON.stringify({ reason, createdAt, skipped }));
  writeFileSync(path.join(dir, `${id}.zip`), zipSync(entries, { level: 6 }));
  pruneSnapshots(uuid);
  return { id, reason, createdAt, files: Object.keys(entries).length - 1 };
}

/**
 * Snapshot before an owner's own change (a save in the code editor, a delete,
 * a zip upload) — unless the newest snapshot already has this reason and is
 * younger than `withinMs`, so a burst of saves doesn't push out older versions.
 */
export function snapshotUnlessRecent(uuid: string, reason: string, withinMs: number): Snapshot | null {
  if (!listFiles(uuid).some((f) => !f.isDir && !isPersistentData(f.path))) return null; // nothing to keep yet
  const newest = listSnapshots(uuid)[0];
  if (newest && newest.reason === reason && Date.now() - newest.createdAt < withinMs) return null;
  return snapshotProject(uuid, reason);
}

export function listSnapshots(uuid: string): Snapshot[] {
  const dir = path.join(SNAPSHOT_DIR, uuid);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((n) => n.endsWith(".zip")).sort().reverse().map((name) => {
    // V-04: only decompress the small metadata entry; count the rest from the
    // zip's directory instead of unpacking every snapshot on every listing.
    let count = 0;
    const files = unzipSync(readFileSync(path.join(dir, name)), {
      filter: (f) => { if (f.name === ".kojy-snapshot.json") return true; if (!f.name.endsWith("/")) count++; return false; },
    });
    const meta = files[".kojy-snapshot.json"];
    const info = meta ? JSON.parse(strFromU8(meta)) as { reason: string; createdAt: number } : { reason: "", createdAt: Number(name.slice(0, -4)) };
    return { id: name.slice(0, -4), reason: info.reason, createdAt: info.createdAt, files: count };
  });
}

/**
 * Puts the code back exactly as it was in the snapshot: changed files are
 * restored and files added since are removed. data/ and databases are untouched.
 */
/**
 * Puts the bot's files back as they were in a snapshot. Returns how many
 * files really changed (rewritten, brought back or deleted): files that were
 * already the same are left alone and not counted, so "restored 2 files"
 * is never said when only 1 changed.
 */
export function restoreSnapshot(uuid: string, id: string): number {
  if (!/^\d+$/.test(id)) throw new ProjectFileError("Invalid snapshot id");
  const file = path.join(SNAPSHOT_DIR, uuid, `${id}.zip`);
  if (!existsSync(file)) throw new ProjectFileError("That snapshot no longer exists");
  const files = unzipSync(readFileSync(file));
  let leftOut = new Set<string>();
  try { leftOut = new Set((JSON.parse(strFromU8(files[".kojy-snapshot.json"] ?? new Uint8Array())) as { skipped?: string[] }).skipped ?? []); } catch { /* an old snapshot */ }
  delete files[".kojy-snapshot.json"];
  const root = ensureProjectDir(uuid);
  let changed = 0;
  for (const f of listFiles(uuid)) {
    // Files the snapshot left out (too big) stay as they are; older snapshots
    // didn't list them, so a big file is never removed by a restore either.
    if (leftOut.has(f.path) || f.size > SNAPSHOT_FILE_MAX_BYTES) continue;
    if (!f.isDir && !isPersistentData(f.path) && !(f.path in files)) {
      rmSync(path.join(root, f.path), { force: true });
      changed++;
    }
  }
  for (const [rel, data] of Object.entries(files)) {
    const target = resolveInside(uuid, rel);
    if (existsSync(target)) {
      try {
        if (statSync(target).isFile() && Buffer.compare(readFileSync(target), Buffer.from(data)) === 0) continue;
      } catch { /* unreadable: write it */ }
    }
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, data);
    changed++;
  }
  return changed;
}

/**
 * What restoring a snapshot would change, file by file: "added" = the
 * snapshot brings it back, "removed" = restoring deletes it (it was added
 * since), "modified" = with the diff from now to the snapshot's version.
 */
/**
 * What changed between a snapshot and the code now — or, step 39, between two
 * snapshots (`against`: the newer one). "added" = in the snapshot, not now.
 */
export function compareSnapshot(uuid: string, id: string, maxFiles = 30, against?: string): { files: FileDiff[]; more: number } {
  const load = (sid: string): Record<string, Uint8Array> => {
    if (!/^\d+$/.test(sid)) throw new ProjectFileError("Invalid snapshot id");
    const file = path.join(SNAPSHOT_DIR, uuid, `${sid}.zip`);
    if (!existsSync(file)) throw new ProjectFileError("That snapshot no longer exists");
    const z = unzipSync(readFileSync(file));
    delete z[".kojy-snapshot.json"];
    return z;
  };
  const snap = load(id);
  let now: Map<string, Uint8Array>;
  if (against) {
    now = new Map(Object.entries(load(against)));
  } else {
    const root = ensureProjectDir(uuid);
    now = new Map(listFiles(uuid).filter((f) => !f.isDir && !isPersistentData(f.path) && f.size <= 5 * 1024 * 1024)
      .flatMap((f) => {
        try { return [[f.path, readFileSync(path.join(root, f.path))] as const]; } catch (err) { if (isNoAccess(err) || isGone(err)) return []; throw err; }
      }));
  }
  const text = (b: Uint8Array): string | null => (b.length > MAX_EDIT_BYTES || b.includes(0) ? null : strFromU8(b));
  const out: FileDiff[] = [];
  for (const rel of [...new Set([...now.keys(), ...Object.keys(snap)])].sort()) {
    const then = snap[rel];
    const nowBytes = now.get(rel);
    if (!nowBytes) {
      const t = then ? text(then) : null;
      out.push({ path: rel, change: "added", added: t ? t.split("\n").length : 0, removed: 0, diff: null });
      continue;
    }
    if (!then) { out.push({ path: rel, change: "removed", added: 0, removed: (text(nowBytes) ?? "").split("\n").length, diff: null }); continue; }
    if (Buffer.from(nowBytes).equals(Buffer.from(then))) continue;
    const a = text(nowBytes), b = text(then);
    const d = a !== null && b !== null ? lineDiff(a, b, 2, 4000) : null;
    out.push({ path: rel, change: "modified", added: d?.added ?? 0, removed: d?.removed ?? 0, diff: d?.text ?? null });
  }
  return { files: out.slice(0, maxFiles), more: Math.max(0, out.length - maxFiles) };
}

export function removeSnapshots(uuid: string): void {
  rmSync(path.join(SNAPSHOT_DIR, uuid), { recursive: true, force: true });
  rmSync(path.join(KNOWN_GOOD_DIR, `${uuid}.zip`), { force: true });
}

// ── the last code the bot ran fine with ─────────────────────────────────────

/**
 * Keeps the bot's code as "the last version that ran fine" (one per bot,
 * not in Undo). Called after a run went well for a while; does nothing when
 * that code is already the one kept. Returns whether it saved.
 */
export function saveKnownGood(uuid: string): boolean {
  const fingerprint = codeFingerprint(uuid);
  if (!Object.keys(fingerprint).length) return false;
  const file = path.join(KNOWN_GOOD_DIR, `${uuid}.zip`);
  const kept = knownGood(uuid);
  if (kept && JSON.stringify(kept.fingerprint) === JSON.stringify(fingerprint)) return false;
  const root = projectDir(uuid);
  const entries: Record<string, Uint8Array> = {};
  for (const rel of Object.keys(fingerprint)) entries[rel] = readFileSync(path.join(root, rel));
  entries[".kojy-known-good.json"] = new TextEncoder().encode(JSON.stringify({ savedAt: Date.now(), fingerprint }));
  mkdirSync(KNOWN_GOOD_DIR, { recursive: true });
  writeFileSync(file, zipSync(entries, { level: 6 }));
  return true;
}

/** A file as a saved version holds it: absent, or there (text null when it isn't text). */
export type KeptFile = { exists: false } | { exists: true; text: string | null };

const keptFile = (zipFile: string, rel: string): KeptFile => {
  const got = unzipSync(readFileSync(zipFile), { filter: (f) => f.name === rel })[rel];
  if (!got) return { exists: false };
  return { exists: true, text: got.includes(0) ? null : strFromU8(got) };
};

/** One file as it was in the last version that ran fine; null when no such version was kept. */
export function knownGoodFile(uuid: string, rel: string): KeptFile | null {
  const file = path.join(KNOWN_GOOD_DIR, `${uuid}.zip`);
  if (!existsSync(file)) return null;
  try { return keptFile(file, rel); } catch { return null; }
}

/** When the last version that ran fine was kept, and its fingerprint; null when there's none. */
export function knownGood(uuid: string): { savedAt: number; fingerprint: Record<string, string> } | null {
  const file = path.join(KNOWN_GOOD_DIR, `${uuid}.zip`);
  if (!existsSync(file)) return null;
  try {
    const meta = unzipSync(readFileSync(file), { filter: (f) => f.name === ".kojy-known-good.json" })[".kojy-known-good.json"];
    return meta ? JSON.parse(strFromU8(meta)) as { savedAt: number; fingerprint: Record<string, string> } : null;
  } catch {
    return null;
  }
}

/**
 * What changed in the code since the last version that ran fine, file by
 * file ("modified" with the diff from then to now, "added" = new since,
 * "removed" = gone since). null when no such version was kept.
 */
export function changesSinceKnownGood(uuid: string, maxFiles = 30): { savedAt: number; files: FileDiff[]; more: number } | null {
  const file = path.join(KNOWN_GOOD_DIR, `${uuid}.zip`);
  if (!existsSync(file)) return null;
  const then = unzipSync(readFileSync(file));
  const meta = then[".kojy-known-good.json"];
  delete then[".kojy-known-good.json"];
  const savedAt = meta ? (JSON.parse(strFromU8(meta)) as { savedAt: number }).savedAt : 0;
  const root = projectDir(uuid);
  const now = codeFingerprint(uuid);
  const text = (b: Uint8Array): string | null => (b.length > MAX_EDIT_BYTES || b.includes(0) ? null : strFromU8(b));
  const out: FileDiff[] = [];
  for (const rel of [...new Set([...Object.keys(now), ...Object.keys(then)])].sort()) {
    const old = then[rel];
    if (!(rel in now)) { out.push({ path: rel, change: "removed", added: 0, removed: old ? (text(old) ?? "").split("\n").length : 0, diff: null }); continue; }
    const current = readFileSync(path.join(root, rel));
    if (!old) { out.push({ path: rel, change: "added", added: (text(current) ?? "").split("\n").length, removed: 0, diff: null }); continue; }
    if (Buffer.from(current).equals(Buffer.from(old))) continue;
    const a = text(old), b = text(current);
    const d = a !== null && b !== null ? lineDiff(a, b, 2, 4000) : null;
    out.push({ path: rel, change: "modified", added: d?.added ?? 0, removed: d?.removed ?? 0, diff: d?.text ?? null });
  }
  return { savedAt, files: out.slice(0, maxFiles), more: Math.max(0, out.length - maxFiles) };
}

/**
 * Puts the code back as it was the last time the bot ran fine (see
 * saveKnownGood); data/ and database files stay as they are. The current
 * code is kept as an Undo snapshot first (`label`). Returns when that code
 * was kept and the Undo snapshot's id — or null when there's nothing to go
 * back to (none kept, or the code is already that code).
 */
export function restoreKnownGood(uuid: string, label: string): { savedAt: number; snapshotId: string } | null {
  const file = path.join(KNOWN_GOOD_DIR, `${uuid}.zip`);
  if (!existsSync(file)) return null;
  const then = unzipSync(readFileSync(file));
  const metaBytes = then[".kojy-known-good.json"];
  delete then[".kojy-known-good.json"];
  if (!metaBytes || !Object.keys(then).length) return null;
  const meta = JSON.parse(strFromU8(metaBytes)) as { savedAt: number; fingerprint: Record<string, string> };
  const now = codeFingerprint(uuid);
  if (fingerprintChanges(now, meta.fingerprint).length === 0) return null;
  const snapshot = snapshotProject(uuid, label);
  const root = projectDir(uuid);
  for (const rel of Object.keys(now)) if (!(rel in then)) rmSync(path.join(root, rel), { force: true });
  for (const [rel, data] of Object.entries(then)) {
    const target = resolveInside(uuid, rel);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, data);
  }
  return { savedAt: meta.savedAt, snapshotId: snapshot.id };
}

/**
 * Writes a snapshot's code into `dest` (an empty folder), plus the bot's
 * current data/ and database files (snapshots don't keep those) — the code
 * as it was, with the data as it is, e.g. to run the old code in a test room.
 */
export function extractSnapshot(uuid: string, id: string, dest: string): void {
  if (!/^\d+$/.test(id)) throw new ProjectFileError("Invalid snapshot id");
  const file = path.join(SNAPSHOT_DIR, uuid, `${id}.zip`);
  if (!existsSync(file)) throw new ProjectFileError("That snapshot no longer exists");
  const files = unzipSync(readFileSync(file));
  delete files[".kojy-snapshot.json"];
  const root = path.resolve(dest);
  for (const [rel, data] of Object.entries(files)) {
    const target = path.resolve(root, rel);
    if (!target.startsWith(root + path.sep)) continue; // never outside dest
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, data);
  }
  const live = projectDir(uuid);
  for (const f of listFiles(uuid)) {
    if (f.isDir || !isPersistentData(f.path)) continue;
    const target = path.join(root, f.path);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, readFileSync(path.join(live, f.path)));
  }
}

/** Writes the last version of the code that ran fine into `dest` (code only); false when none was kept. */
export function extractKnownGood(uuid: string, dest: string): boolean {
  const file = path.join(KNOWN_GOOD_DIR, `${uuid}.zip`);
  if (!existsSync(file)) return false;
  const files = unzipSync(readFileSync(file));
  delete files[".kojy-known-good.json"];
  const root = path.resolve(dest);
  for (const [rel, data] of Object.entries(files)) {
    const target = path.resolve(root, rel);
    if (!target.startsWith(root + path.sep)) continue; // never outside dest
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, data);
  }
  return true;
}

/** One file as an Undo snapshot holds it. */
export function snapshotFile(uuid: string, id: string, rel: string): KeptFile {
  if (!/^\d+$/.test(id)) throw new ProjectFileError("Invalid snapshot id");
  const file = path.join(SNAPSHOT_DIR, uuid, `${id}.zip`);
  if (!existsSync(file)) throw new ProjectFileError("That snapshot no longer exists");
  return keptFile(file, rel);
}

/** Removes one snapshot (e.g. one taken before a change that never happened). */
export function deleteSnapshot(uuid: string, id: string): void {
  if (!/^\d+$/.test(id)) throw new ProjectFileError("Invalid snapshot id");
  rmSync(path.join(SNAPSHOT_DIR, uuid, `${id}.zip`), { force: true });
}

/**
 * path → sha256 of each code file (what a snapshot keeps: not data/ or
 * databases, nothing over 5 MB). Two fingerprints differ when anyone changed,
 * added or removed code in between.
 */
export function codeFingerprint(uuid: string): Record<string, string> {
  const root = projectDir(uuid);
  const out: Record<string, string> = {};
  if (!existsSync(root)) return out;
  for (const f of listFiles(uuid)) {
    if (f.isDir || isPersistentData(f.path) || f.size > 5 * 1024 * 1024) continue;
    try { out[f.path] = createHash("sha256").update(readFileSync(path.join(root, f.path))).digest("hex"); } catch { /* gone meanwhile */ }
  }
  return out;
}

/** Files that were added, removed or changed between two fingerprints. */
export function fingerprintChanges(before: Record<string, string>, after: Record<string, string>): string[] {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((p) => before[p] !== after[p]).sort();
}
