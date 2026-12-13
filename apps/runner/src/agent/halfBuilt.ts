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
/** Command names in the bot's written help: string literals naming two or more commands, in files that mention help. */
function helpListing(files: CodeFile[], commands: string[], prefix: string | null): Set<string> {
  const marks = [...new Set([prefix ?? "", "!", ...commands.map((c) => /^[^\w\s]+/.exec(c)?.[0] ?? "")].filter(Boolean))];
  const token = new RegExp(`(?:^|[\\s"'\`(•,:*-])(?:${marks.map(escape).join("|")})([a-z][\\w-]{1,30})\\b`, "gi");
  const named = new Set<string>();
  for (const f of files) {
    if (!/help/i.test(f.text)) continue;
    for (const lit of f.text.matchAll(/("""|''')([\s\S]*?)\1|"((?:[^"\\\n]|\\.)*)"|'((?:[^'\\\n]|\\.)*)'/g)) {
      const text = (lit[2] ?? lit[3] ?? lit[4] ?? "").replace(/\\[nt]/g, " ");
      const found = [...text.matchAll(token)].map((m) => m[1]!.toLowerCase());
      if (found.length >= 2) for (const n of found) named.add(n);
    }
  }
  return named;
}

const bare = (c: string) => c.replace(/^[^\w]+/, "").split(/\s+/)[0]!.toLowerCase();

/**
 * Commands the bot's help text names but the code doesn't have. Only string
 * literals that list two or more commands, in files that mention help, count.
 */
export function helpOnlyCommands(files: CodeFile[], commands: string[], prefix: string | null): string[] {
  if (!commands.length) return [];
  const have = new Set(commands.map(bare));
  return [...helpListing(files, commands, prefix)].filter((n) => !have.has(n) && n !== "help");
}

/**
 * Step 26: commands the bot has that its written help leaves out. Quiet when
 * there's no written help (a library's own help lists everything) or the help
 * names fewer than half the commands (then it's probably a short teaser).
 */
export function missingFromHelp(files: CodeFile[], commands: string[], prefix: string | null): string[] {
  const names = [...new Set(commands.map(bare))].filter((n) => n !== "help");
  if (names.length < 3) return [];
  const named = helpListing(files, commands, prefix);
  const covered = names.filter((n) => named.has(n)).length;
  if (covered < Math.max(2, names.length / 2)) return [];
  return names.filter((n) => !named.has(n));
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

