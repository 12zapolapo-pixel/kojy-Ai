/**
 * Step 13: every command a bot answers, found by reading its code
 * (codeintel.py commands). Nothing in the bots runs.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { BOT_TEMPLATES } from "../../../packages/shared/src/projects/templates.js";
import { commandLine, describeCommands, type BotCommands } from "../../../packages/shared/src/projects/commands.js";

const CODEINTEL = path.resolve(__dirname, "../../../apps/runner/src/codeintel.py");
const python = ["python3", "python"].find((p) => spawnSync(p, ["-c", "print(1)"]).status === 0);
const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

function bot(files: Record<string, string>): string {
  const dir = mkdtempSync(path.join(tmpdir(), "kojy-cmds-"));
  dirs.push(dir);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), text);
  }
  return dir;
}

function commands(dir: string): BotCommands {
  const r = spawnSync(python!, ["-I", CODEINTEL, "commands", dir], { encoding: "utf8" });
  expect(r.status, r.stderr).toBe(0);
  return JSON.parse(r.stdout) as BotCommands;
}

const byName = (list: BotCommands) => Object.fromEntries(list.commands.map((c) => [c.name, c]));

const DISCORD = `
import discord
from typing import Literal, Optional
from discord import app_commands
from discord.ext import commands

bot = commands.Bot(command_prefix="?", intents=discord.Intents.default())

@bot.tree.command(name="pay", description="Give coins")
@app_commands.describe(member="Who gets them")
async def pay(interaction: discord.Interaction, member: discord.Member, amount: app_commands.Range[int, 1, 1000], note: Optional[str] = None):
    pass

@bot.tree.command()
@app_commands.choices(side=[app_commands.Choice(name="heads", value="h"), app_commands.Choice(name="tails", value="t")])
async def coinflip(interaction, side: str, mode: Literal["fast", "slow"] = "fast"):
    """Flip a coin."""

@bot.command(aliases=["p"])
async def ping(ctx):
    pass

@bot.command()
@commands.has_permissions(manage_messages=True)
async def purge(ctx, count: int, *words):
    pass

@commands.hybrid_command(name="bal")
async def balance(ctx, member: discord.Member = None):
    pass

@bot.group()
async def tag(ctx):
    pass

@tag.command(name="add")
async def tag_add(ctx, name: str, *, text: str):
    pass

class Admin(app_commands.Group):
    @app_commands.command()
    @app_commands.default_permissions(ban_members=True)
    async def ban(self, interaction, user: discord.User):
        pass

class Polls(commands.Cog):
    poll_group = app_commands.Group(name="poll", description="Polls")

    @poll_group.command(name="create")
    async def create(self, interaction, question: str):
        pass

class Roles(commands.GroupCog, name="roles"):
    @app_commands.command(name="add-button")
    async def add_button(self, interaction, role: discord.Role):
        pass

@bot.event
async def on_message(message):
    if message.content == "?hello":
        await message.channel.send("hi")
`;

describe.skipIf(!python)("finding commands", () => {
  it("Discord: slash, prefix, hybrid and grouped commands with their options", () => {
    const list = commands(bot({ "main.py": DISCORD }));
    expect(list.platform).toBe("discord");
    expect(list.prefix).toBe("?");
    const c = byName(list);
    expect(Object.keys(c).sort()).toEqual(["/admin ban", "/bal", "/coinflip", "/pay", "/poll create", "/roles add-button", "?hello", "?ping", "?purge", "?tag", "?tag add"].sort());
    expect(c["/pay"]).toMatchObject({ kind: "slash", description: "Give coins", file: "main.py" });
    expect(c["/pay"]!.options).toEqual([
      { name: "member", type: "Member", required: true, description: "Who gets them" },
      { name: "amount", type: "int", required: true },
      { name: "note", type: "str", required: false },
    ]);
    expect(c["/coinflip"]!.description).toBe("Flip a coin.");
    expect(c["/coinflip"]!.options).toEqual([
      { name: "side", type: "str", required: true, choices: ["heads", "tails"], values: ["h", "t"] },
      { name: "mode", type: "choice", required: false, choices: ["fast", "slow"] },
    ]);
    expect(c["?ping"]).toMatchObject({ kind: "prefix", aliases: ["?p"], restricted: false });
    expect(c["?purge"]).toMatchObject({ restricted: true });
    expect(c["?purge"]!.options.at(-1)).toMatchObject({ name: "words", rest: true });
    expect(c["/bal"]).toMatchObject({ kind: "hybrid", also: "?bal" });
    expect(c["?tag add"]!.options.map((o) => o.name)).toEqual(["name", "text"]);
    expect(c["/admin ban"]).toMatchObject({ kind: "slash", restricted: true });
    expect(c["?hello"]).toMatchObject({ kind: "message" });
  });

  it("Highrise: ==, startswith, in (...), a command table, match/case and a PREFIX that is stripped first", () => {
    const list = commands(bot({
      "bot.py": `
from highrise import BaseBot
PREFIX = "-"

class Bot(BaseBot):
    async def on_chat(self, user, message):
        if message.startswith("!tp "):
            pass
        if message.lower() in ("!hi", "!hello"):
            pass
        cmd = message[1:].split()[0]
        if cmd == "spin":
            pass
        match message.split()[0]:
            case "!dance":
                pass
        if user.username in self.admins and message == "!kick":
            pass

    async def on_whisper(self, user, message):
        handlers = {"!buy": self.buy, "!sell": self.sell}
`,
    }));
    expect(list.platform).toBe("highrise");
    const c = byName(list);
    expect(Object.keys(c).sort()).toEqual(["!buy", "!dance", "!hello", "!hi", "!kick", "!sell", "!tp", "-spin"]);
    expect(c["!tp"]).toMatchObject({ kind: "chat", args: true, restricted: false });
    expect(c["!kick"]!.restricted).toBe(true);
  });

  it("Telegram: python-telegram-bot, aiogram and pyTelegramBotAPI", () => {
    const list = commands(bot({
      "main.py": `
from telegram.ext import Application, CommandHandler
app = Application.builder().token("x").build()
app.add_handler(CommandHandler("start", start))
app.add_handler(CommandHandler(["help", "about"], help_cmd))
`,
      "other.py": `
from aiogram.filters import Command
@dp.message(Command("stats"))
async def stats(message): pass
@bot.message_handler(commands=["menu"])
def menu(message): pass
`,
    }));
    expect(list.platform).toBe("telegram");
    expect(list.commands.map((c) => c.name).sort()).toEqual(["/about", "/help", "/menu", "/start", "/stats"]);
  });

  it("every starter bot: its real commands, owner-only ones and usage", () => {
    const root = path.resolve(__dirname, "../../../packages/shared/templates");
    const all: Record<string, string[]> = {};
    for (const t of readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory() && !["discord", "telegram", "node"].includes(d.name))) {
      const list = commands(path.join(root, t.name));
      expect(list.platform, t.name).toBe("highrise");
      all[t.name] = list.commands.map((c) => `${c.usage ?? c.name}${c.restricted ? " (owner)" : ""}`);
    }
    expect(all.economy).toEqual(["!balance", "!daily", "!give <name> <amount>", "!top", "!help"]);
    expect(all.moderation).toEqual(["!help", "!addword <word> (owner)", "!delword <word> (owner)", "!words (owner)", "!clearwarnings <name> (owner)"]);
    expect(all.voice).toEqual(["!help", "!voice (owner)", "!invite <name> (owner)", "!remove <name> (owner)"]);
    expect(all.host).toContain("!announce <text> (owner)");
    expect(all.radio).toEqual(["!play <song or style>", "!np", "!queue", "!skip", "!radio", "!help"]);
    expect(all.giveaway).toEqual(["!giveaway <minutes> <prize> (owner)", "!join", "!entries", "!draw (owner)", "!cancel (owner)", "!help"]);
    expect(Object.keys(all)).toHaveLength(18);
  });

  it("every Discord starter: slash commands found, platform discord", () => {
    const found: Record<string, string[]> = {};
    for (const t of BOT_TEMPLATES.filter((x) => x.platform === "discord" && x.id.startsWith("discord-"))) {
      const list = commands(bot(t.files));
      expect(list.platform, t.id).toBe("discord");
      expect(list.commands.length, t.id).toBeGreaterThan(1);
      found[t.id] = list.commands.map((c) => c.name);
    }
    expect(Object.keys(found)).toHaveLength(8);
    expect(found["discord-music"]).toEqual(expect.arrayContaining(["/join", "/leave", "/play", "/np", "/queue", "/skip"]));
    expect(found["discord-tickets"].length).toBeGreaterThan(1);
  });

  it("broken files are skipped, not fatal; no commands is an empty list", () => {
    const list = commands(bot({ "a.py": "def broken(:\n", "b.py": "print('no commands here')\n" }));
    expect(list).toEqual({ platform: null, prefix: null, commands: [] });
  });
});

describe("the list in words (what Kojy reads)", () => {
  it("groups by kind, with options, usage and restrictions", () => {
    const text = describeCommands({
      platform: "discord", prefix: "!", commands: [
        { name: "/pay", kind: "slash", file: "cogs/eco.py", line: 4, description: "Give coins", options: [{ name: "member", type: "Member", required: true }, { name: "note", type: "str", required: false }] },
        { name: "!purge", kind: "prefix", file: "main.py", line: 9, description: null, options: [], restricted: true },
      ],
    });
    expect(text).toBe("2 commands (discord):\n\nSlash commands (1):\n- /pay member:Member [note:str] — cogs/eco.py:4 — Give coins\n\nPrefix commands (1):\n- !purge (restricted) — main.py:9");
    expect(commandLine({ name: "!give", kind: "chat", file: "bot.py", line: 3, description: null, options: [], args: true, usage: "!give <name> <amount>" }))
      .toBe("!give <name> <amount> — bot.py:3");
    expect(describeCommands({ platform: null, prefix: null, commands: [] })).toBe("No commands found in the code.");
  });
});
