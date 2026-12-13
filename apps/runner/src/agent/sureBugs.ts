/**
 * Sure bugs — the few type-checker findings that are never false alarms,
 * shown by check_code ahead of everything else.
 * OWNERSHIP: apps/runner
 *
 * mypy finds many things; most are "may be None" or loose hints (type_check
 * lists those). check_code keeps only mistakes that fail every time the line
 * runs, about the bot's own code:
 *   - attr-defined on the bot's own modules: `core.db has no get_wallet`;
 *   - name-defined: a name that exists nowhere;
 *   - call-arg on the bot's own functions: the wrong number or names of arguments.
 * A finding about a library is left to type_check: a library's type hints
 * can be wrong, the bot's own missing function can't.
 */

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const SKIP_DIRS = new Set(["node_modules", "__pycache__", "venv", ".venv", "env", "data", ".git"]);
const MAX_FILES = 600;

export interface ProjectNames {
  /** Top-level modules and packages (files and folders at the root). */
  modules: Set<string>;
  /** Every function and method defined anywhere in the bot. */
  functions: Set<string>;
  /** Every class defined anywhere in the bot. */
  classes: Set<string>;
}

/** The names the bot's own code defines. */
export function projectNames(dir: string): ProjectNames {
  const names: ProjectNames = { modules: new Set(), functions: new Set(), classes: new Set() };
  let entries: string[] = [];
  try { entries = readdirSync(dir); } catch { return names; }
  for (const e of entries) {
    if (e.startsWith(".") || SKIP_DIRS.has(e)) continue;
    if (e.endsWith(".py")) names.modules.add(e.slice(0, -3));
    else { try { if (statSync(path.join(dir, e)).isDirectory()) names.modules.add(e); } catch { /* gone */ } }
  }
  let seen = 0;
  const walk = (folder: string) => {
    let list: string[];
    try { list = readdirSync(folder); } catch { return; }
    for (const name of list) {
      if (name.startsWith(".") || SKIP_DIRS.has(name)) continue;
      const full = path.join(folder, name);
      let st;
      try { st = statSync(full); } catch { continue; }
      if (st.isDirectory()) { walk(full); continue; }
      if (!name.endsWith(".py") || st.size > 1024 * 1024 || ++seen > MAX_FILES) continue;
      let text = "";
      try { text = readFileSync(full, "utf8"); } catch { continue; }
      for (const m of text.matchAll(/^[ \t]*(?:async[ \t]+)?def[ \t]+(\w+)/gm)) names.functions.add(m[1]!);
      for (const m of text.matchAll(/^[ \t]*class[ \t]+(\w+)/gm)) names.classes.add(m[1]!);
    }
  };
  walk(dir);
  return names;
}

/** Whether `module` (dotted) is one of the bot's own: its first part is a root file or folder. */
const isOwnModule = (module: string, names: ProjectNames) => names.modules.has(module.split(".")[0] ?? "");

/**
 * In `file`, what `ident` is bound to by an import of the bot's own module
 * (`from core import db`, `import core.db as db`, `from . import db`), or null.
 */
export function importedOwnModule(source: string, ident: string, names: ProjectNames): string | null {
  const id = ident.replace(/[^\w]/g, "");
  if (!id) return null;
  for (const raw of source.split("\n")) {
    const line = raw.trim();
    let m = /^from[ \t]+(\.*[\w.]*)[ \t]+import[ \t]+(.+)$/.exec(line);
    if (m) {
      const from = m[1]!;
      const parts = m[2]!.replace(/[()]/g, "").split(",").map((p) => p.trim());
      for (const p of parts) {
        const [name, alias] = p.split(/[ \t]+as[ \t]+/);
        if ((alias ?? name)?.trim() !== id) continue;
        if (from.startsWith(".")) return `${from}${name!.trim()}`;
        if (isOwnModule(from, names)) return `${from}.${name!.trim()}`;
      }
      continue;
    }
    m = /^import[ \t]+(.+)$/.exec(line);
    if (m) {
      for (const p of m[1]!.split(",").map((x) => x.trim())) {
        const [mod, alias] = p.split(/[ \t]+as[ \t]+/);
        const bound = alias?.trim() ?? mod!.trim().split(".")[0];
        if (bound === id && isOwnModule(mod!.trim(), names)) return mod!.trim();
      }
    }
  }
  return null;
}

/** The function a call-arg finding is about: `for "get"`, `in call to "get"`, with its class when it's a method. */
function calledFunction(message: string): { fn: string; cls: string | null } | null {
  const m = /(?:for|call to) "([^"]+)"(?: of "([^"]+)")?/.exec(message);
  return m ? { fn: m[1]!, cls: m[2] ?? null } : null;
}

export interface SureBug { where: string; text: string }

/**
 * The sure bugs among mypy's output (run with --show-error-codes). `readSource`
 * reads a file of the bot by its path as mypy printed it (for the unnamed
 * "Module has no attribute" form of newer mypy versions).
 */
export function sureBugsFromMypy(out: string, names: ProjectNames, readSource: (file: string) => string): SureBug[] {
  const bugs: SureBug[] = [];
  const seen = new Set<string>();
  for (const raw of out.split("\n")) {
    const m = /^(.+?):(\d+)(?::\d+)?: error: (.*?)\s+\[([\w-]+)\]\s*$/.exec(raw.trim());
    if (!m) continue;
    const file = m[1]!.replace(/^\.\//, "");
    const lineNo = Number(m[2]);
    const message = m[3]!;
    const code = m[4]!;
    const where = `${file}:${lineNo}`;
    let text: string | null = null;
    if (code === "attr-defined") {
      const named = /^Module "([\w.]+)" has no attribute "(\w+)"/.exec(message);
      const unnamed = /^Module has no attribute "(\w+)"/.exec(message);
      if (named && (isOwnModule(named[1]!, names))) {
        text = `${named[1]} has no ${named[2]}: calling or importing it fails every time this line runs`;
      } else if (unnamed) {
        const attr = unnamed[1]!;
        const source = readSource(file);
        const line = source.split("\n")[lineNo - 1] ?? "";
        const ident = new RegExp(`([\\w]+)\\s*\\.\\s*${attr}\\b`).exec(line)?.[1];
        const module = ident ? importedOwnModule(source, ident, names) : null;
        if (module) text = `${module.replace(/^\.+/, "")} has no ${attr}: calling it fails every time this line runs`;
      }
    } else if (code === "name-defined") {
      const n = /^Name "([\w.]+)" is not defined/.exec(message);
      if (n) text = `${n[1]} is used but never defined or imported`;
    } else if (code === "call-arg") {
      const call = calledFunction(message);
      if (call && !/^__\w+__$/.test(call.fn) && names.functions.has(call.fn) && (!call.cls || names.classes.has(call.cls))) {
        text = `${message.replace(/"/g, "")}: this call fails every time it runs`;
      }
    }
    if (!text || seen.has(`${where}|${text}`)) continue;
    seen.add(`${where}|${text}`);
    bugs.push({ where, text });
  }
  return bugs;
}

/** mypy's arguments for the bot (the same as type_check's): its packages, a cache kept per bot, the venv and data left out. */
export function mypyArgs(python: string, cache: string, target = "."): string[] {
  return ["--python-executable", python, "--ignore-missing-imports", "--check-untyped-defs", "--no-color-output", "--no-error-summary",
    "--show-error-codes", "--hide-error-context", "--follow-imports", "silent", "--cache-dir", cache, "--exclude", "(^|/)(venv|\\.venv|data|node_modules)/", target];
}

/** Whether mypy's output means it isn't installed. */
export const mypyMissing = (code: number | null, out: string) => code === -1 || /command not found|No such file or directory: 'mypy'|ENOENT/.test(out);

/** Reads a bot file by the relative path mypy printed ("" when it can't). */
export function sourceReader(dir: string): (file: string) => string {
  return (file) => {
    const full = path.resolve(dir, file);
    if (!full.startsWith(path.resolve(dir) + path.sep) || !existsSync(full)) return "";
    try { return readFileSync(full, "utf8"); } catch { return ""; }
  };
}
