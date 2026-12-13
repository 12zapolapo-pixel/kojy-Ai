"""Moderation: warn, kick, ban and timeout, with permission checks and a log channel.

Slash commands: /warn, /warnings, /clearwarnings, /kick, /ban, /timeout, /modlog
Each command needs the matching Discord permission, and the bot needs it too.
"""
import datetime

#COMMON#

intents = discord.Intents.default()


class ModBot(commands.Bot):
    async def setup_hook(self) -> None:
        self.tree.on_error = tell_error
        await sync_commands(self)


bot = ModBot(command_prefix=commands.when_mentioned, intents=intents)


async def mod_log(guild: discord.Guild, text: str) -> None:
    channel_id = load("modlog.json", {}).get(str(guild.id))
    channel = guild.get_channel(int(channel_id)) if channel_id else None
    if isinstance(channel, discord.TextChannel):
        await channel.send(text, allowed_mentions=discord.AllowedMentions.none())


def above(actor: discord.Member, target: discord.Member) -> bool:
    """Discord's own rule: you can only act on people below your top role."""
    return actor.guild.owner_id == actor.id or actor.top_role > target.top_role


@bot.tree.command(description="Warn a member (kept on their record)")
@app_commands.guild_only()
@app_commands.default_permissions(moderate_members=True)
@app_commands.checks.has_permissions(moderate_members=True)
async def warn(interaction: discord.Interaction, member: discord.Member, reason: str) -> None:
    warnings = load("warnings.json", {})
    key = f"{interaction.guild_id}:{member.id}"
    warnings.setdefault(key, []).append({"reason": reason[:200], "by": interaction.user.id, "at": discord.utils.utcnow().isoformat()})
    save("warnings.json", warnings)
    await interaction.response.send_message(f"⚠️ Warned {member.mention} ({len(warnings[key])} warnings): {reason}", allowed_mentions=discord.AllowedMentions.none())
    await mod_log(interaction.guild, f"⚠️ {interaction.user} warned {member} — {reason}")


@bot.tree.command(description="A member's warnings")
@app_commands.guild_only()
@app_commands.default_permissions(moderate_members=True)
@app_commands.checks.has_permissions(moderate_members=True)
async def warnings(interaction: discord.Interaction, member: discord.Member) -> None:
    items = load("warnings.json", {}).get(f"{interaction.guild_id}:{member.id}", [])
    lines = [f"{i + 1}. {w['reason']}" for i, w in enumerate(items[-10:])] or ["No warnings."]
    await interaction.response.send_message(f"Warnings for {member.display_name}:\n" + "\n".join(lines), ephemeral=True)


@bot.tree.command(description="Clear a member's warnings")
@app_commands.guild_only()
@app_commands.default_permissions(moderate_members=True)
@app_commands.checks.has_permissions(moderate_members=True)
async def clearwarnings(interaction: discord.Interaction, member: discord.Member) -> None:
    warnings = load("warnings.json", {})
    warnings.pop(f"{interaction.guild_id}:{member.id}", None)
    save("warnings.json", warnings)
    await interaction.response.send_message(f"Cleared {member.display_name}'s warnings.", ephemeral=True)


@bot.tree.command(description="Kick a member")
@app_commands.guild_only()
@app_commands.default_permissions(kick_members=True)
@app_commands.checks.has_permissions(kick_members=True)
@app_commands.checks.bot_has_permissions(kick_members=True)
async def kick(interaction: discord.Interaction, member: discord.Member, reason: str = "No reason given") -> None:
    if not above(interaction.user, member):
        await interaction.response.send_message("You can't kick someone with a role as high as yours.", ephemeral=True)
        return
    await member.kick(reason=f"{interaction.user}: {reason}")
    await interaction.response.send_message(f"👢 Kicked {member.display_name}.")
    await mod_log(interaction.guild, f"👢 {interaction.user} kicked {member} — {reason}")


@bot.tree.command(description="Ban a member")
@app_commands.guild_only()
@app_commands.default_permissions(ban_members=True)
@app_commands.checks.has_permissions(ban_members=True)
@app_commands.checks.bot_has_permissions(ban_members=True)
async def ban(interaction: discord.Interaction, member: discord.Member, reason: str = "No reason given") -> None:
    if not above(interaction.user, member):
        await interaction.response.send_message("You can't ban someone with a role as high as yours.", ephemeral=True)
        return
    await member.ban(reason=f"{interaction.user}: {reason}", delete_message_seconds=0)
    await interaction.response.send_message(f"🔨 Banned {member.display_name}.")
    await mod_log(interaction.guild, f"🔨 {interaction.user} banned {member} — {reason}")


@bot.tree.command(description="Time a member out (they can't talk) for some minutes")
@app_commands.guild_only()
@app_commands.default_permissions(moderate_members=True)
@app_commands.checks.has_permissions(moderate_members=True)
@app_commands.checks.bot_has_permissions(moderate_members=True)
async def timeout(interaction: discord.Interaction, member: discord.Member, minutes: app_commands.Range[int, 1, 40320], reason: str = "No reason given") -> None:
    if not above(interaction.user, member):
        await interaction.response.send_message("You can't time out someone with a role as high as yours.", ephemeral=True)
        return
    await member.timeout(datetime.timedelta(minutes=minutes), reason=f"{interaction.user}: {reason}")
    await interaction.response.send_message(f"⏳ Timed out {member.display_name} for {minutes} min.")
    await mod_log(interaction.guild, f"⏳ {interaction.user} timed out {member} for {minutes} min — {reason}")


@bot.tree.command(description="Choose the channel where moderation actions are logged")
@app_commands.guild_only()
@app_commands.default_permissions(manage_guild=True)
@app_commands.checks.has_permissions(manage_guild=True)
async def modlog(interaction: discord.Interaction, channel: discord.TextChannel) -> None:
    settings = load("modlog.json", {})
    settings[str(interaction.guild_id)] = channel.id
    save("modlog.json", settings)
    await interaction.response.send_message(f"Moderation actions will be logged in {channel.mention}.", ephemeral=True)


if __name__ == "__main__":
    run(bot)
