/**
 * The report card (step 15): sections built from the tools' answers, the
 * comparison with the card before, and the text Kojy and the owner read.
 */
import { describe, expect, it } from "vitest";
import { codeBlocksCommands, codeSections, commandsSection, discordSection, gateNote, healthSection, secretsSection, unfinishedSection } from "../../../apps/runner/src/agent/report.js";
import { describeReport, finishReport, fixTask, kojyReds, makeSection, sinceText } from "../../../packages/shared/src/projects/report.js";
import { countVerdicts, type CommandTestResult } from "../../../packages/shared/src/projects/commands.js";

describe("code and packages", () => {
  it("turns check_code's problems and warnings into red and amber lines", () => {
    const { packages, code } = codeSections({
      ok: false, summary: "Code check: 2 problems found",
      output: "All files compile, but these would fail when the code runs:\n- cogs/games.py:20: core.db has no get_wallet\n  Fix: add it\n- bot.py:5: undefined name 'x'\nWarnings (not failures):\n- levels.py:3: time.sleep blocks the bot",
    }, { checkedAt: 1, conflicts: ["a 1.0 has requirement b<2, but you have b 3"], broken: [] }, 4);
    expect(packages.mark).toBe("warn");
    expect(packages.summary).toBe("4 in requirements.txt");
    expect(code.mark).toBe("bad");
    expect(code.lines).toEqual([
      { mark: "bad", text: "core.db has no get_wallet", where: "cogs/games.py:20", fixBy: "kojy" },
      { mark: "bad", text: "undefined name 'x'", where: "bot.py:5", fixBy: "kojy" },
      { mark: "warn", text: "time.sleep blocks the bot", where: "levels.py:3", fixBy: "kojy" },
    ]);
  });

  it("a passing check is green and says every cog loads", () => {
    const { packages, code } = codeSections({ ok: true, summary: "Code check passed", output: "All files compile. Every cog loads." }, { checkedAt: 1, conflicts: [], broken: [] }, 2);
    expect(packages).toMatchObject({ mark: "ok", summary: "2 in requirements.txt, no conflicts" });
    expect(code).toMatchObject({ mark: "ok", summary: "every cog loads, no sure bugs" });
  });

  it("packages that don't install block the code check and the commands", () => {
    const r = { ok: false, summary: "Code check: packages didn't install", output: "pip said:\nERROR: No matching distribution found for discordd" };
    const { packages, code } = codeSections(r, null, 1);
    expect(packages.lines[0]).toMatchObject({ mark: "bad", where: "requirements.txt" });
    expect(code.mark).toBe("info");
    expect(codeBlocksCommands(r)).toBe(true);
    expect(codeBlocksCommands({ ok: false, summary: "Code check: 2 problems found", output: "" })).toBe(false);
  });
});

describe("secrets, Discord, commands, unfinished, health", () => {
  it("missing and rejected secrets are the owner's red lines", () => {
    const s = secretsSection("DISCORD_TOKEN: set (used in bot.py)\nWEATHER_KEY: MISSING (used in weather.py)\nPREFIX: optional, has a default ('!') (used in bot.py)",
      "OPENAI_API_KEY: rejected (401)\nWEATHER_URL: set (12 characters). There's no automatic check for this one; that's fine.");
    expect(s.lines).toEqual([
      { mark: "bad", text: "WEATHER_KEY not set", where: "weather.py", fixBy: "owner" },
      { mark: "bad", text: "OPENAI_API_KEY — rejected (401)", fixBy: "owner" },
      { mark: "ok", text: "WEATHER_URL set" },
    ]);
    expect(s.summary).toBe("2 to fix, 1 fine");
  });

  it("Discord: code fixes are Kojy's, portal steps the owner's", () => {
    const d = discordSection({ ok: false, report: "", codeFixes: ["levels.py reads message.content but the message_content intent is off"], ownerSteps: ["Switch on Message Content in the Developer Portal"] }, true);
    expect(d.lines.map((l) => l.fixBy)).toEqual(["kojy", "owner"]);
    expect(discordSection(null, false).mark).toBe("info");
  });

  it("commands: failures red, silence amber, counts in the summary", () => {
    const results: CommandTestResult[] = [
      { name: "coinflip", kind: "slash", verdict: "failed", sent: "/coinflip", replies: [], problem: "AttributeError: get_wallet", file: "games.py", line: 20 },
      { name: "ping", kind: "slash", verdict: "passed", sent: "/ping", replies: ["pong"], problem: null, file: "core.py", line: 3 },
      { name: "warn", kind: "slash", verdict: "no_answer", sent: "/warn", replies: [], problem: null, file: "mod.py", line: 9 },
      { name: "play", kind: "slash", verdict: "untestable", sent: "/play", replies: [], problem: "voice", file: "music.py", line: 1 },
    ];
    const s = commandsSection({ at: 1, platform: "discord", startProblem: null, results, counts: countVerdicts(results) });
    expect(s.summary).toBe("1 ✅  1 ❌  1 no answer  1 not testable here");
    expect(s.lines).toEqual([
      { mark: "bad", text: "/coinflip — AttributeError: get_wallet", where: "games.py:20", fixBy: "kojy" },
      { mark: "warn", text: "/warn — no answer", where: "mod.py:9", fixBy: "kojy" },
    ]);
  });

  it("finds tables nothing uses and unfinished functions", () => {
    const s = unfinishedSection([
      { path: "db.py", text: "c.execute('CREATE TABLE IF NOT EXISTS wallets (id)')\nc.execute('CREATE TABLE reminders (id)')\n" },
      { path: "eco.py", text: "c.execute('SELECT * FROM wallets')\ndef shop():\n    raise NotImplementedError\n# TODO prices\n" },
    ]);
    expect(s.lines.map((l) => [l.mark, l.text, l.where])).toEqual([
      ["warn", "tables never used: reminders", undefined],
      ["warn", "left unfinished (raise NotImplementedError)", "eco.py:3"],
      ["info", "1 TODO/FIXME note in the code", undefined],
    ]);
  });

  it("health", () => {
    expect(healthSection({ running: true, here: true, upMs: 6 * 86_400_000, crashes24h: 0, memoryMb: 140, openProblems: 0 }))
      .toMatchObject({ mark: "ok", summary: "up 6 days · 0 crashes today · 140 MB memory", lines: [] });
    expect(healthSection({ running: false, here: false, crashes24h: 2, openProblems: 0 }).mark).toBe("warn");
  });
});

describe("the card", () => {
  const red = (text: string) => makeSection("commands", "x", [{ mark: "bad", text, fixBy: "kojy" }]);
  const base = { ms: 1, trigger: "owner" as const, platform: "discord" as const };

  it("counts reds, compares with the card before, and ignores moved line numbers", () => {
    const first = finishReport({ ...base, at: 0, sections: [red("/dice fails at line 10"), makeSection("secrets", "y", [{ mark: "bad", text: "KEY not set", fixBy: "owner" }])] }, null);
    expect(first.reds).toBe(2);
    expect(first.since).toBeUndefined();
    const second = finishReport({ ...base, at: 86_400_000, sections: [red("/dice fails at line 12"), red("/coinflip fails")] }, first);
    expect(second.since).toEqual({ at: 0, fixed: 1, fresh: 1, freshLines: ["Commands: /coinflip fails"] });
    expect(sinceText(second)).toBe("1 ❌ fixed, 1 new ❌ since yesterday");
  });

  it("text for Kojy, the gate note and the Fix with Kojy request", () => {
    const r = finishReport({ ...base, at: 0, sections: [red("/dice fails"), makeSection("secrets", "1 to fix", [{ mark: "bad", text: "KEY not set", fixBy: "owner" }])] }, null);
    expect(describeReport(r)).toContain("Report card: 2 ❌");
    expect(describeReport(r)).toContain("❌ KEY not set [owner]");
    expect(kojyReds(r)).toEqual(["Commands: /dice fails"]);
    expect(gateNote(r)).toContain("- Commands: /dice fails");
    expect(fixTask(r)).toContain("- Secrets: KEY not set — needs me");
    const green = finishReport({ ...base, at: 0, sections: [makeSection("code", "fine", [])] }, null);
    expect(gateNote(green)).toBeNull();
    expect(describeReport(green)).toMatch(/^Report card: all green/);
  });
});
