/**
 * Common Discord mistakes found by reading the code: each one Crii had, and a
 * clean bot that must not be flagged.
 */
import { describe, expect, it } from "vitest";
import { discordCodeChecks } from "../../../apps/runner/src/agent/discordLint.js";

const f = (path: string, ...lines: string[]) => ({ path, text: lines.join("\n") + "\n" });

const criiLike = [
  f("main.py",
    "import discord",
    "from discord.ext import commands",
    "class Crii(commands.Bot):",
    "    def __init__(self):",
    "        intents = discord.Intents.default()",
    "        intents.members = True",
    "        super().__init__(command_prefix='!', intents=intents)",
    "    async def setup_hook(self):",
    "        await self.load_extension('cogs.levels')",
    "        await self.tree.sync()",
  ),
  f("cogs/levels.py",
    "from discord.ext import commands",
    "class Levels(commands.Cog):",
    "    @commands.Cog.listener()",
    "    async def on_message(self, message):",
    "        if message.author.bot or len(message.content) < 3:",
    "            return",
  ),
  f("cogs/suggestions.py",
    "import discord",
    "class SuggestionView(discord.ui.View):",
    "    def __init__(self, suggestion_id: int):",
    "        super().__init__(timeout=None)",
    "        self.suggestion_id = suggestion_id",
    "    @discord.ui.button(label='👍', custom_id='suggest_up')",
    "    async def up(self, interaction, button):",
    "        pass",
    "class Suggestions:",
    "    async def cog_load(self):",
    "        for sid in (1, 2):",
    "            self.bot.add_view(SuggestionView(sid))",
  ),
  f("cogs/tickets.py",
    "import discord",
    "from core import db",
    "class TicketCloseView(discord.ui.View):",
    "    def __init__(self):",
    "        super().__init__(timeout=None)",
    "    @discord.ui.button(label='Close Ticket', custom_id='ticket_close')",
    "    async def close(self, interaction, button):",
    "        pass",
    "async def open_ticket(interaction):",
    "    overwrites = {interaction.user: discord.PermissionOverwrite(read_messages=True)}",
    "    staff = db.fetchone('SELECT auto_role FROM settings WHERE guild_id = ?', (1,))",
    "    if staff:",
    "        overwrites[interaction.guild.get_role(staff[0])] = discord.PermissionOverwrite(read_messages=True)",
  ),
  f("cogs/moderation.py",
    "import discord",
    "from discord import app_commands",
    "class Moderation:",
    "    @app_commands.command(name='warn')",
    "    @app_commands.checks.has_permissions(manage_messages=True)",
    "    async def warn(self, interaction, member: discord.Member):",
    "        pass",
    "    @app_commands.command(name='warnings', description='List warnings')",
    "    async def warnings(self, interaction, member: discord.Member):",
    "        pass",
  ),
];

describe("Discord code checks", () => {
  const found = discordCodeChecks(criiLike);
  const rules = found.map((x) => `${x.rule}@${x.where}`);

  it("finds each of Crii's mistakes, bugs first", () => {
    expect(rules).toEqual([
      "message_content@cogs/levels.py:5",
      "shared_custom_id@cogs/suggestions.py:2",
      "not_reregistered@cogs/tickets.py:3",
      "no_permission_check@cogs/moderation.py:9",
      "role_reuse@cogs/tickets.py:11",
      "global_sync@main.py:10",
    ]);
    expect(found.find((x) => x.rule === "message_content")?.fix).toContain("intents.message_content = True");
    expect(found.find((x) => x.rule === "no_permission_check")?.text).toContain("/warnings");
    expect(found.find((x) => x.rule === "shared_custom_id")?.text).toContain("suggestion_id");
  });

  it("a clean bot isn't flagged", () => {
    const clean = [
      f("main.py",
        "import os, discord",
        "from discord.ext import commands",
        "from discord import app_commands",
        "intents = discord.Intents.default()",
        "intents.message_content = True",
        "class Bot(commands.Bot):",
        "    async def setup_hook(self):",
        "        self.add_view(RolePanel())",
        "        g = discord.Object(id=int(os.environ['GUILD_ID']))",
        "        self.tree.copy_global_to(guild=g)",
        "        await self.tree.sync(guild=g)",
        "class RolePanel(discord.ui.View):",
        "    def __init__(self):",
        "        super().__init__(timeout=None)",
        "    @discord.ui.button(label='Red', custom_id='role:red')",
        "    async def red(self, interaction, button):",
        "        pass",
        "bot = Bot(command_prefix='!', intents=intents)",
        "@bot.command()",
        "async def hello(ctx):",
        "    await ctx.send(ctx.message.content)",
        "@bot.tree.command(name='kick')",
        "@app_commands.default_permissions(kick_members=True)",
        "async def kick(interaction, member: discord.Member):",
        "    await member.kick()",
      ),
    ];
    expect(discordCodeChecks(clean)).toEqual([]);
  });

  it("knows buttons with no custom_id can't survive a restart, and ignores non-Discord code", () => {
    const noIds = [f("v.py", "import discord", "class Panel(discord.ui.View):", "    def __init__(self):", "        super().__init__(timeout=None)", "    @discord.ui.button(label='Go')", "    async def go(self, i, b):", "        pass")];
    expect(discordCodeChecks(noIds).map((x) => x.rule)).toEqual(["persistent_without_id"]);
    expect(discordCodeChecks([f("bot.py", "from highrise import BaseBot", "print(message.content)")])).toEqual([]);
  });

  it("a cog with its own check covers its commands", () => {
    const cog = [f("mod.py", "import discord", "from discord.ext import commands", "class Mod(commands.Cog):",
      "    async def cog_check(self, ctx):", "        return ctx.author.guild_permissions.kick_members",
      "    @commands.command()", "    async def kick(self, ctx, m: discord.Member):", "        await m.kick()")];
    expect(discordCodeChecks(cog).filter((x) => x.rule === "no_permission_check")).toEqual([]);
  });
});
