/**
 * Removing a deleted bot's folders: its code, its undo copies and its Python
 * environment. The bot runs as its own Linux user, so files it made (its
 * node_modules, a browser cache, folders it made private) can't be removed by
 * the runner's user; those are removed as the user that owns them.
 */
import { existsSync, lstatSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { createLogger } from "./logger.js";
import { spawnAs, sandboxUidBase } from "./sandbox.js";

const log = createLogger("remove");
const MAX_WALK = 200_000;

/** The bot users (uid at or above the sandbox base) that own something under `dir`. */
export function botOwners(dir: string, base = sandboxUidBase()): number[] {
  const uids = new Set<number>();
  const stack = [dir];
  let seen = 0;
  while (stack.length && seen < MAX_WALK) {
    const cur = stack.pop()!;
    let names: string[];
    try { names = readdirSync(cur); } catch { continue; } // a folder the bot made private: its owner is counted below
    for (const name of names) {
      if (++seen > MAX_WALK) break;
      const p = path.join(cur, name);
      try {
        const st = lstatSync(p);
        if (st.uid >= base) uids.add(st.uid);
        if (st.isDirectory()) stack.push(p);
      } catch { /* gone already */ }
    }
  }
  try { const st = lstatSync(dir); if (st.uid >= base) uids.add(st.uid); } catch { /* ignore */ }
  return [...uids];
}

function runAs(uid: number, args: string[]): Promise<void> {
  return new Promise<void>((resolve) => {
    try {
      const { child } = spawnAs(uid, args[0]!, args.slice(1), { stdio: "ignore", env: { PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin", LANG: "C.UTF-8" } });
      child.once("exit", () => resolve());
      child.once("error", () => resolve());
    } catch { resolve(); }
  });
}

/**
 * Removes `dir` completely. `uid` is the bot's user when it's known; others
 * that own files in it are found from the files themselves. True when it's gone.
 */
export async function removeTree(dir: string, uid?: number): Promise<boolean> {
  if (!existsSync(dir)) return true;
  try { rmSync(dir, { recursive: true, force: true }); return true; } catch { /* read-only folders, or files that are the bot's */ }
  // Folders of the runner's own made read-only: writable again, then gone.
  spawnSync("chmod", ["-R", "u+rwX", "--", dir], { stdio: "ignore" });
  try { rmSync(dir, { recursive: true, force: true }); return true; } catch { /* the bot's own files */ }
  const owners = new Set(botOwners(dir));
  if (uid !== undefined && Number.isInteger(uid)) owners.add(uid);
  for (const owner of owners) {
    // Its own files first; then let the runner's user in, so what's left can go.
    await runAs(owner, ["chmod", "-R", "u+rwX,o+rwx", "--", dir]);
    await runAs(owner, ["rm", "-rf", "--", dir]);
  }
  try { rmSync(dir, { recursive: true, force: true }); } catch (err) {
    log.warn({ err, dir }, "Could not remove every file of a deleted bot");
    return false;
  }
  return !existsSync(dir);
}

/** The uid written into a venv when it was made for a bot user. */
export function markedUid(dir: string): number | undefined {
  const marker = path.join(dir, ".kojy-sandbox-uid");
  if (!existsSync(marker)) return undefined;
  const n = Number(readFileSync(marker, "utf8").trim());
  return Number.isInteger(n) ? n : undefined;
}
