import { describe, expect, it } from "vitest";
import { botCommands, platformOfCode, publicSlugOf, PUBLIC_SLUG_RE } from "../../../packages/shared/src/projects/starterCommands.js";
import { describe as describeAction } from "../../../apps/api/src/modules/team/router.js";

describe("public bot pages (step 40)", () => {
  it("reads the commands of any bot from its code", () => {
    const r = botCommands({ "bot.py": "import discord\n@bot.tree.command(name=\"ping\")\nasync def p(i): ...\n@bot.command()\nasync def hello(ctx): ..." });
    expect(r.platform).toBe("discord");
    expect(r.commands).toEqual(["/ping", "/hello"]);
    expect(botCommands({ "main.py": "from highrise import BaseBot\nif msg == '!dance': ..." }).commands).toEqual(["!dance"]);
    expect(botCommands({ "x.py": "print(1)" })).toEqual({ platform: null, commands: [] });
    expect(platformOfCode("from telegram.ext import Application")).toBe("telegram");
  });

  it("makes addresses from names", () => {
    expect(publicSlugOf("Crii Bot!")).toBe("crii-bot");
    expect(publicSlugOf("!!!")).toBe("bot");
    expect(PUBLIC_SLUG_RE.test("crii-bot")).toBe(true);
    expect(PUBLIC_SLUG_RE.test("-x")).toBe(false);
    expect(PUBLIC_SLUG_RE.test("a")).toBe(false);
  });
});

describe("team activity words (step 40)", () => {
  it("says what happened in plain words", () => {
    expect(describeAction("team.invited")).toBe("invited someone");
    expect(describeAction("team.projects.saveFile")).toBe("projects: save file");
    expect(describeAction("team.projects.start")).toBe("projects: start");
  });
});
