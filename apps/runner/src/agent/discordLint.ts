/**
 * Common Discord mistakes, found by reading the code (no token, no network).
 * OWNERSHIP: apps/runner
 *
 * Each finding says what goes wrong for the bot's users and the exact fix.
 * "bug": something that never works or breaks after a restart; check_code
 * fails on it. "warning": a risk the owner should know about (Kojy explains,
 * never fixes it on its own).
 *
 *  - message_content: the code reads what people write (! commands,
 *    message.content) but never asks for the intent, so the text is empty.
 *  - shared_custom_id: a view that stores its own data (self.suggestion_id)
 *    under a fixed custom_id: after a restart every message's buttons go to
 *    one registered view.
 *  - not_reregistered: a persistent view (timeout=None) never added again
 *    with bot.add_view, so its buttons die at every restart.
 *  - persistent_without_id: timeout=None on a view whose buttons have no
 *    custom_id (it can't survive a restart at all).
 *  - no_permission_check: a moderation command anyone can run.
 *  - role_reuse: a role given to every new member also grants access.
 *  - global_sync: commands synced to all of Discord on every start.
 */

import { requestedIntents, type CodeFile } from "./discord.js";

export interface DiscordFinding {
  rule: "message_content" | "shared_custom_id" | "not_reregistered" | "persistent_without_id" | "no_permission_check" | "role_reuse" | "global_sync";
  severity: "bug" | "warning";
  where: string;
  text: string;
  fix: string;
}

interface Line { file: string; n: number; code: string; indent: number }

/** The file's lines without comments, numbered from 1. */
function linesOf(f: CodeFile): Line[] {
  return f.text.split("\n").map((raw, i) => {
    const code = raw.replace(/(^|\s)#.*$/, "");
    return { file: f.path, n: i + 1, code, indent: code.length - code.trimStart().length };
  });
}

const blank = (l: Line) => l.code.trim() === "";

/** The index of the last line of the block that starts at `start` (a class or def line). */
function blockEnd(ls: Line[], start: number): number {
  const base = ls[start]!.indent;
  let end = start;
  for (let i = start + 1; i < ls.length; i++) {
    if (blank(ls[i]!)) continue;
    if (ls[i]!.indent <= base) break;
    end = i;
  }
  return end;
}

/** The decorator lines just above a def/class line (multi-line decorators included). */
function decoratorsOf(ls: Line[], defIdx: number): string {
  const out: string[] = [];
  const indent = ls[defIdx]!.indent;
  for (let i = defIdx - 1; i >= 0 && i >= defIdx - 15; i--) {
    const l = ls[i]!;
    if (blank(l)) break;
    if (l.indent === indent && !l.code.trim().startsWith("@") && !/^[)\]]/.test(l.code.trim())) break;
    if (l.indent < indent) break;
    out.unshift(l.code.trim());
  }
  return out.join(" ");
}

/** The name of the function a line is in (by indentation), or null at module level. */
function enclosingFunction(ls: Line[], idx: number): string | null {
  let indent = ls[idx]!.indent;
  for (let i = idx - 1; i >= 0; i--) {
    const l = ls[i]!;
    if (blank(l) || l.indent >= indent) continue;
    const m = /^\s*(?:async\s+)?def\s+(\w+)/.exec(l.code);
    if (m) return m[1]!;
    indent = l.indent;
  }
  return null;
}

const PREFIX_DECORATOR = /^\s*@(?:commands\.(?:command|group)|\w+\.(?:command|group))\s*\(/;
const NOT_PREFIX = /^\s*@(?:\w+\.)?tree\.command|^\s*@app_commands\.|^\s*@\w+\.command\s*\(\s*name=.*\bdescription=/;
const READS_TEXT = /\b(?:message|msg|m|after|before|ctx\.message|interaction\.message)\.(?:content|clean_content)\b/;

function messageContent(files: CodeFile[], all: Line[]): DiscordFinding[] {
  if (requestedIntents(files).has("message_content")) return [];
  const mentionOnly = /command_prefix\s*=\s*commands\.when_mentioned\s*[,)]/.test(files.map((f) => f.text).join("\n"));
  const groups = new Set(all.filter((l) => /^\s*\w+\s*=\s*app_commands\.Group\(/.test(l.code)).map((l) => /^\s*(\w+)/.exec(l.code)![1]!));
  const where = all.filter((l) => {
    if (READS_TEXT.test(l.code)) return true;
    if (mentionOnly || !PREFIX_DECORATOR.test(l.code) || NOT_PREFIX.test(l.code)) return false;
    const owner = /^\s*@(\w+)\./.exec(l.code)?.[1];
    return !(owner && groups.has(owner)); // a slash command group's subcommand
  }).map((l) => `${l.file}:${l.n}`);
  if (!where.length) return [];
  const shown = where.slice(0, 4).join(", ") + (where.length > 4 ? ` and ${where.length - 4} more` : "");
  return [{
    rule: "message_content", severity: "bug", where: where[0]!,
    text: `The code reads what people write (${shown}), but never turns on the message_content intent, so Discord sends every message with empty text: "!" commands never run and anything that reads message.content silently does nothing.`,
    fix: "Add `intents.message_content = True` before the bot is created, AND switch on \"Message Content Intent\" on the bot's page in the Discord Developer Portal (both, or the bot can't connect).",
  }];
}

interface ViewClass { name: string; file: string; start: number; end: number; lines: Line[] }

function viewClasses(files: CodeFile[]): ViewClass[] {
  const out: ViewClass[] = [];
  for (const f of files) {
    const ls = linesOf(f);
    ls.forEach((l, i) => {
      const m = /^\s*class\s+(\w+)\s*\(\s*(?:discord\.ui\.|ui\.)?View\s*\)\s*:/.exec(l.code);
      if (m) out.push({ name: m[1]!, file: f.path, start: i, end: blockEnd(ls, i), lines: ls });
    });
  }
  return out;
}

/** The view classes added again with bot.add_view, directly or through a variable set just before. */
function registeredViews(files: CodeFile[]): Set<string> {
  const out = new Set<string>();
  for (const f of files) {
    const ls = linesOf(f);
    ls.forEach((l, i) => {
      for (const m of l.code.matchAll(/add_view\(\s*(\w+)\s*(\()?/g)) {
        if (m[2]) { out.add(m[1]!); continue; }
        for (let j = i - 1; j >= 0 && j >= i - 40; j--) {
          const a = new RegExp(`^\\s*${m[1]}\\s*=\\s*(\\w+)\\s*\\(`).exec(ls[j]!.code);
          if (a) { out.add(a[1]!); break; }
        }
      }
    });
  }
  return out;
}

function views(files: CodeFile[]): DiscordFinding[] {
  const out: DiscordFinding[] = [];
  const registered = registeredViews(files);
  for (const v of viewClasses(files)) {
    const body = v.lines.slice(v.start, v.end + 1);
    const text = body.map((l) => l.code).join("\n");
    if (!/timeout\s*=\s*None/.test(text)) continue;
    const where = `${v.file}:${v.start + 1}`;
    const literal = [...text.matchAll(/custom_id\s*=\s*["']([^"'{}]+)["']/g)].map((m) => m[1]!);
    const anyId = /custom_id\s*=/.test(text);
    const items = body.filter((l) => /^\s*@(?:discord\.)?ui\.(?:button|select)\s*\(/.test(l.code));
    const itemsWithoutId = items.filter((l) => {
      // The decorator's arguments, which can span lines.
      const i = v.lines.indexOf(l);
      let args = "";
      for (let j = i; j < Math.min(v.lines.length, i + 8); j++) { args += v.lines[j]!.code; if (/^\s*(?:async\s+)?def\b/.test(v.lines[j + 1]?.code ?? "")) break; }
      return !/custom_id\s*=/.test(args);
    });
    if (items.length && itemsWithoutId.length === items.length && !anyId) {
      out.push({
        rule: "persistent_without_id", severity: "bug", where,
        text: `${v.name} has timeout=None, but its buttons have no custom_id, so they can't work after a restart: Discord answers "This interaction failed".`,
        fix: `Give every button and menu in ${v.name} a custom_id, and register the view at start-up with bot.add_view(${v.name}(...)) in setup_hook or the cog's cog_load.`,
      });
      continue;
    }
    const init = body.find((l) => /^\s*def\s+__init__\s*\(/.test(l.code));
    const params = init ? (/def\s+__init__\s*\(\s*self\s*,?([^)]*)\)/.exec(init.code)?.[1] ?? "").split(",").map((p) => p.trim().split(/[:=\s]/)[0]!).filter(Boolean) : [];
    const stored = params.filter((p) => new RegExp(`self\\.\\w+\\s*=\\s*${p}\\b`).test(text));
    if (literal.length && stored.length) {
      out.push({
        rule: "shared_custom_id", severity: "bug", where,
        text: `Every message with ${v.name}'s buttons shares the custom_id "${literal[0]}", but each view keeps its own ${stored.join(", ")}. After a restart Discord sends every click to one registered view, so the buttons on every message act on the same ${stored[0]}.`,
        fix: `Put the ${stored[0]} in the custom_id (set item.custom_id = f"${literal[0]}:{${stored[0]}}" in __init__, or use a DynamicItem), or don't keep it on the view: look it up from interaction.message.id.`,
      });
    }
    if (anyId && !registered.has(v.name)) {
      out.push({
        rule: "not_reregistered", severity: "bug", where,
        text: `${v.name} keeps its buttons after the message is sent (timeout=None), but is never added again at start-up, so after every restart its buttons answer "This interaction failed".`,
        fix: `In setup_hook or the cog's cog_load, call bot.add_view(${v.name}(...)) for the messages that have these buttons (once, with no arguments, if the view keeps no data of its own).`,
      });
    }
  }
  return out;
}

const COMMAND_DECORATOR = /@(?:app_commands\.command|(?:\w+\.)?tree\.command|commands\.(?:command|hybrid_command|group|hybrid_group)|\w+\.(?:command|group|hybrid_command|subcommand))\s*\(/;
const MOD_NAMES = /^(?:warn|warns|warnings|infractions|kick|ban|unban|softban|tempban|mute|unmute|timeout|untimeout|purge|clear|clearwarns|clearwarnings|delwarn|removewarn|slowmode|lock|unlock|lockdown|nuke|modlog|case|cases|modnote|notes)$/;
const MOD_CALLS = /\.(?:kick|ban|unban|timeout|purge|delete_messages)\s*\(/;
const CHECK_DECORATOR = /has_permissions|has_guild_permissions|default_permissions|has_role|has_any_role|is_owner|checks\.\w+|commands\.check\(|app_commands\.check\(|_only\(|is_mod|is_admin|is_staff/;
const CHECK_IN_BODY = /guild_permissions\.|permissions_for\(|is_owner\(|\.administrator\b|has_role|\bin\s+\w*\.?roles\b|\bis_mod|\bis_admin|\bis_staff|\bcheck_perm/;
const CLASS_CHECK = /def\s+(?:cog_check|interaction_check|cog_app_command_check|cog_before_invoke)\s*\(|default_permissions\s*=/;

function permissions(files: CodeFile[]): DiscordFinding[] {
  const out: DiscordFinding[] = [];
  for (const f of files) {
    const ls = linesOf(f);
    // Classes (cogs, groups) with a check that covers all their commands.
    const covered: Array<[number, number]> = [];
    ls.forEach((l, i) => {
      if (!/^\s*class\s+\w+/.test(l.code)) return;
      const end = blockEnd(ls, i);
      const body = ls.slice(i, end + 1).map((x) => x.code).join("\n");
      if (CLASS_CHECK.test(body) || CHECK_DECORATOR.test(decoratorsOf(ls, i))) covered.push([i, end]);
    });
    ls.forEach((l, i) => {
      const def = /^\s*(?:async\s+)?def\s+(\w+)\s*\(/.exec(l.code);
      if (!def) return;
      const decorators = decoratorsOf(ls, i);
      if (!COMMAND_DECORATOR.test(decorators)) return;
      const name = /\bname\s*=\s*["']([\w-]+)["']/.exec(decorators)?.[1] ?? def[1]!;
      const body = ls.slice(i, blockEnd(ls, i) + 1).map((x) => x.code).join("\n");
      if (!MOD_NAMES.test(name) && !MOD_CALLS.test(body)) return;
      if (CHECK_DECORATOR.test(decorators) || CHECK_IN_BODY.test(body) || covered.some(([a, b]) => i > a && i <= b)) return;
      const slash = /app_commands|tree\.command|hybrid/.test(decorators);
      const shown = slash ? `/${name}` : `!${name}`;
      out.push({
        rule: "no_permission_check", severity: "warning", where: `${f.path}:${i + 1}`,
        text: `${shown} is a moderation command with no permission check: anyone in the server can run it${/warn|infraction|case|note/.test(name) ? " (and see anyone's records)" : ""}.`,
        fix: slash
          ? "Add @app_commands.checks.has_permissions(moderate_members=True) above it (and @app_commands.default_permissions(moderate_members=True) to hide it from members)."
          : "Add @commands.has_permissions(moderate_members=True) above it (or a check for the server's staff role).",
      });
    });
  }
  return out;
}

const WELCOME_ROLE = /\b(auto_?role|join_role|welcome_role|default_role_id|member_role|newcomer_role)\b/;
const GRANTS_ACCESS = /PermissionOverwrite\(|\boverwrites\s*\[|set_permissions\(/;

function roleReuse(all: Line[]): DiscordFinding[] {
  const out: DiscordFinding[] = [];
  const seen = new Set<string>();
  all.forEach((l, i) => {
    const key = WELCOME_ROLE.exec(l.code)?.[1];
    if (!key || /\.default_role\b/.test(l.code)) return;
    // The closest line that grants access, after the key first (where the role is used).
    const order = [0, 1, -1, 2, -2, 3, -3, 4, -4, 5, -5, 6, -6].map((d) => i + d).filter((j) => j >= 0 && j < all.length);
    for (const j of order) {
      const near = all[j]!;
      if (near.file !== l.file || !GRANTS_ACCESS.test(near.code) || /default_role\s*:/.test(near.code)) continue;
      if (seen.has(`${l.file}|${key}`)) return;
      seen.add(`${l.file}|${key}`);
      out.push({
        rule: "role_reuse", severity: "warning", where: `${l.file}:${l.n}`,
        text: `The ${key} setting (a role for new members) is also used to grant access (${near.file}:${near.n}). If it's given to everyone who joins, everyone can see what only staff should.`,
        fix: `Use a separate setting for the staff role (for example staff_role), and keep ${key} only for welcoming new members.`,
      });
      return;
    }
  });
  return out;
}

function globalSync(all: Line[]): DiscordFinding[] {
  const out: DiscordFinding[] = [];
  const byFile = new Map<string, Line[]>();
  for (const l of all) byFile.set(l.file, [...(byFile.get(l.file) ?? []), l]);
  for (const ls of byFile.values()) {
    ls.forEach((l, i) => {
      if (!/\btree\.sync\(\s*\)/.test(l.code)) return;
      const fn = enclosingFunction(ls, i);
      if (fn !== "setup_hook" && fn !== "on_ready") return;
      out.push({
        rule: "global_sync", severity: "warning", where: `${l.file}:${l.n}`,
        text: `Commands are synced to all of Discord on every ${fn === "on_ready" ? "connect (on_ready runs again after every reconnect)" : "start"}: Discord limits how often that can happen, and new or changed commands can take a while to appear everywhere.`,
        fix: "While building, sync to your test server only (tree.copy_global_to(guild=g); await tree.sync(guild=g) with g = discord.Object(id=GUILD_ID)), and sync globally only when the commands change.",
      });
    });
  }
  return out;
}

/** Every finding, bugs first. */
export function discordCodeChecks(files: CodeFile[]): DiscordFinding[] {
  const py = files.filter((f) => f.path.endsWith(".py"));
  if (!py.some((f) => /^\s*(?:import|from)\s+discord\b/m.test(f.text))) return [];
  const all = py.flatMap(linesOf);
  const found = [...messageContent(py, all), ...views(py), ...permissions(py), ...roleReuse(all), ...globalSync(all)];
  return found.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === "bug" ? -1 : 1));
}

/** One finding as a line of check_code's output. */
export const describeFinding = (f: DiscordFinding) => `- ${f.where}: ${f.text}\n  Fix: ${f.fix}`;
