/**
 * Step 24: checked after every edit — a name imported from the bot's own
 * files must exist there. `from economy import get_wallet` with no
 * get_wallet in economy.py fails the moment the bot starts, and a renamed
 * function breaks every file that still imports the old name.
 * Lenient on purpose (no false alarms): a name defined anywhere in the file,
 * at any indent, counts; files with `__getattr__` or `import *` are skipped.
 * OWNERSHIP: apps/runner/src/agent
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const SKIP_DIRS = new Set(["node_modules", "__pycache__", "venv", ".venv", "env", "data", ".git", "site-packages"]);
const MAX_FILES = 300;

/** The bot's .py files, relative to `root`. */
export function pyFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    let entries: string[];
    try { entries = readdirSync(dir); } catch { return; }
    for (const e of entries) {
      if (out.length >= MAX_FILES) return;
      const full = path.join(dir, e);
      let st;
      try { st = statSync(full); } catch { continue; }
      if (st.isDirectory()) { if (!SKIP_DIRS.has(e) && !e.startsWith(".")) walk(full); } else if (e.endsWith(".py") && st.size < 500_000) out.push(path.relative(root, full));
    }
  };
  walk(root);
  return out;
}

/** Every name a module defines or imports, at any indent; null: it can hand out any name (__getattr__, import *). */
export function definedNames(source: string): Set<string> | null {
  if (/^\s*def\s+__getattr__\s*\(|^\s*from\s+\S+\s+import\s+\*/m.test(source)) return null;
  const names = new Set<string>();
  for (const m of source.matchAll(/^\s*(?:async\s+)?(?:def|class)\s+(\w+)/gm)) names.add(m[1]!);
  for (const m of source.matchAll(/^\s*([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*(?::[^=\n]+)?=(?!=)/gm)) for (const n of m[1]!.split(",")) names.add(n.trim());
  for (const m of source.matchAll(/^\s*(?:from\s+\S+\s+)?import\s+(\(?[^\n#]+(?:\n[^\n#)]*)*\)?)/gm)) {
    for (const part of m[1]!.replace(/[()]/g, "").split(",")) {
      const p = part.trim().split(/\s+as\s+/);
      const n = (p[1] ?? p[0] ?? "").split(".")[0]!.trim();
      if (/^\w+$/.test(n)) names.add(n);
    }
  }
  for (const m of source.matchAll(/\bglobal\s+([\w\s,]+)/g)) for (const n of m[1]!.split(",")) names.add(n.trim());
  for (const m of source.matchAll(/^\s*for\s+([\w\s,]+)\s+in\b|^\s*(?:with|except)\b.*\bas\s+(\w+)/gm)) for (const n of (m[1] ?? m[2] ?? "").split(",")) names.add(n.trim());
  return names;
}

/** The file a module name points to, inside the bot (null: a library). */
export function moduleFile(root: string, fromFile: string, mod: string): string | null {
  const dots = /^\.+/.exec(mod)?.[0].length ?? 0;
  let base = root;
  if (dots) { base = path.dirname(path.join(root, fromFile)); for (let i = 1; i < dots; i++) base = path.dirname(base); }
  const rest = mod.slice(dots).split(".").filter(Boolean);
  const candidates = dots ? [base] : [root, path.dirname(path.join(root, fromFile))];
  for (const b of candidates) {
    const p = path.join(b, ...rest);
    if (rest.length && existsSync(`${p}.py`)) return path.relative(root, `${p}.py`);
    if (existsSync(path.join(p, "__init__.py"))) return path.relative(root, path.join(p, "__init__.py"));
  }
  return null;
}

export interface CrossFileProblem { file: string; line: number; text: string }

/** Imports in `rel` of names its own modules don't have. */
export function importProblems(root: string, rel: string, read = (f: string) => readFileSync(path.join(root, f), "utf8")): CrossFileProblem[] {
  let source: string;
  try { source = read(rel); } catch { return []; }
  const out: CrossFileProblem[] = [];
  const cache = new Map<string, Set<string> | null>();
  const namesOf = (f: string) => { if (!cache.has(f)) { try { cache.set(f, definedNames(read(f))); } catch { cache.set(f, null); } } return cache.get(f)!; };
  source.split("\n").forEach((line, i) => {
    const m = /^\s*from\s+([.\w]+)\s+import\s+\(?([^#)]+)/.exec(line);
    if (!m) return;
    const target = moduleFile(root, rel, m[1]!);
    if (!target || target === rel) return;
    const names = namesOf(target);
    if (!names) return;
    const pkgDir = target.endsWith("__init__.py") ? path.dirname(path.join(root, target)) : null;
    for (const part of m[2]!.split(",")) {
      const n = part.trim().split(/\s+as\s+/)[0]!.trim();
      if (!/^\w+$/.test(n) || names.has(n)) continue;
      // `from pkg import submodule`
      if (pkgDir && (existsSync(path.join(pkgDir, `${n}.py`)) || existsSync(path.join(pkgDir, n, "__init__.py")))) continue;
      out.push({ file: rel, line: i + 1, text: `imports ${n} from ${target}, which has no ${n}` });
    }
  });
  // Modules of the bot used by name: `from core import db` / `import core.db as db`, then `db.get_wallet(...)`.
  const aliases = new Map<string, string>();
  for (const m of source.matchAll(/^\s*from\s+([.\w]+)\s+import\s+\(?([^#)\n]+)/gm)) {
    for (const part of m[2]!.split(",")) {
      const [name, as] = part.trim().split(/\s+as\s+/).map((x) => x.trim());
      const sub = name && moduleFile(root, rel, `${m[1]!}${m[1]!.endsWith(".") ? "" : "."}${name}`);
      if (sub && sub !== rel) aliases.set(as ?? name, sub);
    }
  }
  for (const m of source.matchAll(/^\s*import\s+([\w.]+)\s+as\s+(\w+)/gm)) { const f = moduleFile(root, rel, m[1]!); if (f && f !== rel) aliases.set(m[2]!, f); }
  for (const m of source.matchAll(/^\s*import\s+(\w+)\s*$/gm)) { const f = moduleFile(root, rel, m[1]!); if (f && f !== rel) aliases.set(m[1]!, f); }
  const shadowed = definedNames(source.replace(/^\s*(?:from\s+\S+\s+)?import\b.*$/gm, "")) ?? new Set<string>();
  for (const [alias, target] of aliases) {
    if (shadowed.has(alias)) continue; // reassigned in this file: not the module any more
    const names = namesOf(target);
    if (!names) continue;
    const seen = new Set<string>();
    source.split("\n").forEach((line, i) => {
      for (const m of line.matchAll(new RegExp(`(?<![\\w.])${alias}\\.(\\w+)`, "g"))) {
        const n = m[1]!;
        if (names.has(n) || seen.has(n) || n.startsWith("__")) continue;
        seen.add(n);
        out.push({ file: rel, line: i + 1, text: `uses ${alias}.${n}, but ${target} has no ${n}` });
      }
    });
  }
  return out;
}

/** After `rel` changed: its own imports, and every file importing from it. */
export function crossFileProblems(root: string, rel: string): CrossFileProblem[] {
  if (!rel.endsWith(".py")) return [];
  const own = importProblems(root, rel);
  const mod = rel.replace(/\.py$/, "").replace(/\/__init__$/, "").split("/").join(".");
  const short = mod.split(".").at(-1)!;
  const others = pyFiles(root).filter((f) => f !== rel).filter((f) => {
    try { return new RegExp(`^\\s*from\\s+[.\\w]*\\b${short}\\s+import\\b`, "m").test(readFileSync(path.join(root, f), "utf8")); } catch { return false; }
  }).flatMap((f) => importProblems(root, f).filter((p) => p.text.includes(` from ${rel},`)));
  return [...own, ...others].slice(0, 8);
}
