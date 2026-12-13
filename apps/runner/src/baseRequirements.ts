/**
 * What KojyAI installs next to a bot's own requirements.txt.
 * OWNERSHIP: apps/runner
 *
 * Highrise bots need the Highrise SDK (launcher.py imports it to start them).
 * Every other bot (Discord, Telegram, any `run:` program) doesn't get it: the
 * SDK pins old versions of shared libraries (typing_extensions < 4), so in a
 * Discord bot newer libraries such as wavelink failed to import and whole
 * cogs were skipped without a word.
 *
 * A `run:` program that imports highrise itself still gets the SDK.
 */

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { isStartCommand } from "@kojyai/shared/projects";

export const HIGHRISE_SDK = "highrise-bot-sdk==25.1.0";
/** Installed for every bot. */
export const ALWAYS_INSTALLED: readonly string[] = ["setuptools<82"];

const SKIP_DIRS = new Set(["node_modules", "__pycache__", "venv", ".venv", "env", "data"]);
const IMPORTS_HIGHRISE = /^[ \t]*(?:from[ \t]+highrise\b|import[ \t]+(?:[\w.]+[ \t]*,[ \t]*)*highrise\b)/m;
const MAX_FILES = 400;
const MAX_FILE_BYTES = 512 * 1024;

/** Whether any of the bot's Python files imports highrise (the venv and data folders aside). */
export function codeImportsHighrise(dir: string): boolean {
  let seen = 0;
  const walk = (folder: string): boolean => {
    let entries: string[];
    try { entries = readdirSync(folder); } catch { return false; }
    for (const name of entries) {
      if (name.startsWith(".") || SKIP_DIRS.has(name)) continue;
      const full = path.join(folder, name);
      let st;
      try { st = statSync(full); } catch { continue; }
      if (st.isDirectory()) { if (walk(full)) return true; continue; }
      if (!name.endsWith(".py") || st.size > MAX_FILE_BYTES) continue;
      if (++seen > MAX_FILES) return false;
      try { if (IMPORTS_HIGHRISE.test(readFileSync(full, "utf8"))) return true; } catch { /* unreadable: skip */ }
    }
    return false;
  };
  return existsSync(dir) && walk(dir);
}

/** Whether a bot is a Highrise bot: started by the launcher (`module:Class`), or code that imports highrise. */
export function needsHighriseSdk(dir: string, entrypoint: string | null | undefined): boolean {
  if (entrypoint && !isStartCommand(entrypoint)) return true;
  return codeImportsHighrise(dir);
}

/** The packages installed before the bot's own requirements.txt. */
export function baseRequirementsFor(dir: string, entrypoint: string | null | undefined): string[] {
  return needsHighriseSdk(dir, entrypoint) ? [HIGHRISE_SDK, ...ALWAYS_INSTALLED] : [...ALWAYS_INSTALLED];
}

/** Whether a venv has the Highrise SDK installed (a venv made when every bot got it). */
export function venvHasHighriseSdk(venv: string): boolean {
  const lib = path.join(venv, "lib");
  let versions: string[];
  try { versions = readdirSync(lib); } catch { return false; }
  return versions.some((v) => v.startsWith("python") && existsSync(path.join(lib, v, "site-packages", "highrise")));
}

/** What the post-install check found (kept in the venv for the report card). */
export interface InstallCheck {
  checkedAt: number;
  /** `pip check` lines: packages whose requirements aren't met. */
  conflicts: string[];
  /** Packages the code imports that are installed but fail to import. */
  broken: Array<{ module: string; where: string; error: string }>;
}

/** Parses codecheck.py --load output into the broken imports. */
export function parseBrokenImports(out: string): InstallCheck["broken"] {
  const broken: InstallCheck["broken"] = [];
  for (const line of out.split("\n")) {
    const m = /^BROKEN ([\w.]+)\|([^|]+)\|(.*)$/.exec(line.trim());
    if (m) broken.push({ module: m[1]!, where: m[2]!, error: m[3]!.slice(0, 400) });
  }
  return broken;
}

/** Parses `pip check` output into its problem lines ("No broken requirements found." → none). */
export function parsePipCheck(code: number | null, out: string): string[] {
  if (code === 0) return [];
  return out.split("\n").map((l) => l.trim())
    .filter((l) => l && !/^No broken requirements/i.test(l) && /\b(has requirement|requires|is not installed|which is incompatible|but you have)\b/i.test(l))
    .slice(0, 20);
}

/** One console line per problem, in plain words. */
export function describeInstallCheck(check: InstallCheck): string[] {
  const lines: string[] = [];
  for (const b of check.broken) {
    const cause = /typing_extensions/i.test(b.error) ? " (an old typing_extensions is installed: another package pins it)" : "";
    lines.push(`⚠ ${b.module} is installed but can't load${cause}: ${b.error} (imported in ${b.where})`);
  }
  for (const c of check.conflicts) lines.push(`⚠ Package conflict: ${c}`);
  return lines;
}
