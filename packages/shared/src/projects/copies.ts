/**
 * Step 30: one bot in many rooms. A copy runs the same code in another room
 * with its own secrets and data; code changes can go to every copy at once.
 * OWNERSHIP: packages/shared/src/projects
 */
import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { ensureProjectDir, isPersistentData, listFiles, projectDir } from "./files.js";

/** Code, not the bot's own things: its data, git history, installed packages, the About page. */
const isCode = (rel: string) => !isPersistentData(rel) && !/(^|\/)(\.git|venv|\.venv|node_modules|__pycache__)(\/|$)/.test(rel) && rel !== "README.md";

/** Makes `to`'s code the same as `from`'s (its data stays). Returns how many files were written and removed. */
export function copyCode(fromUuid: string, toUuid: string): { written: number; removed: number } {
  const from = projectDir(fromUuid);
  const to = ensureProjectDir(toUuid);
  const source = listFiles(fromUuid).filter((f) => !f.isDir && isCode(f.path));
  const keep = new Set(source.map((f) => f.path));
  let removed = 0;
  for (const f of listFiles(toUuid)) {
    if (!f.isDir && isCode(f.path) && !keep.has(f.path)) { rmSync(path.join(to, f.path), { force: true }); removed++; }
  }
  for (const f of source) {
    const dest = path.join(to, f.path);
    mkdirSync(path.dirname(dest), { recursive: true });
    copyFileSync(path.join(from, f.path), dest);
  }
  return { written: source.length, removed };
}

/** Secrets that belong to one room: a copy gets its own. */
export const ROOM_SECRETS = new Set(["HIGHRISE_ROOM_ID", "HIGHRISE_BOT_TOKEN"]);
