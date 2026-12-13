/**
 * Step 25: packages that stay working. Once a bot has run 10 minutes without
 * crashing, the exact versions in its environment are saved next to its code
 * as requirements.lock. Reinstalls use them as constraints while
 * requirements.txt (and the base packages) are what they were when it was
 * saved, so a library's new release can't break a working bot overnight.
 * OWNERSHIP: apps/runner
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

export const LOCK_FILE = "requirements.lock";
export const LOCK_AFTER_MS = 10 * 60_000;
const HEADER = /^# KojyAI lock ([0-9a-f]{64})\b/;

/** `pip freeze` output as lock lines: pinned packages only (no pip/setuptools/wheel, editable or local paths). */
export function lockLines(freeze: string): string[] {
  return freeze.split("\n").map((l) => l.trim())
    .filter((l) => /^[A-Za-z0-9][A-Za-z0-9._-]*(\[[^\]]*\])?==[^\s;]+$/.test(l))
    .filter((l) => !/^(pip|setuptools|wheel|distribute)==/i.test(l))
    .sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
}

export function lockText(hash: string, freeze: string, now = new Date()): string {
  return `# KojyAI lock ${hash} — saved ${now.toISOString().slice(0, 10)} after the bot ran 10 minutes without crashing.\n` +
    "# The exact versions that worked: reinstalls use them while requirements.txt stays the same.\n" +
    "# To move to newer versions, use Update packages (it tests them first), or delete this file.\n" +
    `${lockLines(freeze).join("\n")}\n`;
}

/** The lock's file when it was saved for these exact requirements (else null: they changed since). */
export function usableLock(dir: string, hash: string): string | null {
  const file = path.join(dir, LOCK_FILE);
  if (!existsSync(file)) return null;
  try { return HEADER.exec(readFileSync(file, "utf8"))?.[1] === hash ? file : null; } catch { return null; }
}

/** Whether a lock for these requirements is already saved. */
export const hasLock = (dir: string, hash: string) => usableLock(dir, hash) !== null;

export function writeLock(dir: string, hash: string, freeze: string): number {
  const text = lockText(hash, freeze);
  writeFileSync(path.join(dir, LOCK_FILE), text);
  return text.split("\n").filter((l) => l && !l.startsWith("#")).length;
}
