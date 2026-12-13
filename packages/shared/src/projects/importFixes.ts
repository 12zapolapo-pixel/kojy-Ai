/**
 * Step 27: import from anywhere. Bots brought from Replit (or with a token
 * written in the code) are made to run on KojyAI without manual edits.
 * Pure functions work on { path: text } maps; applyImportFixes writes them.
 * OWNERSHIP: packages/shared/src/projects
 */
import { existsSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { isPersistentData, listFiles, MAX_EDIT_BYTES, projectDir, writeProjectFile } from "./files.js";
import { START_COMMAND_PREFIX } from "./shell.js";

export type FileMap = Record<string, string>;
export interface ImportFixes {
  /** New text per file; null deletes it. */
  changes: Record<string, string | null>;
  /** From .replit's run line, when it starts a Python file that exists. */
  entrypoint: string | null;
  notes: string[];
}

/** The replacement for Replit's database: a dict saved to data/replit_db.json. */
export const REPLIT_DB_SHIM = `"""Stands in for Replit's database (from replit import db) on KojyAI.
A dict that saves itself to data/replit_db.json after every change."""
import json
import os

_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data", "replit_db.json")


class _DB(dict):
    def __init__(self):
        super().__init__()
        try:
            with open(_FILE, encoding="utf-8") as f:
                super().update(json.load(f))
        except (OSError, ValueError):
            pass

    def _save(self):
        os.makedirs(os.path.dirname(_FILE), exist_ok=True)
        tmp = _FILE + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(self, f)
        os.replace(tmp, _FILE)

    def __setitem__(self, key, value):
        super().__setitem__(key, value)
        self._save()

    def __delitem__(self, key):
        super().__delitem__(key)
        self._save()

    def set(self, key, value):
        self[key] = value

    def prefix(self, start):
        return tuple(k for k in self if k.startswith(start))

    def update(self, *args, **kwargs):
        super().update(*args, **kwargs)
        self._save()

    def pop(self, key, *default):
        value = super().pop(key, *default)
        self._save()
        return value

    def clear(self):
        super().clear()
        self._save()


db = _DB()
`;

const KEEP_ALIVE_IMPORT = /^[ \t]*(?:from\s+(?:\.?\w+\.)*(keep_alive|webserver|server|alive)\s+import\s+(\w+)|import\s+(keep_alive))[ \t]*(?:#.*)?$/gm;

/** Replit leftovers: the keep_alive web server, Replit's database, the run line and replit in requirements. */
export function replitFixes(files: FileMap): ImportFixes {
  const changes: Record<string, string | null> = {};
  const notes: string[] = [];
  const py = Object.keys(files).filter((p) => p.endsWith(".py"));
  const text = (p: string) => (p in changes ? changes[p] ?? "" : files[p] ?? "");
  const fromReplit = ".replit" in files || "replit.nix" in files;

  // 1. keep_alive(): a Flask server so Replit's pinger keeps the repl awake. KojyAI keeps bots running anyway.
  const aliveFiles = new Set<string>();
  for (const p of py) {
    let t = text(p);
    const calls: string[] = [];
    t = t.replace(KEEP_ALIVE_IMPORT, (line, mod: string | undefined, fn: string | undefined, plain: string | undefined) => {
      const modName = mod ?? plain!;
      const file = Object.keys(files).find((f) => f === `${modName}.py` || f.endsWith(`/${modName}.py`));
      if (!file || !/flask|http\.server|aiohttp|Thread/i.test(files[file] ?? "")) return line;
      aliveFiles.add(file);
      calls.push(plain ? `${plain}\\.\\w+` : fn!);
      return "";
    });
    for (const c of calls) t = t.replace(new RegExp(`^[ \\t]*${c}\\s*\\(\\s*\\)[ \\t]*(?:#.*)?\\n?`, "gm"), "");
    if (calls.length) changes[p] = t.replace(/\n{3,}/g, "\n\n");
  }
  for (const f of aliveFiles) changes[f] = null;
  if (aliveFiles.size) notes.push(`Removed the keep_alive web server (${[...aliveFiles].join(", ")}): KojyAI keeps the bot running by itself.`);

  // 2. Replit's database → a small local one with the same db["key"] use.
  let usesDb = false;
  for (const p of py) {
    const t = text(p);
    const n = t.replace(/^([ \t]*)from\s+replit(?:\.database)?\s+import\s+db\b/gm, "$1from replit_db import db");
    if (n !== t) { changes[p] = n; usesDb = true; }
  }
  if (usesDb && !("replit_db.py" in files)) {
    changes["replit_db.py"] = REPLIT_DB_SHIM;
    notes.push("Replaced Replit's database with replit_db.py: the same db[\"key\"] use, saved in data/replit_db.json.");
  }

  // 3. requirements: drop replit (and flask when nothing imports it any more).
  const stillFlask = py.some((p) => changes[p] !== null && /^\s*(?:from|import)\s+flask\b/m.test(text(p)));
  const reqs = files["requirements.txt"];
  if (reqs !== undefined) {
    const kept = reqs.split("\n").filter((l) => {
      const name = l.trim().split(/[<>=!~\s[;]/)[0]!.toLowerCase();
      return !(name === "replit" || (name === "flask" && aliveFiles.size && !stillFlask));
    });
    if (kept.length !== reqs.split("\n").length) { changes["requirements.txt"] = kept.join("\n"); notes.push("Took Replit-only packages out of requirements.txt."); }
  } else if (files["pyproject.toml"] && /\[tool\.poetry\.dependencies\]/.test(files["pyproject.toml"])) {
    // Replit's Poetry list → requirements.txt, which KojyAI installs from.
    const block = /\[tool\.poetry\.dependencies\]([\s\S]*?)(?:\n\[|$)/.exec(files["pyproject.toml"])![1]!;
    const deps = [...block.matchAll(/^\s*"?([A-Za-z0-9_.-]+)"?\s*=\s*(?:"([^"]*)"|\{[^}]*version\s*=\s*"([^"]*)")/gm)]
      .map((m) => ({ name: m[1]!, ver: (m[2] ?? m[3] ?? "*").trim() }))
      .filter((d) => !/^(python|replit)$/i.test(d.name) && !(d.name.toLowerCase() === "flask" && aliveFiles.size && !stillFlask));
    if (deps.length) {
      changes["requirements.txt"] = `${deps.map((d) => d.ver === "*" ? d.name : `${d.name}${d.ver.replace(/^\^(\d+)(?:\.(\d+))?.*$/, (_m, a: string, b?: string) => b !== undefined ? `>=${a}.${b},<${Number(a) + 1}` : `>=${a},<${Number(a) + 1}`).replace(/^(\d)/, "==$1")}`).join("\n")}\n`;
      notes.push("Made requirements.txt from pyproject.toml (Replit's package list).");
    }
  }

  // 4. How Replit started it.
  let entrypoint: string | null = null;
  const replit = files[".replit"];
  if (replit) {
    const run = /^\s*run\s*=\s*(?:"([^"]+)"|\[([^\]]+)\])/m.exec(replit);
    const cmd = run ? (run[1] ?? run[2]!.split(",").map((x) => x.trim().replace(/^"|"$/g, "")).join(" ")) : null;
    const main = cmd ? /^python3?\s+(?:-u\s+)?([\w./-]+\.py)\s*$/.exec(cmd.trim())?.[1] : /^\s*entrypoint\s*=\s*"([\w./-]+\.py)"/m.exec(replit)?.[1];
    if (main && main in files) entrypoint = `${START_COMMAND_PREFIX} python ${main}`;
  }
  if (fromReplit && (notes.length || entrypoint)) notes.unshift("This bot came from Replit.");
  return { changes, entrypoint, notes };
}

// ── tokens written in the code ───────────────────────────────────────────────

export const TOKEN_PATTERNS: { label: string; name: string; re: RegExp }[] = [
  { label: "a Discord bot token", name: "DISCORD_TOKEN", re: /(["'])([MN][A-Za-z\d_-]{23,25}\.[A-Za-z\d_-]{6}\.[A-Za-z\d_-]{27,})\1/ },
  { label: "an API key (sk-/gsk_…)", name: "API_KEY", re: /(["'])((?:sk-|gsk_|sk_live_)[A-Za-z0-9_-]{20,})\1/ },
  { label: "a GitHub token", name: "GITHUB_TOKEN", re: /(["'])((?:ghp|gho|ghs|github_pat)_[A-Za-z0-9_]{20,})\1/ },
  { label: "a Telegram bot token", name: "TELEGRAM_TOKEN", re: /(["'])(\d{8,10}:[A-Za-z0-9_-]{35})\1/ },
  { label: "an AWS access key", name: "AWS_ACCESS_KEY_ID", re: /(["'])(AKIA[0-9A-Z]{16})\1/ },
  { label: "a Google API key", name: "GOOGLE_API_KEY", re: /(["'])(AIza[0-9A-Za-z_-]{35})\1/ },
  { label: "a Slack token", name: "SLACK_TOKEN", re: /(["'])(xox[abprs]-[A-Za-z0-9-]{20,})\1/ },
  { label: "a long secret-looking hex string (a Highrise token?)", name: "HIGHRISE_TOKEN", re: /(?:token|key|secret|password)\w*\s*=\s*(["'])([a-f0-9]{48,})\1/i },
];

export interface CodeToken { file: string; line: number; label: string; name: string; preview: string }

/** Where a variable holding it is named like a secret (BOT_TOKEN = "…"), that name; else the usual one. */
function secretName(line: string, fallback: string): string {
  const v = /^\s*(?:self\.)?([A-Za-z_][A-Za-z0-9_]*)\s*[:=]/.exec(line)?.[1];
  return v && /token|key|secret|password/i.test(v) ? v.toUpperCase() : fallback;
}

export function findTokens(rel: string, text: string): CodeToken[] {
  const out: CodeToken[] = [];
  text.split("\n").forEach((line, i) => {
    for (const t of TOKEN_PATTERNS) {
      const m = t.re.exec(line);
      if (m) { out.push({ file: rel, line: i + 1, label: t.label, name: secretName(line, t.name), preview: `${m[2]!.slice(0, 4)}…${m[2]!.slice(-3)}` }); break; }
    }
  });
  return out;
}

/**
 * Step 41: tokens in `after` that weren't in `before` (compared by the token
 * itself, so moving a line around isn't "new"). For refusing a write that adds one.
 */
export function addedTokens(rel: string, before: string, after: string): CodeToken[] {
  if (!/\.(py|js|mjs|cjs|ts|json|ya?ml|toml|ini|cfg|txt)$/i.test(rel) || /(^|\/)\.env/.test(rel)) return [];
  const values = (text: string) => new Set(text.split("\n").flatMap((line) => TOKEN_PATTERNS.map((t) => t.re.exec(line)?.[2]).filter((x): x is string => !!x)));
  const had = values(before);
  const fresh = findTokens(rel, after);
  return fresh.filter((t) => {
    const line = after.split("\n")[t.line - 1] ?? "";
    const v = TOKEN_PATTERNS.map((p) => p.re.exec(line)?.[2]).find(Boolean);
    return !!v && !had.has(v);
  });
}

/** What Kojy is told when it tries to write a token into the code. */
export function tokenRefusal(found: CodeToken[]): string {
  const t = found[0]!;
  return `Not written: ${t.file}:${t.line} would put ${t.label} straight into the code, where anyone who sees the code (a GitHub push, a shared zip, a teammate) gets it. Read it from a secret instead: os.environ["${t.name}"], and ask the owner for it with request_secrets. Then write the file again without the token.`;
}

/** Replaces the token on that line with os.environ["NAME"] (adding import os). Returns the new text and the token. */
export function moveTokenOut(text: string, line: number, name: string): { text: string; value: string } | null {
  const lines = text.split("\n");
  const at = lines[line - 1];
  if (at === undefined) return null;
  for (const t of TOKEN_PATTERNS) {
    const m = t.re.exec(at);
    if (!m) continue;
    lines[line - 1] = at.replace(`${m[1]}${m[2]}${m[1]}`, `os.environ["${name}"]`);
    let out = lines.join("\n");
    if (!/^\s*import\s+os\b|^\s*import\s+[\w, ]*\bos\b/m.test(out)) {
      // After a module docstring / __future__ imports, before everything else.
      const first = out.search(/^(?!\s*(?:#|$|from\s+__future__|"""|''')).*$/m);
      const doc = /^\s*("""|''')[\s\S]*?\1\s*\n/.exec(out);
      const pos = doc && doc.index === 0 ? doc[0].length : Math.max(0, first);
      out = `${out.slice(0, pos)}import os\n${out.slice(pos)}`;
    }
    return { text: out, value: m[2]! };
  }
  return null;
}

/** The bot's code files as a map (no data, venvs or big files). */
export function codeFileMap(uuid: string): FileMap {
  const root = projectDir(uuid);
  const out: FileMap = {};
  for (const f of listFiles(uuid)) {
    if (f.isDir || f.size > MAX_EDIT_BYTES || isPersistentData(f.path) || /(^|\/)(venv|\.venv|node_modules|\.git)\//.test(f.path)) continue;
    if (!/\.(py|txt|toml|cfg|ini|json|ya?ml|nix)$|^\.replit$/.test(f.path)) continue;
    try { out[f.path] = readFileSync(path.join(root, f.path), "utf8"); } catch { /* unreadable */ }
  }
  return out;
}

/** Applies the Replit fixes to a just-imported bot. */
export function applyImportFixes(uuid: string): { entrypoint: string | null; notes: string[] } {
  const fixes = replitFixes(codeFileMap(uuid));
  const root = projectDir(uuid);
  for (const [rel, text] of Object.entries(fixes.changes)) {
    if (text === null) { const f = path.join(root, rel); if (existsSync(f)) rmSync(f); }
    else writeProjectFile(uuid, rel, text);
  }
  return { entrypoint: fixes.entrypoint, notes: fixes.notes };
}

// ── Watch this branch (the runner pulls; the API turns it on and off) ────────

export const GIT_WATCH_KEY = "git_watch";
export interface GitWatch {
  /** The branch to follow; null = GitHub's default branch. */
  branch: string | null;
  since: number;
  checkedAt?: number;
  /** A commit turned down (it made the report card worse): not pulled again. */
  skip?: string | null;
  /** What happened last, for the Git tab. */
  last?: string;
}
