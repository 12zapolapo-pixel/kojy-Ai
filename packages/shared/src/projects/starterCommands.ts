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
