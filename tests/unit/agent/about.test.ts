import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ABOUT_MARK, aboutMarkdown, writeAbout } from "../../../apps/runner/src/agent/about.js";
import { missingFromHelp } from "../../../apps/runner/src/agent/halfBuilt.js";

const files = [{ path: "bot.py", text: '"""A coin economy bot for small servers."""\nimport os\nTOKEN = os.getenv("DISCORD_TOKEN")\ncur.execute("CREATE TABLE IF NOT EXISTS wallets (id int)")\nHELP = "!bal — your coins\\n!pay — give coins"\n' }];

describe("About page (step 26)", () => {
  it("is made from the code", () => {
    const md = aboutMarkdown({
      name: "Coins", entrypoint: "bot.py", platform: "discord", firstRequest: null, files,
      commands: { platform: "discord", prefix: "!", commands: [
        { name: "bal", kind: "prefix", options: [], args: false, file: "bot.py", line: 9, description: "your coins" },
        { name: "pay", kind: "prefix", options: [], args: true, file: "bot.py", line: 12, description: null },
      ] } as never,
      envOutput: "DISCORD_TOKEN: set\nSHOP_CHANNEL: MISSING\n", dataFiles: ["data/coins.db"], map: "bot.py — the bot",
    });
    expect(md.startsWith(ABOUT_MARK)).toBe(true);
    expect(md).toContain("A coin economy bot for small servers.");
    expect(md).toContain("| `bal` | your coins |");
    expect(md).toContain("`SHOP_CHANNEL` — not set yet");
    expect(md).toContain("`wallets`");
    expect(md).toContain("`data/coins.db`");
  });

  it("never overwrites the owner's own README", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "about-"));
    writeFileSync(path.join(dir, "README.md"), "# Mine\n");
    expect(writeAbout(dir, `${ABOUT_MARK}\n# New\n`)).toBe(false);
    expect(readFileSync(path.join(dir, "README.md"), "utf8")).toBe("# Mine\n");
    const dir2 = mkdtempSync(path.join(tmpdir(), "about-"));
    expect(writeAbout(dir2, `${ABOUT_MARK}\n# New\n`)).toBe(true);
    expect(writeAbout(dir2, `${ABOUT_MARK}\n# New\n`)).toBe(false);
  });
});

describe("help that stays true (step 26)", () => {
  const help = [{ path: "bot.py", text: 'async def help(ctx):\n  await ctx.send("!bal - coins\\n!pay - give\\n!shop - buy")\n' }];
  it("names commands the help leaves out", () => {
    expect(missingFromHelp(help, ["!bal", "!pay", "!shop", "!daily"], "!")).toEqual(["daily"]);
  });
  it("stays quiet without written help or when the help is a short teaser", () => {
    expect(missingFromHelp([{ path: "bot.py", text: "x = 1" }], ["!bal", "!pay", "!shop"], "!")).toEqual([]);
    expect(missingFromHelp(help, ["!bal", "!pay", "!a", "!b", "!c", "!d", "!e"], "!")).toEqual([]);
  });
});
