/**
 * Every command a bot answers, read from its code (codeintel.py commands).
 * Nothing in the bot runs; the plain system Python reads the files as the
 * bot's sandbox user. The answer is kept until a .py file changes.
 * OWNERSHIP: apps/runner/src/agent
 */

import { readdirSync, statSync, type Dirent } from "node:fs";
import path from "node:path";
import { projectDir, type BotCommands } from "@kojyai/shared/projects";
import { CODEINTEL } from "../supervisor.js";
import { captureAs, grantDir, sandboxUid } from "../sandbox.js";

const SKIP = new Set(["venv", ".venv", "data", "node_modules", "__pycache__", ".git", "site-packages"]);
const cache = new Map<string, { stamp: string; list: BotCommands }>();

/** Changes whenever a .py file is added, removed or edited. */
function stamp(dir: string): string {
  let newest = 0, count = 0, size = 0;
  const walk = (d: string, depth: number) => {
    if (depth > 8 || count > 2000) return;
    let entries: Dirent[];
    try { entries = readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.isDirectory()) { if (!SKIP.has(e.name) && !e.name.startsWith(".")) walk(path.join(d, e.name), depth + 1); continue; }
      if (!e.name.endsWith(".py")) continue;
      try {
        const st = statSync(path.join(d, e.name));
        newest = Math.max(newest, st.mtimeMs); size += st.size; count++;
      } catch { /* gone */ }
    }
  };
  walk(dir, 0);
  return `${count}:${size}:${newest}`;
}

export class CommandListError extends Error {}

/** The bot's commands; throws CommandListError when the code can't be read. */
export async function listCommands(project: { id: number; uuid: string }): Promise<BotCommands> {
  const dir = projectDir(project.uuid);
  const now = stamp(dir);
  const hit = cache.get(project.uuid);
  if (hit && hit.stamp === now) return hit.list;
  const uid = sandboxUid(project.id);
  grantDir(dir, uid);
  const r = await captureAs(uid, process.env.PYTHON_BIN ?? "python3", ["-I", CODEINTEL, "commands", "."], dir,
    { PATH: process.env.PATH, HOME: dir, PYTHONDONTWRITEBYTECODE: "1" }, 30_000);
  let list: BotCommands;
  try {
    list = JSON.parse(r.out.trim().split("\n").pop() ?? "") as BotCommands;
  } catch {
    throw new CommandListError(`Couldn't read the bot's commands: ${r.out.trim().slice(-300) || `exit ${r.code}`}`);
  }
  cache.set(project.uuid, { stamp: now, list });
  return list;
}
