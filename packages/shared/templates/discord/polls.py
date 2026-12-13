"""Polls and suggestions: button polls with live counts, and a suggestions channel.

Slash commands: /poll (question and up to 5 options), /endpoll, /suggest, /suggestsetup
Poll buttons keep working after a restart (they're handled by their custom_id).
"""
import time

#COMMON#

intents = discord.Intents.default()


def poll_embed(poll: dict) -> discord.Embed:
    total = sum(len(v) for v in poll["votes"].values()) or 1
    lines = []
    for i, option in enumerate(poll["options"]):
        n = len(poll["votes"].get(str(i), []))
        lines.append(f"**{option}**\n{'▰' * round(10 * n / total)}{'▱' * (10 - round(10 * n / total))} {n}")
    embed = discord.Embed(title=f"📊 {poll['question']}", description="\n".join(lines), color=0x3498DB)
    embed.set_footer(text="Closed" if poll.get("closed") else "Press a button to vote (press again to change)")
    return embed


def poll_view(poll_id: str, poll: dict) -> discord.ui.View:
    view = discord.ui.View(timeout=None)
    for i, option in enumerate(poll["options"]):
        view.add_item(discord.ui.Button(label=option[:80], custom_id=f"poll:{poll_id}:{i}", disabled=bool(poll.get("closed"))))
    return view


class PollBot(commands.Bot):
    async def setup_hook(self) -> None:
        self.tree.on_error = tell_error
        await sync_commands(self)

    async def on_interaction(self, interaction: discord.Interaction) -> None:
        custom_id = (interaction.data or {}).get("custom_id", "")
        if interaction.type != discord.InteractionType.component or not custom_id.startswith("poll:"):
            return
        _, poll_id, choice = custom_id.split(":")
        polls = load("polls.json", {})
        poll = polls.get(poll_id)
        if not poll or poll.get("closed"):
            await interaction.response.send_message("This poll is closed.", ephemeral=True)
            return
        for voters in poll["votes"].values():
            if interaction.user.id in voters:
                voters.remove(interaction.user.id)
        poll["votes"].setdefault(choice, []).append(interaction.user.id)
        save("polls.json", polls)
        await interaction.response.edit_message(embed=poll_embed(poll), view=poll_view(poll_id, poll))


bot = PollBot(command_prefix=commands.when_mentioned, intents=intents)


@bot.tree.command(description="Start a poll: options separated by commas (2 to 5)")
@app_commands.guild_only()
async def poll(interaction: discord.Interaction, question: str, options: str) -> None:
    choices = [o.strip() for o in options.split(",") if o.strip()][:5]
    if len(choices) < 2:
        await interaction.response.send_message("Give at least 2 options, separated by commas.", ephemeral=True)
        return
    polls = load("polls.json", {})
    poll_id = str(int(time.time() * 1000))
    polls[poll_id] = {"question": question[:200], "options": choices, "votes": {}, "by": interaction.user.id, "guild": interaction.guild_id}
    save("polls.json", polls)
    await interaction.response.send_message(embed=poll_embed(polls[poll_id]), view=poll_view(poll_id, polls[poll_id]))


@bot.tree.command(description="Close your latest open poll in this server")
@app_commands.guild_only()
async def endpoll(interaction: discord.Interaction) -> None:
    polls = load("polls.json", {})
    can_manage = interaction.user.guild_permissions.manage_messages
    mine = [k for k, p in polls.items() if p["guild"] == interaction.guild_id and not p.get("closed") and (p["by"] == interaction.user.id or can_manage)]
    if not mine:
        await interaction.response.send_message("No open poll of yours here.", ephemeral=True)
        return
    poll_ = polls[max(mine)]
    poll_["closed"] = True
    save("polls.json", polls)
    await interaction.response.send_message(embed=poll_embed(poll_))


@bot.tree.command(description="Suggest something for the server")
@app_commands.guild_only()
@app_commands.checks.cooldown(1, 60)
async def suggest(interaction: discord.Interaction, idea: str) -> None:
    channel_id = load("suggestions.json", {}).get(str(interaction.guild_id))
    channel = interaction.guild.get_channel(int(channel_id)) if channel_id else None
    if not isinstance(channel, discord.TextChannel):
        await interaction.response.send_message("Suggestions aren't set up yet — an admin needs to run /suggestsetup.", ephemeral=True)
        return
    embed = discord.Embed(title="💡 Suggestion", description=idea[:1500], color=0xF1C40F)
    embed.set_author(name=interaction.user.display_name)
    message = await channel.send(embed=embed)
    await message.add_reaction("👍")
    await message.add_reaction("👎")
    await interaction.response.send_message(f"Thanks! Your suggestion is in {channel.mention}.", ephemeral=True)


@bot.tree.command(description="Choose the suggestions channel")
@app_commands.guild_only()
@app_commands.default_permissions(manage_guild=True)
@app_commands.checks.has_permissions(manage_guild=True)
async def suggestsetup(interaction: discord.Interaction, channel: discord.TextChannel) -> None:
    settings = load("suggestions.json", {})
    settings[str(interaction.guild_id)] = channel.id
    save("suggestions.json", settings)
    await interaction.response.send_message(f"Suggestions go to {channel.mention}.", ephemeral=True)


if __name__ == "__main__":
    run(bot)
