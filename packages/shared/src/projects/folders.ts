/**
 * Where bot files live, the same for the website (API), the runner and the
 * worker.
 * OWNERSHIP: packages/shared/src/projects
 *
 * Before: without PROJECTS_DIR set, the API used "./data/projects" from
 * whatever folder it was started in, while the runner used /app/projects.
 * Uploaded files then seemed to vanish (the runner looked elsewhere).
 *
 * Now there is one default for everyone: data/projects and data/venvs at the
 * root of the KojyAI checkout (found from the current folder, so it doesn't
 * matter which app started where). Docker images set both explicitly.
 *
 * And the folder carries an identity: the API writes a random id into
 * PROJECTS_DIR/.kojy-folder-id and announces it in Redis; the runner compares
 * the id in ITS PROJECTS_DIR with the announced one and refuses to start when
 * they differ — the same folder can have different paths in different
 * containers, so paths alone can't be compared.
 */

import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

/** The KojyAI checkout's root (the folder with pnpm-workspace.yaml), or null. */
export function workspaceRoot(from = process.cwd()): string | null {
  let dir = path.resolve(from);
  for (;;) {
    if (existsSync(path.join(dir, "pnpm-workspace.yaml"))) return dir;
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

/** Where data goes when PROJECTS_DIR / VENVS_DIR aren't set. */
export function defaultDataDir(): string {
  return path.join(workspaceRoot() ?? process.cwd(), "data");
}

export const PROJECTS_DIR = path.resolve(process.env.PROJECTS_DIR || path.join(defaultDataDir(), "projects"));
export const VENVS_DIR = path.resolve(process.env.VENVS_DIR || path.join(defaultDataDir(), "venvs"));

export const FOLDER_ID_FILE = ".kojy-folder-id";
/** Redis key where the API announces its bot folder: {"id","path","at"}. */
export const FOLDER_KEY = "kojy:projects-folder";

export interface FolderAnnouncement { id: string; path: string; at: number }

/** The id written in this folder, creating one when asked and missing. */
export function folderId(dir: string, create: boolean): string | null {
  const file = path.join(dir, FOLDER_ID_FILE);
  try {
    const id = readFileSync(file, "utf8").trim();
    if (/^[a-f0-9]{16,64}$/.test(id)) return id;
  } catch { /* not there yet */ }
  if (!create) return null;
  mkdirSync(dir, { recursive: true });
  const id = randomBytes(12).toString("hex");
  writeFileSync(file, `${id}\n`);
  return id;
}

/**
 * Why this process's bot folder isn't the API's, in words for the log and
 * the Status page; null when it's the same folder (or the API hasn't said
 * yet).
 */
export function folderMismatch(mine: { path: string; id: string | null }, api: FolderAnnouncement | null, who: "runner" | "worker" = "runner"): string | null {
  if (!api) return null;
  if (mine.id === api.id) return null;
  const where = mine.path === api.path ? `${mine.path} (the same path, but a different folder: another disk, container or volume)` : mine.path;
  const harm = who === "runner" ? "Bots would run old or missing code." : "Bots' files and saved data would not be backed up.";
  return `The website keeps bot files in ${api.path}, but this ${who}'s PROJECTS_DIR is ${where}${mine.id ? ", a different folder" : ", which the website has never used"}. `
    + `${harm} Set PROJECTS_DIR to the same folder for both (in Docker: the same volume), then start the ${who} again.`;
}
