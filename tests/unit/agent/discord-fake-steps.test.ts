/**
 * The fake Discord covers real bots: hybrid commands, cogs that fail to load,
 * discord.Client bots, and the new steps (click a button or menu, submit a
 * form, a plain message, a member joining, a reaction).
 *
 * The runs need a python with discord.py: set KOJY_TEST_DISCORD_PYTHON (or
 * have it in python3); they're skipped otherwise.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { cleanDiscordSteps, judgeDiscord } from "../../../apps/runner/src/agent/tools.js";

const discordPython = [process.env.KOJY_TEST_DISCORD_PYTHON ?? "", "python3"].filter(Boolean)
  .find((p) => spawnSync(p, ["-c", "import discord"]).status === 0);
const SCRIPT = path.resolve("apps/runner/src/discordtest.py");
const root = mkdtempSync(path.join(tmpdir(), "kojy-dfake-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function project(name: string, files: Record<string, string>): string {
  const dir = path.join(root, name);
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), content);
  }
  return dir;
}

function run(dir: string, steps: unknown[]) {
  const r = spawnSync(discordPython!, [SCRIPT, "main.py"], { cwd: dir, encoding: "utf8", timeout: 60_000, env: { ...process.env, KOJY_DISCORD_TEST: JSON.stringify({ steps }) } });
  const out = `${r.stdout}${r.stderr}`;
  const events = r.stdout.split("\n").filter((l) => l.startsWith("KOJY_EVENT ")).map((l) => JSON.parse(l.slice(11)));
  return { out, events };
}

describe("test_discord's steps", () => {
  it("keeps the new kinds of steps and drops unknown ones", () => {
    const steps = cleanDiscordSteps([
      { click: "Yes", user: "amy" }, { modal: { Reason: "spam" } }, { message: "hi" }, { member_join: "carol" },
      { reaction: "👍" }, { click: "Pick a colour", value: "red", admin: false }, { nothing: 1 }, { slash: "/ping" },
    ]);
    expect(steps).toEqual([
      { click: "Yes", user: "amy" }, { modal: { Reason: "spam" }, user: "tester" }, { message: "hi", user: "tester" },
      { member_join: "carol", user: "tester" }, { reaction: "👍", user: "tester" },
      { click: "Pick a colour", value: "red", admin: false, user: "tester" }, { slash: "ping", user: "tester" },
    ]);
  });

  it("reports a cog that failed to load as an error, and what the bot did", () => {
    const steps = cleanDiscordSteps([{ member_join: "dave" }]);
    const r = judgeDiscord(steps, [
      { kind: "cog_failed", step: -1, where: "cogs.music", error: "ModuleNotFoundError: No module named 'wavelink'" },
      { kind: "ready", slash: [], prefix: [], cogs: ["Economy"], failed_cogs: ["cogs.music"] },
      { kind: "sent", step: 0, where: "channel", content: "Welcome dave!" },
      { kind: "action", step: 0, content: "add_roles dave(Member)" },
    ], "", ["Welcome", "add_roles"]);
    expect(r.ok).toBe(false);
    expect(r.output).toContain("Cog cogs.music failed to load");
    expect(r.output).toContain("Cogs loaded: Economy");
    expect(r.output).toContain("dave joins:\n  sent: Welcome dave!\n  did: add_roles dave(Member)");
    expect(r.summary).toContain("1 cog failed to load");
  });
});

describe.runIf(discordPython)("the fake Discord, for real", () => {
  const bot = project("bot", {
    "main.py": `import os, discord
from discord.ext import commands

intents = discord.Intents.default()
intents.message_content = True

class Reason(discord.ui.Modal, title="Report"):
    reason = discord.ui.TextInput(label="Reason")
    async def on_submit(self, interaction):
        await interaction.response.send_message(f"Reported: {self.reason.value}", ephemeral=True)

class Poll(discord.ui.View):
    def __init__(self):
        super().__init__(timeout=None)
    @discord.ui.button(label="Yes", custom_id="poll_yes")
    async def yes(self, interaction, button):
        await interaction.response.send_message(f"{interaction.user.name} voted yes", ephemeral=True)
    @discord.ui.button(label="Report", custom_id="poll_report")
    async def report(self, interaction, button):
        await interaction.response.send_modal(Reason())
    @discord.ui.select(placeholder="Pick a colour", options=[discord.SelectOption(label="Red", value="red"), discord.SelectOption(label="Blue", value="blue")])
    async def colour(self, interaction, select):
        await interaction.response.send_message(f"You picked {select.values[0]}")

class Bot(commands.Bot):
    async def setup_hook(self):
        for ext in ("cogs.economy", "cogs.music"):
            try:
                await self.load_extension(ext)
            except Exception as e:
                print("failed", ext, e)

bot = Bot(command_prefix="!", intents=intents)

@bot.tree.command(name="poll")
async def poll(interaction: discord.Interaction):
    await interaction.response.send_message("Vote!", view=Poll())

@bot.command()
@commands.has_permissions(manage_guild=True)
async def setup(ctx):
    await ctx.send("Set up!")

@bot.event
async def on_member_join(member):
    await member.guild.system_channel.send(f"Welcome {member.name}!")
    await member.add_roles(member.guild.get_role(5))

@bot.event
async def on_raw_reaction_add(payload):
    guild = bot.get_guild(payload.guild_id)
    await payload.member.add_roles(guild.get_role(7))

bot.run(os.environ.get("DISCORD_TOKEN", "x"))
`,
    "cogs/__init__.py": "",
    "cogs/economy.py": `from discord.ext import commands

class Economy(commands.Cog):
    @commands.hybrid_command()
    async def balance(self, ctx):
        await ctx.defer()
        await ctx.send(f"{ctx.author.name} has {ctx.author.id % 1000} coins")

    @commands.Cog.listener()
    async def on_message(self, message):
        if not message.author.bot and "hi" in message.content:
            await message.channel.send("hey there")

async def setup(bot):
    await bot.add_cog(Economy())
`,
    "cogs/music.py": "import wavelink_not_installed\n\nasync def setup(bot):\n    pass\n",
  });

  it("runs hybrid commands, buttons, menus, forms, messages, joins and reactions, and names the cog that failed", () => {
    const { out, events } = run(bot, [
      { slash: "balance", user: "amy" }, { slash: "poll" }, { click: "Yes", user: "bob" }, { click: "Red" },
      { click: "Report" }, { modal: { Reason: "spam" } }, { message: "hi all", user: "bob" },
      { message: "!setup", user: "carol", admin: false }, { message: "!setup", user: "carol" },
      { member_join: "dave" }, { reaction: "👍", user: "amy" },
    ]);
    const byStep = (i: number) => events.filter((e) => e.step === i).map((e) => e.content ?? e.note ?? e.error).join(" | ");
    expect(events.find((e) => e.kind === "cog_failed")).toMatchObject({ where: "cogs.music" });
    expect(events.find((e) => e.kind === "cog_failed").error).toContain("cogs/music.py\", line 1");
    expect(events.find((e) => e.kind === "ready")).toMatchObject({ slash: ["balance", "poll"], cogs: ["Economy"], failed_cogs: ["cogs.music"] });
    expect(byStep(0)).toBe("amy has 100 coins"); // a hybrid command on its slash path, with a real user id
    expect(byStep(2)).toBe("bob voted yes");
    expect(byStep(3)).toBe("You picked red");
    expect(byStep(4)).toBe("Report (fields: Reason)");
    expect(byStep(5)).toBe("Reported: spam");
    expect(byStep(6)).toBe("hey there");
    expect(byStep(7)).toMatch(/MissingPermissions/); // a "message" step runs the command's checks
    expect(byStep(8)).toBe("Set up!");
    expect(byStep(9)).toBe("Welcome dave! | add_roles dave(role-5)");
    expect(byStep(10)).toBe("add_roles amy(role-7)");
    expect(out).not.toContain("DeprecationWarning");
  }, 60_000);

  it("runs a discord.Client bot with a CommandTree", () => {
    const client = project("client", {
      "main.py": `import discord
from discord import app_commands
client = discord.Client(intents=discord.Intents.default())
tree = app_commands.CommandTree(client)

@tree.command(name="ping")
async def ping(interaction: discord.Interaction):
    await interaction.response.send_message("pong")

client.run("x")
`,
    });
    const { events } = run(client, [{ slash: "ping" }, { command: "!nope" }]);
    expect(events.find((e) => e.kind === "ready")).toMatchObject({ slash: ["ping"], prefix: [] });
    expect(events.find((e) => e.step === 0)).toMatchObject({ kind: "sent", content: "pong" });
    expect(events.find((e) => e.step === 1)?.error).toContain("discord.Client");
    expect(events.at(-1)).toMatchObject({ kind: "done" });
  }, 60_000);
});
