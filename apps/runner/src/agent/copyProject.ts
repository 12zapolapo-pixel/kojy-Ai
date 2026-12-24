/**
 * A throwaway copy of a bot's folder for a check or a test, so trying things
 * can't change the real files. Left out: caches and installed packages (the
 * bot's own environment is used), and whatever can't be copied: files still
 * private to the bot, sockets and pipes. One such entry must not make every
 * check fail, or Kojy takes a good fix for a broken one.
 * OWNERSHIP: apps/runner/src/agent
 */
import { accessSync, constants, cpSync, lstatSync } from "node:fs";
import path from "node:path";
import { openToKojy } from "../openAccess.js";
import { grantDir } from "../sandbox.js";

const LEAVE_OUT = new Set([".git", "node_modules", "__pycache__", "venv", ".venv", ".cache", ".npm", ".npm-global", ".pnpm-store", ".pythonlibs", ".upm", "__MACOSX"]);

function copyable(src: string): boolean {
  try {
    const st = lstatSync(src);
    if (st.isSymbolicLink()) return true;
    if (st.isDirectory()) { accessSync(src, constants.R_OK | constants.X_OK); return true; }
    if (!st.isFile()) return false;
    accessSync(src, constants.R_OK);
    return true;
  } catch { return false; }
}

/** Copies `dir` into `work` (which exists) for the bot's user. `without`: more names to leave out. Returns what couldn't be copied. */
export async function copyProject(dir: string, work: string, uid: number, without: string[] = []): Promise<string[]> {
  await openToKojy(dir, uid);
  const leaveOut = new Set([...LEAVE_OUT, ...without]);
  const missed: string[] = [];
  cpSync(dir, work, {
    recursive: true,
    filter: (src) => {
      if (src === dir) return true;
      if (leaveOut.has(path.basename(src))) return false;
      if (copyable(src)) return true;
      missed.push(path.relative(dir, src));
      return false;
    },
  });
  grantDir(work, uid);
  return missed;
}
