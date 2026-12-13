/**
 * Before set_entrypoint saves a start point, check it points at something:
 * the file exists and, for a Highrise bot, the class is really in it.
 * Saving "bot:MyBot" when the class is called Bot used to look fine until
 * the bot failed to start.
 */

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { isStartCommand } from "@kojyai/shared/projects";

const CLASS_LINE = /^class\s+([A-Za-z_]\w*)\s*(\([^)]*\))?\s*:/gm;

function readSmall(file: string): string | null {
  try {
    if (statSync(file).size > 1_000_000) return null;
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

/** "Bot(BaseBot), Helper" — the top-level classes in some Python source. */
function classesIn(source: string): string[] {
  return [...source.matchAll(CLASS_LINE)].map((m) => `${m[1]}${m[2] ? m[2].replace(/\s+/g, "") : ""}`);
}

/** Top-level .py files (and one level of folders) with a class based on BaseBot. */
function botClassesNearby(dir: string): string[] {
  const out: string[] = [];
  const look = (rel: string) => {
    const src = readSmall(path.join(dir, rel));
    if (!src) return;
    for (const c of classesIn(src)) if (/\(.*BaseBot.*\)/.test(c)) out.push(`${rel.replace(/\.py$/, "").replace(/\/__init__$/, "").split("/").join(".")}:${c.replace(/\(.*$/, "")}`);
  };
  try {
    for (const name of readdirSync(dir).sort()) {
      if (/^(venv|\.venv|data|node_modules|__pycache__)$/.test(name) || name.startsWith(".")) continue;
      const full = path.join(dir, name);
      if (name.endsWith(".py")) look(name);
      else if (statSync(full).isDirectory()) {
        for (const inner of readdirSync(full).sort()) if (inner.endsWith(".py")) look(`${name}/${inner}`);
      }
      if (out.length >= 6) break;
    }
  } catch { /* unreadable folder */ }
  return out;
}

/** Is `name` defined or imported at the top level of this source? */
function definesName(source: string, name: string): boolean {
  const n = name.replace(/[$()*+.?[\\\]^{|}]/g, "\\$&");
  return new RegExp(`^class\\s+${n}\\b`, "m").test(source)
    || new RegExp(`^${n}\\s*(?::[^=\\n]*)?=`, "m").test(source)
    || new RegExp(`^from\\s+\\S+\\s+import\\s+(?:\\([^)]*\\b${n}\\b[^)]*\\)|[^\\n]*\\b${n}\\b)`, "m").test(source)
    || new RegExp(`^import\\s+[^\\n]*\\bas\\s+${n}\\b`, "m").test(source);
}

/** Why this start point can't work in this bot folder, or null when it looks right. */
export function entrypointTargetProblem(dir: string, entry: string): string | null {
  const e = entry.trim();
  if (isStartCommand(e)) {
    // Only the plain "python file.py" form is checked; anything else is the owner's command.
    const m = /^run:\s*(?:cd\s+(\S+)\s*&&\s*)?python3?(?:\s+-[uBO]+)*\s+([^\s;&|$`]+\.py)\b/.exec(e);
    if (!m) return null;
    const rel = path.posix.join(m[1] ?? ".", m[2]!);
    if (path.isAbsolute(m[2]!) || rel.startsWith("..")) return null;
    if (existsSync(path.join(dir, rel))) return null;
    return `There's no ${rel} in this bot, so "${e}" can't start it. Create the file first, or point run: at the file that starts the bot.`;
  }
  const [mod, cls] = e.split(":") as [string, string];
  const base = mod.split(".").join("/");
  const file = [`${base}.py`, `${base}/__init__.py`].find((f) => existsSync(path.join(dir, f)));
  const nearby = botClassesNearby(dir);
  const hint = nearby.length ? ` Bot classes found: ${nearby.join(", ")}.` : "";
  if (!file) return `There's no ${base}.py in this bot, so ${e} can't start.${hint}`;
  const src = readSmall(path.join(dir, file));
  if (src === null || definesName(src, cls)) return null;
  const classes = classesIn(src);
  return `${file} has no class ${cls}, so ${e} can't start.${classes.length ? ` Classes in ${file}: ${classes.slice(0, 8).join(", ")}.` : ""}${hint}`;
}
