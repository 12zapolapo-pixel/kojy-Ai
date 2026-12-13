"""Drives KojyAI's Discord hook (apps/runner/src/kojy_hooks) with real discord.py objects, no network."""
import asyncio
from unittest import mock

import discord
from discord import app_commands
from discord.ext import commands

client = discord.Client(intents=discord.Intents.none())
tree = app_commands.CommandTree(client)


@tree.command(description="pong")
async def ping(interaction: discord.Interaction):
    pass


@tree.command(description="breaks")
async def boom(interaction: discord.Interaction):
    raise ValueError("nope")


def interaction(name):
    i = mock.MagicMock()
    i.data = {"name": name, "type": 1, "options": []}
    i.type = discord.InteractionType.application_command
    i.command_failed = False
    i.command = tree.get_command(name)
    i.client = client
    return i


bot = commands.Bot(command_prefix="!", intents=discord.Intents.none())


@bot.command()
async def hello(ctx):
    pass


@bot.command()
async def oops(ctx):
    raise KeyError("x")


async def main():
    client.loop = bot.loop = asyncio.get_running_loop()
    tree.interaction_check = mock.AsyncMock(return_value=True)
    tree.on_error = mock.AsyncMock()
    await tree._call(interaction("ping"))
    await tree._call(interaction("boom"))
    for name in ("hello", "oops"):
        msg = mock.MagicMock()
        msg.content = "!" + name
        ctx = commands.Context(message=msg, bot=bot, view=commands.view.StringView(""), prefix="!")
        ctx.command = bot.get_command(name)
        ctx.invoked_with = name
        bot.on_command_error = mock.AsyncMock()
        await bot.invoke(ctx)
    client._connection.application_id = 123
    client.http.bulk_upsert_global_commands = mock.AsyncMock(return_value=[])
    client.http.bulk_upsert_guild_commands = mock.AsyncMock(return_value=[])
    await tree.sync()
    await tree.sync(guild=discord.Object(id=555))
    client.dispatch("ready")
    await asyncio.sleep(0)


asyncio.run(main())
