/**
 * Step 14: one automatic test per command. Sample values, the steps made for
 * each kind of command, and how each command's result is judged.
 */
import { describe, expect, it } from "vitest";
import { chatLineFor, discordStepFor, judgeDiscordCommands, judgeRoomCommands, sampleValue } from "../../../apps/runner/src/agent/commandTests.js";
import { countVerdicts, describeCommandTests, type BotCommand } from "../../../packages/shared/src/projects/commands.js";
import type { RoomTestResult } from "../../../apps/runner/src/agent/mockRoom.js";

const cmd = (name: string, extra: Partial<BotCommand> = {}): BotCommand =>
  ({ name, kind: "slash", file: "bot.py", line: 1, description: null, options: [], ...extra });

describe("sample values", () => {
  it("match the option's type and name", () => {
    expect(sampleValue("member", "Member")).toBe("amy");
    expect(sampleValue("name")).toBe("amy");
    expect(sampleValue("amount")).toBe("1");
    expect(sampleValue("bet", "int")).toBe("1");
    expect(sampleValue("giveaway_id", "str")).toBe("1");
    expect(sampleValue("role", "Role")).toBe("tester-role");
    expect(sampleValue("where", "TextChannel")).toBe("general");
    expect(sampleValue("side", "str", ["heads", "tails"])).toBe("heads");
    expect(sampleValue("reason")).toBe("test");
  });
});

describe("the step for each command", () => {
  it("Discord: slash with required options (choice values, not names), prefix with words, on_message with the text", () => {
    const set = cmd("/config set", { options: [
      { name: "setting", type: "str", required: true, choices: ["Welcome Channel"], values: ["welcome_channel"] },
      { name: "value", type: "str", required: false },
    ] });
    expect(discordStepFor(set)).toEqual({ step: { slash: "config set", args: { setting: "welcome_channel" }, user: "tester" }, sent: "/config set setting:welcome_channel" });
    expect(discordStepFor(cmd("!pay", { kind: "prefix", options: [{ name: "member", type: "Member", required: true }, { name: "amount", type: "int", required: true }] })))
      .toEqual({ step: { command: "!pay amy 1", user: "tester" }, sent: "!pay amy 1" });
    expect(discordStepFor(cmd("/bal", { kind: "hybrid" }))!.step.slash).toBe("bal");
    expect(discordStepFor(cmd("?hello", { kind: "message" }))).toEqual({ step: { message: "?hello", user: "tester" }, sent: "?hello" });
    expect(discordStepFor(cmd("/start", { kind: "telegram" }))).toBeNull();
  });

  it("Highrise: usage placeholders filled in; restricted commands said by the room owner", () => {
    expect(chatLineFor(cmd("!give", { kind: "chat", usage: "!give <name> <amount>", args: true }))).toEqual({ line: "!give amy 1", user: "tester" });
    expect(chatLineFor(cmd("!e", { kind: "chat", usage: "!e <number or name>", args: true }))).toEqual({ line: "!e 1", user: "tester" });
    expect(chatLineFor(cmd("!announce", { kind: "chat", usage: "!announce <text>", restricted: true }))).toEqual({ line: "!announce test", user: "owner" });
    expect(chatLineFor(cmd("!tp", { kind: "chat", args: true }))).toEqual({ line: "!tp test", user: "tester" });
    expect(chatLineFor(cmd("!daily", { kind: "chat" }))).toEqual({ line: "!daily", user: "tester" });
  });
});

describe("judging Discord commands", () => {
  const cmds = [cmd("/ping"), cmd("/coinflip"), cmd("/quiet"), cmd("/leave"), cmd("/weather")];
  const sent = cmds.map((c) => c.name);
  it("an answer passes; an error fails; nothing is no answer; fake-Discord limits and the internet are not testable", () => {
    const { startProblem, results } = judgeDiscordCommands(cmds, sent, [
      { kind: "ready", slash: ["ping"] },
      { kind: "sent", step: 0, content: "Pong!" },
      { kind: "error", step: 1, error: 'Traceback…\n  File "cogs/games.py", line 20, in coinflip\nAttributeError: module \'core.db\' has no attribute \'get_wallet\'' },
      { kind: "note", step: 2, note: "the command never answered the interaction (Discord shows 'The application did not respond')" },
      { kind: "error", step: 3, error: '  File "cogs/music.py", line 77, in leave\n    await vc.disconnect()\nTypeError: object MagicMock can\'t be used in \'await\' expression' },
      { kind: "error", step: 4, error: "aiohttp.client_exceptions.ClientConnectorError: Cannot connect to host api.weather.com:443" },
    ], "");
    expect(startProblem).toBeNull();
    expect(results.map((r) => r.verdict)).toEqual(["passed", "failed", "no_answer", "untestable", "untestable"]);
    expect(results[0]!.replies).toEqual(["Pong!"]);
    expect(results[1]!.problem).toContain("get_wallet");
    expect(results[2]!.problem).toContain("never answered");
    expect(results[3]!.problem).toBe("It uses something the fake Discord doesn't have (cogs/music.py:77: await vc.disconnect()), e.g. a voice connection.");
  });

  it("a bot that never starts is one problem, not 5 failures", () => {
    const r = judgeDiscordCommands(cmds, sent, [{ kind: "error", step: -1, error: "setup_hook failed:\nKeyError: 'DB_URL'" }], "");
    expect(r).toEqual({ startProblem: "setup_hook failed:\nKeyError: 'DB_URL'", results: [] });
  });
});

describe("judging Highrise commands", () => {
  const cmds = [cmd("!balance", { kind: "chat" }), cmd("!give", { kind: "chat" }), cmd("!top", { kind: "chat" }), cmd("!help", { kind: "chat" })];
  const lines = [{ line: "!balance", user: "tester" }, { line: "!give amy 1", user: "tester" }, { line: "!top", user: "tester" }, { line: "!help", user: "tester" }];
  const room = (timeline: RoomTestResult["timeline"], extra: Partial<RoomTestResult> = {}): RoomTestResult =>
    ({ connected: true, exitedEarly: false, exitCode: null, actions: [], output: [], errors: [], timeline, ...extra });

  it("what happens after a line belongs to that command; people's lines show first", () => {
    const { results } = judgeRoomCommands(cmds, lines, room([
      { kind: "action", text: "say: Economy bot is ready" },
      { kind: "event", text: "(amy joins)" },
      { kind: "event", text: "(tester says: !balance)" },
      { kind: "action", text: "whisper to u-tester: 💰 You have 0 coins." },
      { kind: "event", text: "(tester says: !give amy 1)" },
      { kind: "action", text: "GetRoomUsersRequest" },
      { kind: "error", text: "Traceback (most recent call last):" },
      { kind: "error", text: "KeyError: 'coins'" },
      { kind: "event", text: "(tester says: !top)" },
      { kind: "event", text: "(tester says: !help)" },
      { kind: "action", text: "say: Commands: !balance" },
    ]));
    expect(results.map((r) => r.verdict)).toEqual(["passed", "failed", "no_answer", "passed"]);
    expect(results[1]!.problem).toBe("Traceback (most recent call last):\nKeyError: 'coins'");
    expect(results[1]!.replies).toEqual(["GetRoomUsersRequest"]);
  });

  it("after a crash the rest are not run; no connection is a start problem", () => {
    const crashed = judgeRoomCommands(cmds, lines, room([
      { kind: "event", text: "(tester says: !balance)" },
      { kind: "error", text: "Traceback (most recent call last):" },
      { kind: "error", text: "SystemExit: 1" },
    ], { exitedEarly: true, exitCode: 1 }));
    expect(crashed.results.map((r) => r.verdict)).toEqual(["failed", "not_run", "not_run", "not_run"]);
    expect(crashed.results[1]!.problem).toBe("the bot stopped before this (exit code 1)");
    expect(judgeRoomCommands(cmds, lines, room([], { connected: false, errors: ["ImportError: no module named highrise"] })).startProblem).toBe("ImportError: no module named highrise");
  });
});

describe("the report in words", () => {
  it("counts first, then what didn't pass with its error, then what passed", () => {
    const results = [
      { name: "/ping", kind: "slash" as const, verdict: "passed" as const, sent: "/ping", replies: ["Pong!"], problem: null, file: "main.py", line: 3 },
      { name: "/coinflip", kind: "slash" as const, verdict: "failed" as const, sent: "/coinflip bet:1", replies: [], problem: "AttributeError: module 'core.db' has no attribute 'get_wallet'", file: "cogs/games.py", line: 13 },
    ];
    expect(describeCommandTests({ at: 0, platform: "discord", startProblem: null, results, counts: countVerdicts(results) })).toBe(
      "2 commands tried: 1 passed, 1 failed, 0 didn't answer.\n\n❌ /coinflip bet:1 (cogs/games.py:13)\n    AttributeError: module 'core.db' has no attribute 'get_wallet'\n\n✅ /ping → Pong!");
  });
});
