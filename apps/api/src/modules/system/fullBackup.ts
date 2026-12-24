/**
 * "Download everything" on the Status page: the newest database copy and
 * every bot's newest nightly copy in one zip, for the owner to keep somewhere
 * else. The nightly copies live on the same disk as the originals, so a lost
 * server took both with it.
 *
 * It holds the whole database, so: the server's owner only, their password
 * again, and a link that works once, within two minutes. ENCRYPTION_KEY isn't
 * in it (the notes inside say what that means). Streamed from disk, so its
 * size doesn't matter to the server's memory.
 * OWNERSHIP: apps/api/src/modules/system
 */
import { createReadStream, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { Zip, ZipPassThrough, strToU8 } from "fflate";
import { BACKUP_DIR, BOT_BACKUP_DIR } from "@kojyai/shared/projects";

export const FULL_BACKUP_DOWNLOADED = "full_backup_downloaded";
export const fullBackupTokenKey = (token: string): string => `full-backup:${token}`;

const DUMP = /^kojyai-(\d{4}-\d{2}-\d{2})T\d{2}-\d{2}-\d{2}-\d{3}Z\.dump$/;
const NIGHT = /^\d{4}-\d{2}-\d{2}$/;
const BOT_ZIP = /^([0-9a-f]{8}-[0-9a-f-]{27})\.zip$/;
/** This zip format holds up to 4 GB. */
const MAX_BYTES = 3.9 * 1024 ** 3;

interface Kept { path: string; size: number; at: number }
export interface FullBackup { dump: Kept | null; bots: (Kept & { uuid: string })[]; bytes: number }

const names = (dir: string): string[] => { try { return readdirSync(dir); } catch { return []; } };
const kept = (file: string): Kept | null => { try { const s = statSync(file); return s.isFile() && s.size > 0 ? { path: file, size: s.size, at: s.mtimeMs } : null; } catch { return null; } };

/** What there is to download: the newest dump, and each bot's newest copy (a bot missing one night has an older one). */
export function findFullBackup(only?: Set<string>): FullBackup {
  let dump: Kept | null = null;
  for (const n of names(BACKUP_DIR).filter((x) => DUMP.test(x)).sort().reverse()) if ((dump = kept(path.join(BACKUP_DIR, n)))) break;
  const bots = new Map<string, Kept & { uuid: string }>();
  for (const night of names(BOT_BACKUP_DIR).filter((x) => NIGHT.test(x)).sort().reverse()) {
    for (const n of names(path.join(BOT_BACKUP_DIR, night))) {
      const uuid = BOT_ZIP.exec(n)?.[1];
      if (!uuid || bots.has(uuid) || (only && !only.has(uuid))) continue;
      const k = kept(path.join(BOT_BACKUP_DIR, night, n));
      if (k) bots.set(uuid, { ...k, uuid });
    }
  }
  const list = [...bots.values()];
  return { dump, bots: list, bytes: (dump?.size ?? 0) + list.reduce((n, b) => n + b.size, 0) };
}

export function fullBackupProblem(b: FullBackup): string | null {
  if (!b.dump) return "There's no database copy yet. The first one is made within a day of the server starting.";
  if (b.bytes > MAX_BYTES) return "The copies are over 3.9 GB together, too big for one zip. Download the big bots from their own pages (Settings → Backups).";
  return null;
}

const safe = (s: string): string => s.normalize("NFKD").replace(/[^A-Za-z0-9 _-]+/g, "").trim().replace(/\s+/g, "-").slice(0, 60) || "bot";

function readMe(b: FullBackup, bots: Map<string, string>): string {
  const day = (t: number): string => new Date(t).toISOString().slice(0, 16).replace("T", " ") + " UTC";
  return `KojyAI: everything on this server
=================================

Keep this file private: it holds every account, chat and bot.

database/    The whole database (made ${day(b.dump!.at)}).
bots/        Each bot's code and saved data, one zip per bot:
${b.bots.map((x) => `             ${bots.get(x.uuid) ?? x.uuid} (${day(x.at)})`).join("\n") || "             (none yet)"}

What isn't in here
------------------
The server's ENCRYPTION_KEY (in the .env file on the server). Bot tokens and
other secrets are kept encrypted with it. Keep a copy of that key somewhere
else; without it, everything else comes back but secrets must be typed in again.

Putting it back on a new server
-------------------------------
1. Set KojyAI up as in the README, with the same ENCRYPTION_KEY in .env.
2. docker compose up -d postgres
3. docker compose exec -T postgres pg_restore -U kojyai -d kojyai --clean --if-exists < database/<the .dump file>
4. docker compose up -d
5. On each bot's page: Settings, then upload the bot's zip.
`;
}

/** The zip, made while it's being sent. onDone: the last byte was read. */
export async function* fullBackupZip(b: FullBackup, botNames: Map<string, string>, onDone?: () => Promise<void>): AsyncGenerator<Uint8Array> {
  const out: Uint8Array[] = [];
  let failed: Error | null = null;
  const zip = new Zip((err, chunk) => { if (err) failed = err; else if (chunk.length) out.push(chunk); });
  function* ready(): Generator<Uint8Array> {
    if (failed) throw failed;
    while (out.length) yield out.shift()!;
  }
  const notes = new ZipPassThrough("READ-ME.txt");
  zip.add(notes);
  notes.push(strToU8(readMe(b, botNames)), true);
  const files = [
    { name: `database/${path.basename(b.dump!.path)}`, from: b.dump! },
    ...b.bots.map((x) => ({ name: `bots/${safe(botNames.get(x.uuid) ?? "bot")}-${x.uuid.slice(0, 8)}.zip`, from: x })),
  ];
  for (const f of files) {
    const entry = new ZipPassThrough(f.name); // already compressed: stored as it is
    entry.mtime = f.from.at;
    zip.add(entry);
    for await (const chunk of createReadStream(f.from.path, { highWaterMark: 256 * 1024 })) {
      entry.push(new Uint8Array(chunk as Buffer));
      yield* ready();
    }
    entry.push(new Uint8Array(0), true);
    yield* ready();
  }
  zip.end();
  yield* ready();
  await onDone?.();
}
