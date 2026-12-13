/**
 * Step 26: an About page per bot, saved as its README.md and refreshed with
 * every report card (after each build). Made from the code itself, without
 * the AI: what it does, how it runs, its commands, the secrets it needs and
 * the data it keeps. An owner's own README (without the KojyAI line) is never
 * overwritten.
 * OWNERSHIP: apps/runner/src/agent
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { commandLine, isStartCommand, type BotCommands, type BotReport } from "@kojyai/shared/projects";
import type { CodeFile } from "./discord.js";

export const ABOUT_MARK = "<!-- Made by KojyAI from the bot's code, and kept up to date after each change. Delete this line to keep your own README instead. -->";

export interface AboutInput {
  name: string;
  entrypoint: string | null;
  platform: BotReport["platform"];
  /** What the owner first asked for, when the code doesn't say what it does. */
  firstRequest: string | null;
  files: CodeFile[];
  commands: BotCommands | null;
  /** find_env_vars' output ("NAME: set", "NAME: MISSING", "NAME: optional…"). */
  envOutput: string;
  /** Files under data/, relative to the bot's folder. */
  dataFiles: string[];
  /** The project map's lines ("bot.py — class Bot…"). */
  map: string;
}

const PLATFORM = { discord: "Discord bot", highrise: "Highrise bot", telegram: "Telegram bot", other: "Python program" } as const;
const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();

/** The main file's module docstring, if it has one. */
function docstring(files: CodeFile[], entrypoint: string | null): string | null {
  const main = entrypoint && !isStartCommand(entrypoint) ? `${entrypoint.split(":")[0]!.replace(/\./g, "/")}.py`
    : /python3?\s+([\w/.-]+\.py)/.exec(entrypoint ?? "")?.[1] ?? "main.py";
  const f = files.find((x) => x.path === main) ?? files.find((x) => /(^|\/)(main|bot)\.py$/.test(x.path));
  const m = f && /^\s*(?:#[^\n]*\n\s*)*(?:"""([\s\S]*?)"""|'''([\s\S]*?)''')/.exec(f.text);
  const text = (m?.[1] ?? m?.[2] ?? "").trim();
  return text.length > 10 ? text.split(/\n\s*\n/)[0]!.replace(/\s+/g, " ") : null;
}

export function aboutMarkdown(a: AboutInput): string {
  const what = docstring(a.files, a.entrypoint) ?? (a.firstRequest ? `Built with Kojy from this request: “${a.firstRequest.replace(/\s+/g, " ").slice(0, 300)}”` : "A bot built with Kojy.");
  const out = [ABOUT_MARK, `# ${a.name}`, "", what, "", "## How it runs", `${PLATFORM[a.platform]}, started with \`${a.entrypoint?.replace(/^run:\s*/, "") || "(not set yet)"}\` on KojyAI.`];
  const cmds = a.commands?.commands ?? [];
  if (cmds.length) {
    const shown = (c: (typeof cmds)[number]) => cell(commandLine(c).split(" — ")[0]!);
    if (cmds.some((c) => c.description)) {
      out.push("", "## Commands", "| Command | What it does |", "| --- | --- |");
      for (const c of cmds.slice(0, 60)) out.push(`| \`${shown(c)}\` | ${cell(c.description ?? "")} |`);
    } else out.push("", "## Commands", ...cmds.slice(0, 60).map((c) => `- \`${shown(c)}\``));
  }
  const env = [...a.envOutput.matchAll(/^([A-Z][A-Z0-9_]*): (set|MISSING|optional[^\n]*)/gm)];
  if (env.length) {
    out.push("", "## Settings and secrets", "Kept in KojyAI's Secrets tab, never in the code.");
    for (const m of env) out.push(`- \`${m[1]}\`${m[2] === "MISSING" ? " — not set yet" : m[2]!.startsWith("optional") ? " — optional" : ""}`);
  }
  const tables = [...new Set(a.files.flatMap((f) => [...f.text.matchAll(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?[`"[]?(\w+)/gi)].map((m) => m[1]!)))];
  if (a.dataFiles.length || tables.length) {
    out.push("", "## Data it keeps");
    for (const f of a.dataFiles.slice(0, 20)) out.push(`- \`${f}\``);
    if (tables.length) out.push(`- database tables: ${tables.map((t) => `\`${t}\``).join(", ")}`);
  }
  if (a.map.trim()) out.push("", "## Files", ...a.map.trim().split("\n").slice(0, 40).map((l) => `- ${l.replace(/^\s*[-*]\s+/, "")}`));
  return `${out.join("\n")}\n`;
}

/** Writes README.md unless the owner has their own. Returns whether it was written. */
export function writeAbout(dir: string, markdown: string): boolean {
  const file = path.join(dir, "README.md");
  if (existsSync(file)) {
    const now = readFileSync(file, "utf8");
    if (!now.startsWith(ABOUT_MARK)) return false;
    if (now === markdown) return false;
  }
  writeFileSync(file, markdown);
  return true;
}
