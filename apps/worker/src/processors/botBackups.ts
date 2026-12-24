/**
 * The nightly copy of every bot's folder (code + data/ + bot.db), made by the
 * daily backup job next to the database dump. See
 * packages/shared/src/projects/backups.ts for the layout.
 *
 * The worker must see the same bot folder as the website: it checks the
 * folder's id (step 9) and reports, instead of backing up an empty folder.
 * Never throws: a bot backup problem must not stop the database backup.
 */

import { existsSync } from "node:fs";
import path from "node:path";
import {
  BOT_BACKUP_DIR, FOLDER_KEY, PROJECTS_DIR, backupAllBots, folderId, folderMismatch, type FolderAnnouncement, type NightlyResult,
} from "@kojyai/shared/projects";

export const BOT_BACKUP_STATUS_KEY = "backup:bots:last";

export interface BotBackupStatus {
  ok: boolean;
  at: number;
  night?: string;
  bots?: number;
  saved?: number;
  bytes?: number;
  empty?: number;
  failed?: NightlyResult["failed"];
  unsteady?: string[];
  unreadable?: string[];
  copiedToCloud?: boolean;
  error?: string;
}

export interface BotBackupDeps {
  listBots: () => Promise<{ uuid: string; name: string }[]>;
  readAnnouncement: () => Promise<string | null>;
  /** Copies tonight's folder to cloud storage (only when configured). */
  copyToCloud?: ((dir: string, night: string) => Promise<void>) | undefined;
  now?: () => number;
}

/** Why this worker can't back up the bots, or null when it can. */
export function botFolderProblem(bots: number, announced: string | null): string | null {
  if (!bots) return null;
  let api: FolderAnnouncement | null = null;
  try { api = announced ? JSON.parse(announced) as FolderAnnouncement : null; } catch { api = null; }
  const id = folderId(PROJECTS_DIR, false);
  const mismatch = folderMismatch({ path: PROJECTS_DIR, id }, api, "worker");
  if (mismatch) return mismatch;
  if (!existsSync(PROJECTS_DIR) || !id) {
    return `The worker can't see the bot files: its PROJECTS_DIR (${PROJECTS_DIR}) isn't the website's bot folder. `
      + "Give the worker the same folder as the website (in Docker: mount the projects volume), or bots aren't backed up.";
  }
  return null;
}

export async function backupBotFolders(deps: BotBackupDeps): Promise<BotBackupStatus> {
  const now = deps.now ?? Date.now;
  try {
    const bots = await deps.listBots();
    const problem = botFolderProblem(bots.length, await deps.readAnnouncement().catch(() => null));
    if (problem) return { ok: false, at: now(), bots: bots.length, error: problem };
    const result = await backupAllBots(bots, now());
    let copiedToCloud = false;
    let cloudError: string | null = null;
    if (deps.copyToCloud && result.saved) {
      try {
        await deps.copyToCloud(path.join(BOT_BACKUP_DIR, result.night), result.night);
        copiedToCloud = true;
      } catch (err) {
        cloudError = `Saved on this server, but copying to cloud storage failed: ${err instanceof Error ? err.message.slice(0, 200) : String(err)}`;
      }
    }
    const failed = result.failed.length
      ? `${result.failed.length} bot${result.failed.length === 1 ? "" : "s"} not saved: ${result.failed.map((f) => `${f.name || f.uuid} (${f.error})`).join("; ").slice(0, 300)}`
      : null;
    const error = [failed, cloudError].filter(Boolean).join(" ");
    return {
      ok: !error, at: now(), night: result.night, bots: result.bots, saved: result.saved, bytes: result.bytes,
      empty: result.empty, failed: result.failed, unsteady: result.unsteady, unreadable: result.unreadable, copiedToCloud,
      ...(error ? { error } : {}),
    };
  } catch (err) {
    return { ok: false, at: now(), error: err instanceof Error ? err.message.slice(0, 300) : String(err) };
  }
}

export { FOLDER_KEY };
