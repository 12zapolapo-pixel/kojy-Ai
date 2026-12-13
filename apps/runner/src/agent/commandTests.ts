/**
 * Step 14: one simple test per command, made automatically from the command
 * list (commands.ts). Discord commands run in the fake Discord with sample
 * options that match their types; Highrise commands are said in the fake
 * room. A command passes when it answers without an error. Everything runs in
 * a copy of the bot: the real bot, room, server and data are untouched.
 * OWNERSHIP: apps/runner/src/agent
 */

import {
  countVerdicts, isStartCommand,
  type BotCommand, type BotCommands, type CommandTestReport, type CommandTestResult, type CommandVerdict,
} from "@kojyai/shared/projects";
import type { RoomEvent, RoomTestResult } from "./mockRoom.js";
import { listCommands } from "./commands.js";
import { pythonTarget, runDiscordSteps, runRoom, type DiscordEvent, type DiscordStep, type ToolContext } from "./tools.js";

/** Errors that mean "the fake room/server can't do this", not "the command is broken". */
/** The fake Discord doesn't model this part of discord.py (e.g. a voice client). */
const FAKE_LIMIT = /MagicMock|AsyncMock/;
const UNTESTABLE = /voice|ffmpeg|opus|PyNaCl|ClientConnectorError|Cannot connect to host|Name or service not known|Temporary failure in name resolution|getaddrinfo|Network is unreachable|youtube|yt[-_]dlp/i;
const ROOM_BATCH = 18;
const MAX_COMMANDS = 120;

/** A sample value for an option or a usage placeholder, from its name and type. */
export function sampleValue(name: string, type = "str", choices?: string[]): string {
  if (choices?.length) return choices[0]!;
  const t = type.toLowerCase(), n = name.toLowerCase();
  if (/member|user/.test(t) || /^(@?(name|user(name)?|player|target|member|who|person|someone|opponent))$/.test(n)) return "amy";
  if (/role/.test(t) || n === "role") return "tester-role";
  if (/channel/.test(t) || /channel/.test(n)) return "general";
  if (t === "bool") return "true";
  if (t === "int" || t === "float" || /^(amount|number|num|n|count|bet|coins?|gold|id|.*_id|seconds?|minutes?|hours?|days?|duration|winners?|times|level|qty|quantity|page|option)$/.test(n)) return "1";
  if (/url|link/.test(n)) return "https://example.com";
  if (/emoji/.test(n)) return "👍";
  if (/colou?r/.test(n)) return "#ff0000";
  return "test";
}

/** The fake Discord step for a command, and how it reads. */
export function discordStepFor(c: BotCommand): { step: DiscordStep; sent: string } | null {
  const required = c.options.filter((o) => o.required);
  if (c.kind === "slash" || c.kind === "hybrid") {
    const args = Object.fromEntries(required.map((o) => [o.name, sampleValue(o.name, o.type, o.values ?? o.choices)]));
    const sent = [c.name, ...required.map((o) => `${o.name}:${args[o.name]}`)].join(" ");
    return { step: { slash: c.name.replace(/^\//, ""), args, user: "tester" }, sent };
  }
  if (c.kind === "prefix") {
    const sent = [c.name, ...required.map((o) => sampleValue(o.name, o.type, o.choices))].join(" ");
    return { step: { command: sent, user: "tester" }, sent };
  }
  if (c.kind === "message") return { step: { message: c.name, user: "tester" }, sent: c.name };
  return null;
}

/** The chat line for a Highrise command (sample arguments from its usage) and who says it. */
export function chatLineFor(c: BotCommand): { line: string; user: string } {
  let line = c.name;
  if (c.usage) {
    const placeholders = [...c.usage.slice(c.name.length).matchAll(/<([^>]+)>/g)].map((m) => m[1]!.trim());
    line = [c.name, ...placeholders.map((p) => sampleValue(p.split(/\s+or\s+|\s*\|\s*/)[0]!.replace(/\s+/g, "_")))].join(" ");
  } else if (c.args) {
    line = `${c.name} test`;
  }
  return { line, user: c.restricted ? "owner" : "tester" };
}

function result(c: BotCommand, sent: string, verdict: CommandVerdict, replies: string[], problem: string | null): CommandTestResult {
  // What people see first (chat, whispers, DMs), then requests like GetRoomUsersRequest.
  const shown = [...replies.filter((r) => !/^[A-Z]\w+Request$/.test(r)), ...replies.filter((r) => /^[A-Z]\w+Request$/.test(r))];
  return { name: c.name, kind: c.kind, verdict, sent, replies: shown.slice(0, 3).map((r) => r.slice(0, 300)), problem: problem?.slice(0, 1500) ?? null, file: c.file, line: c.line };
}

/** Each Discord command's verdict from the fake Discord's events. */
export function judgeDiscordCommands(cmds: BotCommand[], sent: string[], events: DiscordEvent[], raw: string): { startProblem: string | null; results: CommandTestResult[] } {
  const ready = events.some((e) => e.kind === "ready");
  if (!ready) {
    const errors = events.filter((e) => e.kind === "error").map((e) => e.error ?? "").filter(Boolean);
    return { startProblem: errors.join("\n") || raw.split("\n").filter((l) => !l.startsWith("KOJY_EVENT")).slice(-15).join("\n") || "it never got as far as its commands", results: [] };
  }
  const cogFailures = events.filter((e) => e.kind === "cog_failed");
  const results = cmds.map((c, i) => {
    const mine = events.filter((e) => e.step === i);
    const replies = mine.filter((e) => e.kind === "sent" || e.kind === "action").map((e) => e.content || (e.embeds?.length ? `[embed] ${e.embeds[0]}` : e.kind === "action" ? "(did something)" : "(sent something)"));
    const error = mine.find((e) => e.kind === "error");
    if (error) {
      const text = error.error ?? "an error";
      const cog = /^no (slash|prefix) command/.test(text) ? cogFailures.find((f) => f.where && c.file.replace(/\.py$/, "").replace(/\//g, ".").endsWith(f.where.split(".").pop()!)) : undefined;
      if (FAKE_LIMIT.test(text)) {
        const where = /File "([^"]+)", line (\d+)[^\n]*\n\s*(.+)/.exec(text);
        return result(c, sent[i]!, "untestable", replies, `It uses something the fake Discord doesn't have${where ? ` (${where[1]}:${where[2]}: ${where[3]!.trim()})` : ""}, e.g. a voice connection.`);
      }
      const problem = cog ? `Its cog ${cog.where} failed to load:\n${cog.error ?? ""}` : text;
      return result(c, sent[i]!, UNTESTABLE.test(problem) ? "untestable" : "failed", replies, problem);
    }
    if (replies.length) return result(c, sent[i]!, "passed", replies, null);
    const note = mine.find((e) => e.kind === "note")?.note ?? null;
    return result(c, sent[i]!, "no_answer", replies, note ?? "it didn't send anything or do anything");
  });
  return { startProblem: null, results };
}

/** Each Highrise command's verdict from the fake room's timeline (things belong to the last line said before them). */
export function judgeRoomCommands(cmds: BotCommand[], lines: { line: string; user: string }[], r: RoomTestResult): { startProblem: string | null; results: CommandTestResult[] } {
  if (!r.connected) return { startProblem: r.errors.join("\n") || r.output.slice(-15).join("\n") || "the bot never connected to the test room", results: [] };
  const windows = cmds.map(() => ({ seen: false, actions: [] as string[], errors: [] as string[] }));
  let at = -1;
  for (const item of r.timeline) {
    if (item.kind === "event") {
      const i = lines.findIndex((l, k) => k > at && item.text === `(${l.user} says: ${l.line})`);
      if (i >= 0) { at = i; windows[i]!.seen = true; }
      continue;
    }
    if (at < 0) continue;
    if (item.kind === "action" && (!item.text.startsWith("(") || item.text.startsWith("(Highrise refused"))) windows[at]!.actions.push(item.text);
    if (item.kind === "error") windows[at]!.errors.push(item.text);
  }
  const results = cmds.map((c, i) => {
    const w = windows[i]!;
    const sent = lines[i]!.line + (lines[i]!.user === "owner" ? " (as the room owner)" : "");
    if (!w.seen) return result(c, sent, "not_run", [], r.exitedEarly ? `the bot stopped before this (exit code ${r.exitCode})` : "the test ended before this");
    const crashed = w.errors.some((e) => /Traceback|Error|Exception/.test(e));
    if (crashed) {
      const problem = w.errors.slice(-8).join("\n");
      return result(c, sent, UNTESTABLE.test(problem) ? "untestable" : "failed", w.actions, problem);
    }
    if (w.actions.length) return result(c, sent, "passed", w.actions, null);
    return result(c, sent, "no_answer", [], "the bot didn't say or do anything");
  });
  return { startProblem: null, results };
}

/**
 * Tests every command (or the ones named). Discord: one run of the fake
 * Discord; Highrise: the fake room, up to 18 commands per run.
 */
export async function testAllCommands(ctx: ToolContext, only?: string[]): Promise<CommandTestReport> {
  const list: BotCommands = await listCommands(ctx.project);
  const wanted = only?.length ? new Set(only.map((n) => n.trim().toLowerCase())) : null;
  const cmds = list.commands.filter((c) => !wanted || wanted.has(c.name.toLowerCase()) || wanted.has(c.name.replace(/^[!/?.$-]/, "").toLowerCase())).slice(0, MAX_COMMANDS);
  const report = (startProblem: string | null, results: CommandTestResult[]): CommandTestReport =>
    ({ at: Date.now(), platform: list.platform, startProblem, results, counts: countVerdicts(results) });
  if (!cmds.length) return report(null, []);
  const entry = ctx.project.entrypoint ?? "";
  if (!entry) return report("The bot has no entrypoint yet (set_entrypoint), so it can't be started.", []);

  if (list.platform === "telegram") {
    // Step 33: each command as a message in the fake Telegram's test group, sent by an admin.
    const target = pythonTarget(entry);
    if (!target) return report("A Telegram bot is started with a command like run: python main.py (set_entrypoint).", []);
    const sent = cmds.map((c) => (c.name.startsWith("/") ? c.name : `/${c.name}`));
    const { events, raw } = await runDiscordSteps(ctx, target, sent.map((command) => ({ command, user: "tester" })), Math.min(40_000 + cmds.length * 3_000, 300_000), "telegram");
    const judged = judgeDiscordCommands(cmds, sent, events, raw);
    return report(judged.startProblem, judged.results);
  }

  if (list.platform === "discord") {
    const target = pythonTarget(entry);
    if (!target) return report("A Discord bot is started with a command like run: python main.py (set_entrypoint).", []);
    const planned = cmds.map((c) => ({ c, s: discordStepFor(c) }));
    const testable = planned.filter((p) => p.s);
    const untestable = planned.filter((p) => !p.s).map((p) => result(p.c, p.c.name, "untestable", [], "This kind of command can't run in the fake Discord."));
    const { events, raw } = await runDiscordSteps(ctx, target, testable.map((p) => p.s!.step), Math.min(40_000 + testable.length * 3_000, 300_000));
    const judged = judgeDiscordCommands(testable.map((p) => p.c), testable.map((p) => p.s!.sent), events, raw);
    return report(judged.startProblem, [...judged.results, ...untestable]);
  }

  if (isStartCommand(entry)) return report("This bot starts with a command, but its commands look like Highrise chat commands; the fake room only runs Highrise bots (bot:ClassName).", []);
  const results: CommandTestResult[] = [];
  for (let i = 0; i < cmds.length; i += ROOM_BATCH) {
    const batch = cmds.slice(i, i + ROOM_BATCH);
    const lines = batch.map(chatLineFor);
    // amy is in the room for commands that name someone; the owner sends restricted commands.
    const events: RoomEvent[] = [{ type: "join", user: "amy" }, ...lines.map((l) => ({ type: "chat" as const, user: l.user, message: l.line })), { type: "wait", seconds: 3 }];
    const r = await runRoom(ctx, events, true, 8 + events.length * 2.5, 90);
    const judged = judgeRoomCommands(batch, lines, r);
    if (judged.startProblem) return report(judged.startProblem, []);
    results.push(...judged.results);
  }
  return report(null, results);
}
