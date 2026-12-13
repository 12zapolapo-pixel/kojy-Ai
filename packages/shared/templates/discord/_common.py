# ── shared helpers (copied into every Discord starter by gen-templates) ──
import json
import logging
import os
from pathlib import Path

import discord
from discord import app_commands
from discord.ext import commands

DATA = Path("data")
log = logging.getLogger("bot")


def load(name, default):
    """Read data/<name> (JSON), or the default if it doesn't exist yet."""
    try:
        return json.loads((DATA / name).read_text())
    except Exception:
        return default


def save(name, value):
    """Write data/<name> safely (a crash mid-write never leaves half a file)."""
    DATA.mkdir(exist_ok=True)
    tmp = DATA / (name + ".tmp")
    tmp.write_text(json.dumps(value, indent=1))
    tmp.replace(DATA / name)


# Optional: your server's id in Secrets (DISCORD_GUILD_ID) makes new commands show
# up there at once; without it they're synced everywhere (Discord can take a while).
TEST_GUILD = os.environ.get("DISCORD_GUILD_ID", "").strip()


async def sync_commands(bot: commands.Bot) -> None:
    """Called once from setup_hook — never on every start of on_ready."""
    if TEST_GUILD.isdigit():
        guild = discord.Object(id=int(TEST_GUILD))
        bot.tree.copy_global_to(guild=guild)
        await bot.tree.sync(guild=guild)
    else:
        await bot.tree.sync()


async def tell_error(interaction: discord.Interaction, error: app_commands.AppCommandError) -> None:
    """Errors go to the person privately (and to the log), never silently."""
    if isinstance(error, app_commands.MissingPermissions):
        text = "You don't have permission to use this."
    elif isinstance(error, app_commands.BotMissingPermissions):
        text = "I'm missing permissions for that: " + ", ".join(error.missing_permissions)
    elif isinstance(error, app_commands.CommandOnCooldown):
        text = f"Slow down — try again in {error.retry_after:.0f}s."
    elif isinstance(error, app_commands.NoPrivateMessage):
        text = "This only works in a server."
    else:
        log.exception("Command failed", exc_info=error)
        text = "Something went wrong — the bot's owner can see the details in the console."
    if interaction.response.is_done():
        await interaction.followup.send(text, ephemeral=True)
    else:
        await interaction.response.send_message(text, ephemeral=True)


def run(bot: commands.Bot) -> None:
    token = os.environ.get("DISCORD_TOKEN", "").strip()
    if not token:
        raise SystemExit("Add DISCORD_TOKEN in Secrets (Discord Developer Portal → your app → Bot → Reset Token).")
    bot.run(token)
