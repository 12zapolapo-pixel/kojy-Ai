"""Welcome and auto-role: greets new members in a channel and gives them a role.

Slash commands: /welcomesetup (channel and message), /autorole, /welcometest
Needs the Server Members intent (Developer Portal → Bot → Privileged Gateway Intents).
"""
#COMMON#

intents = discord.Intents.default()
intents.members = True   # on_member_join needs it (turn it on in the Developer Portal too)
DEFAULT_MESSAGE = "Welcome to {server}, {member}! 👋"


def welcome_text(template: str, member: discord.Member) -> str:
    return template.replace("{member}", member.mention).replace("{name}", member.display_name).replace("{server}", member.guild.name)


class WelcomeBot(commands.Bot):
    async def setup_hook(self) -> None:
        self.tree.on_error = tell_error
        await sync_commands(self)

    async def on_member_join(self, member: discord.Member) -> None:
        settings = load("welcome.json", {}).get(str(member.guild.id), {})
        channel = member.guild.get_channel(int(settings["channel"])) if settings.get("channel") else None
        if isinstance(channel, discord.TextChannel):
            await channel.send(welcome_text(settings.get("message", DEFAULT_MESSAGE), member))
        role = member.guild.get_role(int(settings["role"])) if settings.get("role") else None
        if role is not None:
            try:
                await member.add_roles(role, reason="Auto-role for new members")
            except discord.Forbidden:
                log.warning("Can't give %s: move the bot's role above it", role.name)


bot = WelcomeBot(command_prefix=commands.when_mentioned, intents=intents)


def settings_for(guild_id: int) -> tuple[dict, dict]:
    everything = load("welcome.json", {})
    return everything, everything.setdefault(str(guild_id), {})


@bot.tree.command(description="Where to welcome people, and what to say ({member}, {name}, {server})")
@app_commands.guild_only()
@app_commands.default_permissions(manage_guild=True)
@app_commands.checks.has_permissions(manage_guild=True)
async def welcomesetup(interaction: discord.Interaction, channel: discord.TextChannel, message: str = DEFAULT_MESSAGE) -> None:
    everything, mine = settings_for(interaction.guild_id)
    mine.update(channel=channel.id, message=message[:1000])
    save("welcome.json", everything)
    await interaction.response.send_message(f"New members are welcomed in {channel.mention}. Try it with /welcometest.", ephemeral=True)


@bot.tree.command(description="A role every new member gets")
@app_commands.guild_only()
@app_commands.default_permissions(manage_roles=True)
@app_commands.checks.has_permissions(manage_roles=True)
async def autorole(interaction: discord.Interaction, role: discord.Role) -> None:
    everything, mine = settings_for(interaction.guild_id)
    mine["role"] = role.id
    save("welcome.json", everything)
    await interaction.response.send_message(f"New members get {role.mention}. (The bot's role must be above it.)", ephemeral=True)


@bot.tree.command(description="See the welcome message as a new member would")
@app_commands.guild_only()
@app_commands.default_permissions(manage_guild=True)
async def welcometest(interaction: discord.Interaction) -> None:
    _, mine = settings_for(interaction.guild_id)
    await interaction.response.send_message(welcome_text(mine.get("message", DEFAULT_MESSAGE), interaction.user), ephemeral=True)


if __name__ == "__main__":
    run(bot)
