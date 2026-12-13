/**
 * Step 24: no half-built features. Two checks for the report card's
 * "Unfinished" section, both quiet unless they're sure.
 * OWNERSHIP: apps/runner/src/agent
 */
import type { CodeFile } from "./discord.js";

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

/**
 * Commands the bot's help text names but the code doesn't have. Only string
 * literals that list two or more commands, in files that mention help, count.
 */
export function helpOnlyCommands(files: CodeFile[], commands: string[], prefix: string | null): string[] {
  if (!commands.length) return [];
  const have = new Set(commands.map((c) => c.replace(/^[^\w]+/, "").split(/\s+/)[0]!.toLowerCase()));
  const marks = [...new Set([prefix ?? "", "!", ...commands.map((c) => /^[^\w\s]+/.exec(c)?.[0] ?? "")].filter(Boolean))];
  const token = new RegExp(`(?:^|[\\s"'\`(•,:-])(?:${marks.map(escape).join("|")})([a-z][\\w-]{1,30})\\b`, "gi");
  const missing = new Set<string>();
  for (const f of files) {
    if (!/help/i.test(f.text)) continue;
    for (const lit of f.text.matchAll(/("""|''')([\s\S]*?)\1|"((?:[^"\\\n]|\\.)*)"|'((?:[^'\\\n]|\\.)*)'/g)) {
      const text = lit[2] ?? lit[3] ?? lit[4] ?? "";
      const found = [...text.matchAll(token)].map((m) => m[1]!.toLowerCase());
      if (found.length < 2) continue;
      for (const n of found) if (!have.has(n) && n !== "help") missing.add(n);
    }
  }
  return [...missing];
}

/** UPPER_CASE settings in config.py / settings.py / constants.py that nothing reads. */
export function unreadSettings(files: CodeFile[]): string[] {
  const out: string[] = [];
  for (const f of files.filter((x) => /(^|\/)(config|settings|constants)\.py$/.test(x.path))) {
    const others = files.filter((x) => x !== f).map((x) => x.text).join("\n");
    for (const m of f.text.matchAll(/^([A-Z][A-Z0-9_]{2,})\s*(?::[^=\n]+)?=/gm)) {
      const n = m[1]!;
      const usedHere = (f.text.match(new RegExp(`\\b${n}\\b`, "g")) ?? []).length > 1;
      if (!usedHere && !new RegExp(`\\b${n}\\b`).test(others)) out.push(n);
    }
  }
  return out;
}
