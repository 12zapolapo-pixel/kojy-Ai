/**
 * Step 38: the commands a starter answers, for the New bot gallery. Read from
 * the starter's code with patterns (the starters are ours and follow them),
 * so the gallery shows "!daily, !give, !top" without running anything.
 * OWNERSHIP: packages/shared/projects
 */

import type { BotTemplate } from "./templates.js";

export function starterCommands(t: Pick<BotTemplate, "platform" | "files">, max = 12): string[] {
  const code = Object.entries(t.files).filter(([f]) => /\.(py|js)$/.test(f)).map(([, c]) => c).join("\n");
  const out: string[] = [];
  const add = (c: string): void => { if (!out.includes(c)) out.push(c); };
  if (t.platform === "highrise") {
    for (const m of code.matchAll(/["'](![a-z][\w-]{0,20})\b/g)) add(m[1]!);
  } else if (t.platform === "telegram") {
    for (const m of code.matchAll(/CommandHandler\(\s*(\[[^\]]*\]|["']\w+["'])/g)) {
      for (const n of m[1]!.matchAll(/["'](\w+)["']/g)) add(`/${n[1]}`);
    }
  } else {
    // discord.py: @…command(name="x") or the function's name; discord.js: .setName('x').
    for (const m of code.matchAll(/@[\w.]*(?:command|hybrid_command)\(((?:[^()]|\([^()]*\))*)\)\s*(?:@[^\n]*\n\s*)*async def (\w+)/g)) {
      add(`/${/name\s*=\s*["']([\w-]+)["']/.exec(m[1]!)?.[1] ?? m[2]}`);
    }
    for (const m of code.matchAll(/SlashCommandBuilder\(\)\s*\.setName\(\s*["']([\w-]+)["']/g)) add(`/${m[1]}`);
  }
  return out.slice(0, max);
}

/** Step 40: which chat app some bot code is for, from what it imports. */
export function platformOfCode(code: string): BotTemplate["platform"] | null {
  if (/\bhighrise\b/.test(code)) return "highrise";
  if (/telegram\.ext|python-telegram-bot|\btelebot\b/.test(code)) return "telegram";
  if (/\bdiscord\b/.test(code)) return "discord";
  return null;
}

/** Step 40: the commands any bot answers (for its public page), read from its code. */
export function botCommands(files: Record<string, string>, max = 30): { platform: BotTemplate["platform"] | null; commands: string[] } {
  const code = Object.entries(files).filter(([f]) => /\.(py|js)$/.test(f)).map(([, c]) => c).join("\n");
  const platform = platformOfCode(code);
  if (!platform) return { platform, commands: [] };
  return { platform, commands: starterCommands({ platform, files }, max) };
}

/** Step 40: a bot's public address part, e.g. "Crii Bot!" → "crii-bot". */
export function publicSlugOf(name: string): string {
  return name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 50) || "bot";
}

export const PUBLIC_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,48}[a-z0-9]$/;
