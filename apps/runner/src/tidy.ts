/**
 * Step 37: a tidy disk. Package folders (virtualenvs), code and undo copies
 * whose bot no longer exists are removed: a deleted bot's can be hundreds of MB. Only folders named like a bot (a
 * uuid) and untouched for a day are removed, so one being made right now
 * isn't. When the bots' disk is 80% full, the server's admins are told
 * (once a day), and the Status page shows it.
 * OWNERSHIP: apps/runner
 */

import { readdirSync, realpathSync, statSync } from "node:fs";
import { statfs } from "node:fs/promises";
import path from "node:path";
import { sendAlert, type Database } from "@kojyai/db";
import { botProjects } from "@kojyai/db/schema";
import { pruneSnapshots } from "@kojyai/shared/projects";
import { folderMb } from "./limits.js";
import { createLogger } from "./logger.js";
import { markedUid, removeTree } from "./removeTree.js";
import { sandboxUid } from "./sandbox.js";

const log = createLogger("tidy");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DAY = 86_400_000;
export const DISK_WARN_SHARE = 0.8;

export interface TidyResult { at: number; removed: number; freedMb: number }

/**
 * Removes folders of bots that don't exist (any more): package folders, and
 * (in `codeDirs`) code and undo copies left from before deleting a bot removed
 * everything. The bots' code is the owners' work, so those go only when the
 * list of bots looks right: not empty, and not outnumbered by the leftovers.
 */
export async function tidyLeftovers(db: Database, venvsDir: string, now = Date.now(), codeDirs: string[] = []): Promise<TidyResult> {
  const known = new Set((await db.select({ uuid: botProjects.uuid }).from(botProjects)).map((r) => r.uuid));
  let removed = 0, freedMb = 0;
  const leftovers = (parent: string): string[] => {
    let names: string[] = [];
    try { names = readdirSync(parent); } catch { return []; }
    return names.filter((n) => UUID.test(n) && !known.has(n)).map((n) => path.join(parent, n)).filter((dir) => {
      try { return statSync(dir).isDirectory() && now - statSync(dir).mtimeMs >= DAY; } catch { return false; }
    });
  };
  const dirs = leftovers(venvsDir);
  for (const parent of codeDirs) {
    const found = leftovers(parent);
    if (found.length && (known.size === 0 || found.length > known.size)) {
      log.warn({ parent, found: found.length, bots: known.size }, "Not removing bot folders: more leftovers than bots, so the list of bots may be wrong");
      continue;
    }
    dirs.push(...found);
  }
  for (const dir of dirs) {
    try {
      const mb = folderMb(dir);
      if (await removeTree(dir, markedUid(dir))) { removed++; freedMb += mb; }
    } catch (err) {
      log.warn({ err, dir }, "Couldn't remove a leftover folder");
    }
  }
  if (removed) log.info({ removed, freedMb }, "Removed folders of deleted bots");
  return { at: now, removed, freedMb: Math.round(freedMb) };
}

/** Download caches in a bot's folder: they only save a re-download, and can be hundreds of MB. */
const CACHES = [".npm/_cacache", ".cache/pip"];
/** Smaller than this isn't worth downloading again. */
const CACHE_MB = 50;

/**
 * Per bot: undo copies over their limit (a bot nobody changes any more never
 * made a new one, which is when they're trimmed), and package download caches
 * that haven't been used for a day.
 */
export async function tidyBots(bots: { id: number; uuid: string }[], projectsDir: string, now = Date.now()): Promise<{ copiesMb: number; cachesMb: number }> {
  let copies = 0, caches = 0;
  for (const bot of bots) {
    try { copies += pruneSnapshots(bot.uuid); } catch (err) { log.warn({ err, bot: bot.uuid }, "Couldn't trim a bot's undo copies"); }
    for (const rel of CACHES) {
      const dir = path.join(projectsDir, bot.uuid, rel);
      try {
        // Really inside the bot's folder: a link there could point anywhere.
        if (realpathSync(dir) !== path.join(realpathSync(projectsDir), bot.uuid, rel)) continue;
        const used = Math.max(...["", "tmp", "index-v5", "content-v2"].map((n) => { try { return statSync(path.join(dir, n)).mtimeMs; } catch { return 0; } }));
        if (now - used < DAY) continue;
        const mb = folderMb(dir);
        if (mb >= CACHE_MB && await removeTree(dir, sandboxUid(bot.id))) caches += mb;
      } catch { /* there's no such cache, or it's private to the bot */ }
    }
  }
  const freed = { copiesMb: Math.round(copies / 1048576), cachesMb: Math.round(caches) };
  if (freed.copiesMb || freed.cachesMb) log.info(freed, "Tidied bots' undo copies and download caches");
  return freed;
}

/** The bots' disk: how full, and whether that's worth a warning. */
export async function diskUse(dir: string): Promise<{ totalGb: number; freeGb: number; usedShare: number; warn: boolean } | null> {
  try {
    const st = await statfs(dir);
    const total = st.blocks * st.bsize, free = st.bavail * st.bsize;
    const usedShare = total ? (total - free) / total : 0;
    return { totalGb: +(total / 1e9).toFixed(1), freeGb: +(free / 1e9).toFixed(1), usedShare: +usedShare.toFixed(3), warn: usedShare >= DISK_WARN_SHARE };
  } catch {
    return null;
  }
}

/** Runs the tidy at start (after a few minutes) and daily; warns admins when the disk is 80% full. */
export function startTidy(db: Database, venvsDir: string, projectsDir: string, onResult: (r: TidyResult) => void): void {
  if (process.env.KOJY_TIDY === "off") return;
  let warnedAt = 0;
  const run = async (): Promise<void> => {
    try {
      onResult(await tidyLeftovers(db, venvsDir, Date.now(), [projectsDir, path.join(projectsDir, ".snapshots")]));
      await tidyBots(await db.select({ id: botProjects.id, uuid: botProjects.uuid }).from(botProjects), projectsDir);
      const disk = await diskUse(projectsDir);
      if (disk?.warn && Date.now() - warnedAt > DAY) {
        warnedAt = Date.now();
        void sendAlert(`⚠️ The bots' disk is ${Math.round(disk.usedShare * 100)}% full (${disk.freeGb} GB free). Bots that write files will start failing when it's full.`);
      }
    } catch (err) {
      log.warn({ err }, "The tidy failed");
    }
  };
  setTimeout(() => void run(), 5 * 60_000).unref();
  setInterval(() => void run(), DAY).unref();
}
